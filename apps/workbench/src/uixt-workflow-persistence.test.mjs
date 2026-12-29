import test from "node:test";
import assert from "node:assert/strict";
import { createUixtWorkflowManager } from "./uixt-workflow.mjs";

test("workflow creation is not registered or executed when its initial snapshot cannot be saved", async () => {
  let executed = false;
  const manager = createUixtWorkflowManager({
    executeStep: async () => { executed = true; },
    persist: async () => { throw new Error("workflow history is read-only"); },
  });

  await assert.rejects(
    manager.start({ steps: [{ id: "first", toolName: "tap" }] }),
    error => error.message === "workflow history is read-only"
      && error.uixtWorkflowPersistenceFailure === true,
  );
  assert.deepEqual(manager.list(), []);
  assert.equal(executed, false);
  assert.deepEqual(manager.getCapacity(), {
    activeDeviceOperations: 0,
    maxConcurrentDevices: 2,
    queuedDeviceOperations: 0,
  });
});
