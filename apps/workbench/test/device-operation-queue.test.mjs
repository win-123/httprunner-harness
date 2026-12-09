import test from "node:test";
import assert from "node:assert/strict";
import { createDeviceOperationQueue } from "../src/device-operation-queue.mjs";

test("serializes device operations in submission order", async () => {
  const run = createDeviceOperationQueue();
  const events = [];
  let releaseFirst;
  const first = run(async () => {
    events.push("first:start");
    await new Promise(resolve => { releaseFirst = resolve; });
    events.push("first:end");
    return "first-result";
  });
  const second = run(async () => {
    events.push("second:start");
    events.push("second:end");
    return "second-result";
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ["first:start"]);
  releaseFirst();
  assert.deepEqual(await Promise.all([first, second]), ["first-result", "second-result"]);
  assert.deepEqual(events, ["first:start", "first:end", "second:start", "second:end"]);
});

test("a failed device operation does not block later operations", async () => {
  const run = createDeviceOperationQueue();
  const events = [];
  const failed = run(async () => {
    events.push("failed");
    throw new Error("device selection failed");
  });
  const recovered = run(async () => {
    events.push("recovered");
    return "ok";
  });
  await assert.rejects(failed, /device selection failed/);
  assert.equal(await recovered, "ok");
  assert.deepEqual(events, ["failed", "recovered"]);
});

test("rejects invalid queue operations without poisoning the queue", async () => {
  const run = createDeviceOperationQueue();
  assert.throws(() => run(null), /must be a function/);
  assert.equal(await run(async () => 42), 42);
});

test("device calls keep their selected-device snapshot while a switch waits", async () => {
  const run = createDeviceOperationQueue();
  let selectedDevice = "android-A";
  let releaseCall;
  let calledDevice;
  const call = run(async () => {
    const snapshot = selectedDevice;
    await new Promise(resolve => { releaseCall = resolve; });
    calledDevice = snapshot;
  });
  const switchDevice = run(async () => {
    selectedDevice = "ios-B";
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(selectedDevice, "android-A");
  releaseCall();
  await Promise.all([call, switchDevice]);
  assert.equal(calledDevice, "android-A");
  assert.equal(selectedDevice, "ios-B");
});
