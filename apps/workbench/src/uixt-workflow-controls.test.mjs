import test from "node:test";
import assert from "node:assert/strict";
import { createUixtWorkflowManager } from "./uixt-workflow.mjs";

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}


test("pause snapshot failure after acquiring a UIXT lock releases it exactly once", async () => {
  const stepSaveEntered = deferred();
  const releaseStepSave = deferred();
  const secondEntered = deferred();
  let failPausedSnapshot = true;
  const device = { platform: "android", serial: "pause-persist-device" };
  const manager = createUixtWorkflowManager({
    executeStep: async step => {
      if (step.id === "second") secondEntered.resolve();
      return { ok: true };
    },
    persist: async workflow => {
      if (workflow.currentStepId === "first" && workflow.steps[0]?.status === "running" && !workflow.pauseRequested) {
        stepSaveEntered.resolve();
        await releaseStepSave.promise;
      }
      if (workflow.status === "paused" && workflow.pauseRequested && failPausedSnapshot) {
        failPausedSnapshot = false;
        throw new Error("paused snapshot failed");
      }
    },
  });
  const first = await manager.start({ steps: [{ id: "first", toolName: "tap", device }] });
  await stepSaveEntered.promise;
  await manager.pause(first.id);
  releaseStepSave.resolve();
  const failed = await manager.wait(first.id);
  assert.equal(failed.status, "verification_required");
  assert.equal(manager.getCapacity().activeDeviceOperations, 0);
  assert.equal(manager.getCapacity().queuedDeviceOperations, 0);

  const second = await manager.start({ steps: [{ id: "second", toolName: "tap", device }] });
  await secondEntered.promise;
  assert.equal(manager.getCapacity().activeDeviceOperations, 1);
  await manager.wait(second.id);
  assert.equal(manager.getCapacity().activeDeviceOperations, 0);
});


