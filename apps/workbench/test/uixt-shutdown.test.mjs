import test from "node:test";
import assert from "node:assert/strict";
import { cancelUixtWorkflowsForShutdown, waitForUixtWorkflowsAfterShutdown } from "../src/uixt-shutdown.mjs";
import { createDeviceOperationQueue } from "../src/device-operation-queue.mjs";

test("shutdown cancels queued and active workflows before waiting for their in-flight steps", async () => {
  const events = [];
  const manager = {
    list: () => [
      { id: "queued", status: "queued" },
      { id: "running", status: "running" },
      { id: "paused", status: "paused" },
      { id: "uncertain", status: "verification_required" },
      { id: "done", status: "succeeded" },
    ],
    cancel: async id => { events.push("cancel:" + id); },
    wait: async id => { events.push("wait:" + id); },
  };
  const cancellation = await cancelUixtWorkflowsForShutdown(manager);
  const ids = cancellation.workflowIds;
  assert.deepEqual(ids, ["queued", "running", "paused"]);
  assert.deepEqual(cancellation.persistenceErrors, []);
  assert.deepEqual(events, ["cancel:queued", "cancel:running", "cancel:paused"]);
  await waitForUixtWorkflowsAfterShutdown(manager, ids);
  assert.deepEqual(events.slice(3), ["wait:queued", "wait:running", "wait:paused"]);
});

test("shutdown waits for an in-flight workflow to settle without replaying its uncertain step", async () => {
  let rejectStep;
  let executions = 0;
  const { createUixtWorkflowManager } = await import("../src/uixt-workflow.mjs");
  const manager = createUixtWorkflowManager({ executeStep: async () => {
    executions += 1;
    await new Promise((resolve, reject) => { rejectStep = reject; });
  } });
  const workflow = await manager.start({ steps: [{ id: "tap", toolName: "tap", arguments: {}, device: { platform: "android", serial: "device-1" } }] });
  for (let attempt = 0; attempt < 50 && !rejectStep; attempt += 1) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(typeof rejectStep, "function", "the workflow must enter its in-flight step before shutdown");
  const cancellation = await cancelUixtWorkflowsForShutdown(manager);
  const ids = cancellation.workflowIds;
  assert.deepEqual(ids, [workflow.id]);
  assert.deepEqual(cancellation.persistenceErrors, []);
  const waiting = waitForUixtWorkflowsAfterShutdown(manager, ids);
  const error = new Error("MCP stopped during in-flight device operation");
  error.uixtOutcomeAssessment = { requiresVerification: true };
  rejectStep(error);
  await waiting;
  const result = manager.get(workflow.id);
  assert.equal(result.status, "verification_required");
  assert.equal(result.steps[0].status, "verification_required");
  assert.equal(executions, 1);
});


test("shutdown collects persistence failures without skipping cancellation of other workflows", async () => {
  const cancelled = [];
  const manager = {
    list: () => [{ id: "one", status: "queued" }, { id: "two", status: "running" }],
    cancel: async id => {
      cancelled.push(id);
      if (id === "one") throw new Error("disk is read-only");
      return { id, status: "cancelling" };
    },
    wait: async () => null,
  };
  const result = await cancelUixtWorkflowsForShutdown(manager);
  assert.deepEqual(cancelled.sort(), ["one", "two"]);
  assert.deepEqual(result.workflowIds, ["one", "two"]);
  assert.deepEqual(result.persistenceErrors, [{ workflowId: "one", error: "disk is read-only" }]);
  assert.deepEqual(await waitForUixtWorkflowsAfterShutdown(manager, result.workflowIds), []);
});

test("shutdown reports workflow wait failures instead of rejecting the whole barrier", async () => {
  const errors = await waitForUixtWorkflowsAfterShutdown({
    wait: async id => { if (id === "bad") throw new Error("workflow wait failed"); },
  }, ["good", "bad"]);
  assert.deepEqual(errors, [{ workflowId: "bad", error: "workflow wait failed" }]);
});


test("shutdown cancellation persistence failure still waits for an uncertain in-flight step without replay", async () => {
  let rejectStep;
  let executions = 0;
  const { createUixtWorkflowManager } = await import("../src/uixt-workflow.mjs");
  const manager = createUixtWorkflowManager({
    executeStep: async () => {
      executions += 1;
      await new Promise((resolve, reject) => { rejectStep = reject; });
    },
    persist: async workflow => {
      if (workflow.status === "cancelling") throw new Error("history storage unavailable");
    },
  });
  const workflow = await manager.start({
    steps: [{ id: "tap", toolName: "tap", arguments: {}, device: { platform: "android", serial: "device-1" } }],
  });
  for (let attempt = 0; attempt < 50 && !rejectStep; attempt += 1) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(typeof rejectStep, "function");

  const cancellation = await cancelUixtWorkflowsForShutdown(manager);
  assert.deepEqual(cancellation.workflowIds, [workflow.id]);
  assert.deepEqual(cancellation.persistenceErrors, [{ workflowId: workflow.id, error: "history storage unavailable" }]);
  const waiting = waitForUixtWorkflowsAfterShutdown(manager, cancellation.workflowIds);
  const error = new Error("MCP stopped while device action was in flight");
  error.uixtOutcomeAssessment = { requiresVerification: true };
  rejectStep(error);
  assert.deepEqual(await waiting, []);

  const result = manager.get(workflow.id);
  assert.equal(result.status, "verification_required");
  assert.equal(result.steps[0].status, "verification_required");
  assert.equal(executions, 1, "an uncertain device operation must never be replayed during shutdown");
});


