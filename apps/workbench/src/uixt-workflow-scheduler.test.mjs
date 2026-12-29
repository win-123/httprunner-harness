import test from "node:test";
import assert from "node:assert/strict";
import { createUixtWorkflowManager } from "./uixt-workflow.mjs";

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

const device = serial => ({ platform: "android", serial });

async function waitForQueuedOperations(manager, expected) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (manager.getCapacity().queuedDeviceOperations === expected) return;
    await Promise.resolve();
  }
  assert.equal(manager.getCapacity().queuedDeviceOperations, expected, "scheduler queue did not reach the expected size");
}

test("workflow scheduler serializes operations targeting the same device", async () => {
  const firstEntered = deferred();
  const releaseFirst = deferred();
  const secondEntered = deferred();
  let calls = 0;
  const manager = createUixtWorkflowManager({
    maxConcurrentDevices: 2,
    executeStep: async step => {
      calls += 1;
      if (calls === 1) {
        firstEntered.resolve();
        await releaseFirst.promise;
      } else {
        secondEntered.resolve();
      }
    },
  });

  const first = await manager.start({ steps: [{ id: "one", toolName: "tap", device: device("emulator-1") }] });
  await firstEntered.promise;
  const second = await manager.start({ steps: [{ id: "two", toolName: "tap", device: device("emulator-1") }] });
  await waitForQueuedOperations(manager, 1);
  assert.equal(calls, 1, "second operation must wait for the first device lock");

  releaseFirst.resolve();
  await secondEntered.promise;
  await Promise.all([manager.wait(first.id), manager.wait(second.id)]);
  assert.equal(calls, 2);
});

test("workflow scheduler runs different devices concurrently", async () => {
  const bothEntered = deferred();
  const release = deferred();
  let calls = 0;
  const manager = createUixtWorkflowManager({
    maxConcurrentDevices: 2,
    executeStep: async () => {
      calls += 1;
      if (calls === 2) bothEntered.resolve();
      await release.promise;
    },
  });

  const first = await manager.start({ steps: [{ id: "one", toolName: "tap", device: device("emulator-1") }] });
  const second = await manager.start({ steps: [{ id: "two", toolName: "tap", device: device("emulator-2") }] });
  await bothEntered.promise;
  assert.equal(calls, 2, "different devices should occupy both concurrency slots");

  release.resolve();
  await Promise.all([manager.wait(first.id), manager.wait(second.id)]);
});

test("workflow scheduler treats a global operation as a barrier for later device work", async () => {
  const deviceOneEntered = deferred();
  const releaseDeviceOne = deferred();
  const globalEntered = deferred();
  const releaseGlobal = deferred();
  const deviceTwoEntered = deferred();
  const releaseDeviceTwo = deferred();
  const entered = [];
  const manager = createUixtWorkflowManager({
    maxConcurrentDevices: 2,
    executeStep: async step => {
      entered.push(step.id);
      if (step.id === "device-one") {
        deviceOneEntered.resolve();
        await releaseDeviceOne.promise;
      } else if (step.id === "global") {
        globalEntered.resolve();
        await releaseGlobal.promise;
      } else {
        deviceTwoEntered.resolve();
        await releaseDeviceTwo.promise;
      }
    },
  });

  const first = await manager.start({ steps: [{ id: "device-one", toolName: "tap", device: device("emulator-1") }] });
  await deviceOneEntered.promise;
  const global = await manager.start({ steps: [{ id: "global", toolName: "inspect" }] });
  const later = await manager.start({ steps: [{ id: "device-two", toolName: "tap", device: device("emulator-2") }] });
  await waitForQueuedOperations(manager, 2);

  releaseDeviceOne.resolve();
  await globalEntered.promise;
  await waitForQueuedOperations(manager, 1);
  assert.deepEqual(entered, ["device-one", "global"], "later device work must not pass the queued global barrier");

  releaseGlobal.resolve();
  await deviceTwoEntered.promise;
  releaseDeviceTwo.resolve();
  await Promise.all([manager.wait(first.id), manager.wait(global.id), manager.wait(later.id)]);
  assert.deepEqual(entered, ["device-one", "global", "device-two"]);
});