test("pausing during the final UIXT step waits for resume before completing", async () => {
  const entered = deferred();
  const release = deferred();
  const manager = createUixtWorkflowManager({
    executeStep: async () => { entered.resolve(); await release.promise; },
  });
  const started = await manager.start({ steps: [{ id: "last", toolName: "tap" }] });
  await entered.promise;
  await manager.pause(started.id);
  release.resolve();
  for (let attempt = 0; attempt < 20 && manager.get(started.id).status !== "paused"; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  assert.equal(manager.get(started.id).status, "paused");
  assert.equal(manager.getCapacity().activeDeviceOperations, 0);
  const waiting = manager.wait(started.id);
  await manager.resume(started.id);
  const completed = await waiting;
  assert.equal(completed.status, "succeeded");
  assert.equal(completed.steps[0].status, "succeeded");
});

test("cancelling an executing UIXT step waits for it to finish and skips later steps", async () => {
  const entered = deferred();
  const release = deferred();
  const executed = [];
  const manager = createUixtWorkflowManager({
    executeStep: async step => {
      executed.push(step.id);
      if (step.id === "active") {
        entered.resolve();
        await release.promise;
      }
    },
  });
  const started = await manager.start({
    steps: [{ id: "active", toolName: "tap" }, { id: "must-not-run", toolName: "tap" }],
  });
  await entered.promise;
  const cancelling = await manager.cancel(started.id);
  assert.equal(cancelling.status, "cancelling");
  assert.deepEqual(executed, ["active"]);
  release.resolve();
  const completed = await manager.wait(started.id);
  assert.equal(completed.status, "cancelled");
  assert.equal(completed.steps[0].status, "succeeded");
  assert.equal(completed.steps[1].status, "pending");
  assert.deepEqual(executed, ["active"]);
  assert.equal(manager.getCapacity().activeDeviceOperations, 0);
});

test("failed pause persistence restores the prior in-memory control state", async () => {
  const entered = deferred();
  const release = deferred();
  let failPersistence = false;
  const manager = createUixtWorkflowManager({
    executeStep: async () => { entered.resolve(); await release.promise; },
    persist: async () => {
      if (failPersistence) throw new Error("pause snapshot failed");
    },
  });
  const started = await manager.start({ steps: [{ id: "step", toolName: "tap" }] });
  await entered.promise;
  failPersistence = true;
  await assert.rejects(manager.pause(started.id), /pause snapshot failed/);
  const current = manager.get(started.id);
  assert.equal(current.status, "running");
  assert.equal(current.pauseRequested, false);
  release.resolve();
  await manager.wait(started.id);
});

test("failed cancel persistence restores flags and does not finalize cancellation", async () => {
  const entered = deferred();
  const release = deferred();
  let failPersistence = false;
  const manager = createUixtWorkflowManager({
    executeStep: async () => { entered.resolve(); await release.promise; },
    persist: async () => {
      if (failPersistence) throw new Error("cancel snapshot failed");
    },
  });
  const started = await manager.start({ steps: [{ id: "step", toolName: "tap" }] });
  await entered.promise;
  failPersistence = true;
  await assert.rejects(manager.cancel(started.id), /cancel snapshot failed/);
  const current = manager.get(started.id);
  assert.equal(current.status, "running");
  assert.equal(current.cancelRequested, false);
  assert.equal(current.pauseRequested, false);
  release.resolve();
  await manager.wait(started.id);
});

test("failed resume persistence restores the failed step and does not relaunch it", async () => {
  let executions = 0;
  let failPersistence = false;
  const manager = createUixtWorkflowManager({
    executeStep: async () => {
      executions += 1;
      throw new Error("device action failed");
    },
    persist: async () => {
      if (failPersistence) throw new Error("resume snapshot failed");
    },
  });
  const started = await manager.start({ steps: [{ id: "step", toolName: "tap" }] });
  await manager.wait(started.id);
  const before = manager.get(started.id);
  assert.equal(before.status, "failed");
  assert.equal(before.steps[0].status, "failed");
  failPersistence = true;
  await assert.rejects(manager.resume(started.id), /resume snapshot failed/);
  const after = manager.get(started.id);
  assert.equal(after.status, "failed");
  assert.equal(after.steps[0].status, "failed");
  assert.equal(executions, 1);
});

test("interrupted workflow restoration persists the paused candidate before registering it", async () => {
  const saved = [];
  let failPersistence = false;
  const manager = createUixtWorkflowManager({
    executeStep: async () => {},
    persist: async workflow => {
      if (failPersistence) throw new Error("restore snapshot failed");
      saved.push(structuredClone(workflow));
    },
  });
  const interrupted = {
    id: "interrupted-workflow",
    name: "recover me",
    status: "interrupted",
    createdAt: new Date().toISOString(),
    steps: [{ id: "step", toolName: "tap", status: "verified_not_applied", arguments: {} }],
  };
  failPersistence = true;
  await assert.rejects(manager.restoreInterrupted(interrupted), /restore snapshot failed/);
  assert.deepEqual(manager.list(), []);
  failPersistence = false;
  const restored = await manager.restoreInterrupted(interrupted);
  assert.equal(restored.status, "paused");
  assert.equal(restored.steps[0].status, "pending");
  assert.equal(saved.at(-1).status, "paused");
  assert.equal(manager.get(interrupted.id).status, "paused");
});


test("concurrent interrupted recovery requests register and persist only once", async () => {
  const saveEntered = deferred();
  const releaseSave = deferred();
  let pausedWrites = 0;
  const manager = createUixtWorkflowManager({
    executeStep: async () => {},
    persist: async workflow => {
      if (workflow.id === "same-interrupted" && workflow.status === "paused") {
        pausedWrites += 1;
        saveEntered.resolve();
        await releaseSave.promise;
      }
    },
  });
  const interrupted = {
    id: "same-interrupted",
    name: "recover once",
    status: "interrupted",
    createdAt: new Date().toISOString(),
    steps: [{ id: "step", toolName: "tap", status: "pending", arguments: {} }],
  };
  const first = manager.restoreInterrupted(interrupted);
  await saveEntered.promise;
  const second = await manager.restoreInterrupted(interrupted);
  assert.equal(second, null);
  assert.equal(pausedWrites, 1);
  releaseSave.resolve();
  const restored = await first;
  assert.equal(restored.status, "paused");
  assert.equal(manager.list().length, 1);
  assert.equal(pausedWrites, 1);
});

test("concurrent UIXT verification decisions cannot overwrite or launch twice", async () => {
  const verificationSaveEntered = deferred();
  const releaseVerificationSave = deferred();
  let failSuccessSnapshot = true;
  let blockVerificationSave = false;
  let executions = 0;
  const manager = createUixtWorkflowManager({
    executeStep: async () => { executions += 1; return { completed: true }; },
    persist: async workflow => {
      if (workflow.status === "succeeded" && failSuccessSnapshot) {
        failSuccessSnapshot = false;
        throw new Error("success snapshot unavailable");
      }
      if (blockVerificationSave && workflow.steps[0]?.verification) {
        verificationSaveEntered.resolve();
        await releaseVerificationSave.promise;
      }
    },
  });
  const started = await manager.start({ steps: [{ id: "step", toolName: "tap" }] });
  const uncertain = await manager.wait(started.id);
  assert.equal(uncertain.status, "verification_required");
  blockVerificationSave = true;
  const first = manager.verifyStep(started.id, "step", "confirmed_succeeded", "checked device state");
  await verificationSaveEntered.promise;
  const second = await manager.verifyStep(started.id, "step", "confirmed_not_applied", "conflicting request");
  assert.equal(second, null);
  releaseVerificationSave.resolve();
  const verified = await first;
  assert.equal(verified.steps[0].verification.decision, "confirmed_succeeded");
  await manager.wait(started.id);
  assert.equal(manager.get(started.id).steps[0].verification.decision, "confirmed_succeeded");
  assert.equal(executions, 1);
});

test("wait does not resolve before the conservative failure snapshot is persisted", async () => {
  const recoverySaveEntered = deferred();
  const releaseRecoverySave = deferred();
  const persisted = [];
  let failSuccessSnapshot = true;
  const manager = createUixtWorkflowManager({
    executeStep: async () => ({ tapped: true }),
    persist: async workflow => {
      if (workflow.status === "succeeded" && failSuccessSnapshot) {
        failSuccessSnapshot = false;
        throw new Error("success snapshot failed");
      }
      if (workflow.status === "verification_required") {
        recoverySaveEntered.resolve();
        await releaseRecoverySave.promise;
      }
      persisted.push(structuredClone(workflow));
    },
  });
  const started = await manager.start({ steps: [{ id: "step", toolName: "tap" }] });
  let settled = false;
  const waiting = manager.wait(started.id).then(value => { settled = true; return value; });
  await recoverySaveEntered.promise;
  await Promise.resolve();
  assert.equal(settled, false);
  releaseRecoverySave.resolve();
  const result = await waiting;
  assert.equal(result.status, "verification_required");
  assert.equal(result.steps[0].status, "verification_required");
  assert.equal(persisted.at(-1).status, "verification_required");
});


test("a paused workflow releases its acquired device lock so later work can proceed", async () => {
  const firstEntered = deferred();
  const releaseFirst = deferred();
  const thirdEntered = deferred();
  const releaseThird = deferred();
  const executions = [];
  const device = { platform: "android", serial: "device-1" };
  const manager = createUixtWorkflowManager({
    executeStep: async step => {
      executions.push(step.id);
      if (step.id === "first") {
        firstEntered.resolve();
        await releaseFirst.promise;
      }
      if (step.id === "third") {
        thirdEntered.resolve();
        await releaseThird.promise;
      }
      return { ok: true };
    },
  });
  const first = await manager.start({ steps: [{ id: "first", toolName: "tap", device }] });
  await firstEntered.promise;
  const second = await manager.start({ steps: [{ id: "second", toolName: "tap", device }] });
  for (let attempt = 0; attempt < 20 && manager.getCapacity().queuedDeviceOperations < 1; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  assert.equal(manager.getCapacity().queuedDeviceOperations, 1);
  await manager.pause(second.id);
  const third = await manager.start({ steps: [{ id: "third", toolName: "tap", device }] });
  releaseFirst.resolve();
  await thirdEntered.promise;
  assert.deepEqual(executions, ["first", "third"]);
  releaseThird.resolve();
  await manager.wait(first.id);
  await manager.wait(third.id);
  assert.equal(manager.get(second.id).status, "paused");
  await manager.resume(second.id);
  await manager.wait(second.id);
  assert.deepEqual(executions, ["first", "third", "second"]);
});


test("a global UIXT operation is a barrier for subsequently queued device work", async () => {
  const firstEntered = deferred();
  const releaseFirst = deferred();
  const globalEntered = deferred();
  const releaseGlobal = deferred();
  const laterDeviceEntered = deferred();
  const order = [];
  const manager = createUixtWorkflowManager({
    executeStep: async step => {
      order.push(step.id);
      if (step.id === "device-before") {
        firstEntered.resolve();
        await releaseFirst.promise;
      }
      if (step.id === "global") {
        globalEntered.resolve();
        await releaseGlobal.promise;
      }
      if (step.id === "device-after") laterDeviceEntered.resolve();
    },
  });
  const before = await manager.start({ steps: [{ id: "device-before", toolName: "tap", device: { platform: "android", serial: "one" } }] });
  await firstEntered.promise;
  const global = await manager.start({ steps: [{ id: "global", toolName: "inspect" }] });
  for (let attempt = 0; attempt < 20 && manager.getCapacity().queuedDeviceOperations < 1; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  const after = await manager.start({ steps: [{ id: "device-after", toolName: "tap", device: { platform: "ios", serial: "two" } }] });
  releaseFirst.resolve();
  await globalEntered.promise;
  assert.deepEqual(order, ["device-before", "global"]);
  releaseGlobal.resolve();
  await laterDeviceEntered.promise;
  await Promise.all([manager.wait(before.id), manager.wait(global.id), manager.wait(after.id)]);
  assert.deepEqual(order, ["device-before", "global", "device-after"]);
});

test("different UIXT devices can execute concurrently", async () => {
  const entered = [deferred(), deferred()];
  const release = [deferred(), deferred()];
  const manager = createUixtWorkflowManager({
    maxConcurrentDevices: 2,
    executeStep: async step => {
      const index = step.id === "one" ? 0 : 1;
      entered[index].resolve();
      await release[index].promise;
    },
  });
  const one = await manager.start({ steps: [{ id: "one", toolName: "tap", device: { platform: "android", serial: "one" } }] });
  const two = await manager.start({ steps: [{ id: "two", toolName: "tap", device: { platform: "ios", serial: "two" } }] });
  await Promise.all(entered.map(item => item.promise));
  assert.equal(manager.getCapacity().activeDeviceOperations, 2);
  release[0].resolve();
  release[1].resolve();
  await Promise.all([manager.wait(one.id), manager.wait(two.id)]);
});


test("pausing a queued UIXT workflow removes it from the device queue immediately", async () => {
  const entered = deferred();
  const release = deferred();
  const device = { platform: "android", serial: "busy-device" };
  const manager = createUixtWorkflowManager({
    executeStep: async () => { entered.resolve(); await release.promise; },
  });
  const running = await manager.start({ steps: [{ id: "running", toolName: "tap", device }] });
  await entered.promise;
  const queued = await manager.start({ steps: [{ id: "queued", toolName: "tap", device }] });
  assert.equal(manager.getCapacity().queuedDeviceOperations, 1);
  await manager.pause(queued.id);
  assert.equal(manager.getCapacity().queuedDeviceOperations, 0);
  assert.equal(manager.get(queued.id).status, "paused");
  release.resolve();
  await manager.wait(running.id);
  await manager.resume(queued.id);
  await manager.wait(queued.id);
  assert.equal(manager.get(queued.id).status, "succeeded");
});

test("cancelling a queued UIXT workflow completes without waiting for the device lock", async () => {
  const entered = deferred();
  const release = deferred();
  const device = { platform: "android", serial: "busy-device" };
  const manager = createUixtWorkflowManager({
    executeStep: async () => { entered.resolve(); await release.promise; },
  });
  const running = await manager.start({ steps: [{ id: "running", toolName: "tap", device }] });
  await entered.promise;
  const queued = await manager.start({ steps: [{ id: "queued", toolName: "tap", device }] });
  assert.equal(manager.getCapacity().queuedDeviceOperations, 1);
  await manager.cancel(queued.id);
  const cancelled = await manager.wait(queued.id);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(manager.getCapacity().queuedDeviceOperations, 0);
  release.resolve();
  await manager.wait(running.id);
});
