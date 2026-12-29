import test from "node:test";
import assert from "node:assert/strict";
import { recoverInterruptedUixtWorkflowHistory, registerHistoricalUixtWorkflowForRecovery } from "../src/uixt-workflow-startup-recovery.mjs";
import { createUixtWorkflowManager } from "../src/uixt-workflow.mjs";

test("isolates startup recovery failures and retains failed records for retry", async () => {
  const history = [
    { id: "wf-fail", status: "running", steps: [{ id: "a", status: "running" }] },
    { id: "wf-ok", status: "queued", steps: [{ id: "b", status: "pending" }] },
    { id: "wf-done", status: "succeeded", steps: [] },
  ];
  const originalFailedRecord = structuredClone(history[0]);
  const attempted = [];
  const diagnostics = [];
  const result = await recoverInterruptedUixtWorkflowHistory(history, {
    save: async candidate => {
      attempted.push(candidate.id);
      if (candidate.id === "wf-fail") throw new Error("disk unavailable");
    },
    onError: (error, workflow) => diagnostics.push({ message: error.message, id: workflow.id }),
  });

  assert.deepEqual(attempted, ["wf-fail", "wf-ok"]);
  assert.deepEqual(result, { recovered: 1, failed: 1 });
  assert.deepEqual(history[0], originalFailedRecord);
  assert.equal(history[1].status, "interrupted");
  assert.equal(history[1].steps[0].status, "pending");
  assert.equal(history[2].status, "succeeded");
  assert.deepEqual(diagnostics, [{ message: "disk unavailable", id: "wf-fail" }]);
});

test("a failing diagnostic callback cannot prevent later startup recovery", async () => {
  const history = [
    { id: "wf-one", status: "paused", steps: [] },
    { id: "wf-two", status: "cancelling", steps: [] },
  ];
  const saved = [];
  const result = await recoverInterruptedUixtWorkflowHistory(history, {
    save: async workflow => {
      if (workflow.id === "wf-one") throw new Error("disk unavailable");
      saved.push(workflow.id);
    },
    onError: () => { throw new Error("logger failure"); },
  });
  assert.deepEqual(result, { recovered: 1, failed: 1 });
  assert.equal(history[0].status, "paused");
  assert.equal(history[1].status, "interrupted");
  assert.deepEqual(saved, ["wf-two"]);
});


test("re-registers a retained paused historical workflow before explicit resume", async () => {
  const calls = [];
  const persisted = [];
  const manager = createUixtWorkflowManager({
    executeStep: async current => { calls.push(current.id); return { ok: true }; },
    persist: async workflow => persisted.push(structuredClone(workflow)),
  });
  const historical = {
    id: "wf-retry-paused",
    status: "paused",
    steps: [{
      id: "pending-step",
      toolName: "tap",
      arguments: { x: 1 },
      device: { platform: "android", serial: "device-1" },
      status: "pending",
    }],
  };

  const registered = await registerHistoricalUixtWorkflowForRecovery(manager, historical);
  assert.equal(registered.status, "paused");
  assert.equal(manager.get(historical.id).status, "paused");
  assert.equal(persisted[0].status, "paused");
  assert.deepEqual(calls, [], "registering historical data must not execute device actions");

  await manager.resume(historical.id);
  const completed = await manager.wait(historical.id);
  assert.equal(completed.status, "succeeded");
  assert.deepEqual(calls, ["pending-step"]);
});

test("concurrent historical recovery registration reserves the workflow before persistence", async () => {
  let releaseSave;
  let enteredSave;
  const saveEntered = new Promise(resolve => { enteredSave = resolve; });
  const blockedSave = new Promise(resolve => { releaseSave = resolve; });
  const persisted = [];
  const manager = createUixtWorkflowManager({
    executeStep: async () => ({ ok: true }),
    persist: async workflow => {
      enteredSave();
      await blockedSave;
      persisted.push(structuredClone(workflow));
    },
  });
  const historical = {
    id: "wf-concurrent-register",
    status: "paused",
    steps: [{ id: "safe-step", toolName: "tap", arguments: {}, status: "pending" }],
  };
  const first = registerHistoricalUixtWorkflowForRecovery(manager, historical);
  await saveEntered;
  const second = await registerHistoricalUixtWorkflowForRecovery(manager, historical);
  assert.equal(second, null, "the second request must not register while the first save is pending");
  releaseSave();
  const restored = await first;
  assert.equal(restored.status, "paused");
  assert.equal(persisted.length, 1);
  assert.equal(manager.list().length, 1);
});
