import test from "node:test";
import assert from "node:assert/strict";
import { createUixtWorkflowManager } from "./uixt-workflow.mjs";

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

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