test("shutdown gate prevents queued device work from starting when cancellation persistence fails", async () => {
  let releaseFirst;
  const executions = [];
  let secondId = null;
  let failSecondCancellationOnce = true;
  const { createUixtWorkflowManager } = await import("../src/uixt-workflow.mjs");
  const manager = createUixtWorkflowManager({
    maxConcurrentDevices: 1,
    executeStep: async step => {
      executions.push(step.id);
      if (step.id === "first") await new Promise(resolve => { releaseFirst = resolve; });
      return { ok: true };
    },
    persist: async workflow => {
      if (workflow.id === secondId && workflow.status === "cancelled" && failSecondCancellationOnce) {
        failSecondCancellationOnce = false;
        throw new Error("history storage unavailable");
      }
    },
  });
  const device = { platform: "android", serial: "shared-device" };
  const first = await manager.start({ steps: [{ id: "first", toolName: "tap", device }] });
  for (let attempt = 0; attempt < 50 && !releaseFirst; attempt += 1) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(typeof releaseFirst, "function", "the first workflow must hold the device lock");
  const second = await manager.start({ steps: [{ id: "second", toolName: "tap", device }] });
  secondId = second.id;
  for (let attempt = 0; attempt < 50 && manager.getCapacity().queuedDeviceOperations !== 1; attempt += 1) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(manager.getCapacity().queuedDeviceOperations, 1, "the second workflow must be waiting for the device lock");

  const cancellation = await cancelUixtWorkflowsForShutdown(manager);
  assert.deepEqual(cancellation.workflowIds.sort(), [first.id, second.id].sort());
  assert.equal(cancellation.persistenceErrors.length, 1);
  assert.equal(cancellation.persistenceErrors[0].workflowId, second.id);
  assert.deepEqual(executions, ["first"], "shutdown must not dispatch the queued workflow");

  const waiting = waitForUixtWorkflowsAfterShutdown(manager, cancellation.workflowIds);
  releaseFirst();
  assert.deepEqual(await waiting, []);
  assert.deepEqual(executions, ["first"]);
  assert.equal(manager.get(first.id).status, "cancelled");
  assert.equal(manager.get(second.id).status, "cancelled");
  assert.equal(manager.getCapacity().queuedDeviceOperations, 0);
});


test("shutdown cancels workflow steps waiting in the shared device queue without starting them", async () => {
  const runDeviceOperation = createDeviceOperationQueue({ maxConcurrentDevices: 1 });
  let releaseActive;
  let workflowDeviceActionStarted = false;
  const active = runDeviceOperation(async () => new Promise(resolve => { releaseActive = resolve; }), { platform: "android", serial: "shared" });
  await new Promise(resolve => setImmediate(resolve));
  const { createUixtWorkflowManager } = await import("../src/uixt-workflow.mjs");
  const manager = createUixtWorkflowManager({
    executeStep: step => runDeviceOperation(async () => {
      workflowDeviceActionStarted = true;
      return { ok: true };
    }, step.device),
  });
  const workflow = await manager.start({
    steps: [{ id: "queued-step", toolName: "tap", device: { platform: "android", serial: "shared" } }],
  });
  for (let attempt = 0; attempt < 50 && runDeviceOperation.getCapacity().queuedDeviceOperations !== 1; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  assert.equal(runDeviceOperation.getCapacity().queuedDeviceOperations, 1);

  manager.beginShutdown();
  runDeviceOperation.close();
  const cancellation = await cancelUixtWorkflowsForShutdown(manager);
  const waiting = waitForUixtWorkflowsAfterShutdown(manager, cancellation.workflowIds);
  assert.deepEqual(await waiting, []);
  assert.equal(workflowDeviceActionStarted, false);
  assert.equal(manager.get(workflow.id).status, "cancelled");
  assert.equal(manager.get(workflow.id).steps[0].status, "pending");

  const idle = runDeviceOperation.waitForIdle();
  releaseActive();
  await Promise.all([active, idle]);
  assert.equal(runDeviceOperation.getCapacity().activeDeviceOperations, 0);
});


test("shutdown barrier rejects new workflow, recovery, pause, resume, and verification mutations", async () => {
  let finishStep;
  const { createUixtWorkflowManager } = await import("../src/uixt-workflow.mjs");
  const manager = createUixtWorkflowManager({
    executeStep: async () => new Promise(resolve => { finishStep = resolve; }),
  });
  const workflow = await manager.start({
    steps: [{ id: "in-flight", toolName: "tap", device: { platform: "android", serial: "device-1" } }],
  });
  for (let attempt = 0; attempt < 50 && !finishStep; attempt += 1) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(typeof finishStep, "function");
  await manager.pause(workflow.id);

  manager.beginShutdown();
  await assert.rejects(manager.start({ steps: [{ id: "late", toolName: "tap" }] }), error => error.statusCode === 503);
  assert.equal(await manager.restoreInterrupted({
    id: "recovery-late",
    status: "interrupted",
    steps: [{ id: "step", toolName: "tap", status: "pending", device: null }],
  }), null);
  assert.equal(await manager.pause(workflow.id), null);
  assert.equal(await manager.resume(workflow.id), null);
  assert.equal(await manager.verifyStep(workflow.id, "in-flight", "confirmed_succeeded"), null);

  finishStep({ ok: true });
  await manager.wait(workflow.id);
  assert.equal(manager.get(workflow.id).status, "cancelled");
});
