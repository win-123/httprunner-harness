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

test("runs distinct devices concurrently while serializing the same device", async () => {
  const run = createDeviceOperationQueue({ maxConcurrentDevices: 2 });
  const started = [];
  const release = new Map();
  const a1 = run(async () => { started.push("A1"); await new Promise(resolve => release.set("A1", resolve)); }, { platform: "android", serial: "A" });
  const a2 = run(async () => { started.push("A2"); }, { platform: "android", serial: "A" });
  const b1 = run(async () => { started.push("B1"); await new Promise(resolve => release.set("B1", resolve)); }, { platform: "ios", serial: "B" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, ["A1", "B1"]);
  release.get("A1")();
  release.get("B1")();
  await Promise.all([a1, a2, b1]);
  assert.deepEqual(started, ["A1", "B1", "A2"]);
});

test("global operations are exclusive and form a scheduling barrier", async () => {
  const run = createDeviceOperationQueue({ maxConcurrentDevices: 2 });
  const started = [];
  const release = new Map();
  const a = run(async () => { started.push("device-A"); await new Promise(resolve => release.set("device-A", resolve)); }, { platform: "android", serial: "A" });
  const global = run(async () => { started.push("global"); await new Promise(resolve => release.set("global", resolve)); });
  const b = run(async () => { started.push("device-B"); }, { platform: "ios", serial: "B" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, ["device-A"]);
  release.get("device-A")();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, ["device-A", "global"]);
  release.get("global")();
  await Promise.all([a, global, b]);
  assert.deepEqual(started, ["device-A", "global", "device-B"]);
});

test("reports bounded scheduler capacity and rejects invalid concurrency", async () => {
  assert.throws(() => createDeviceOperationQueue({ maxConcurrentDevices: 9 }), /between 1 and 8/);
  const run = createDeviceOperationQueue({ maxConcurrentDevices: 3 });
  assert.deepEqual(run.getCapacity(), { activeDeviceOperations: 0, maxConcurrentDevices: 3, queuedDeviceOperations: 0 });
});

test("stress-simulates many devices without same-device overlap or capacity overflow", async () => {
  const run = createDeviceOperationQueue({ maxConcurrentDevices: 3 });
  const activeByDevice = new Map();
  let activeTotal = 0;
  let peakTotal = 0;
  const tasks = [];
  for (const serial of ["A", "B", "C", "D", "E"]) {
    for (let index = 0; index < 8; index++) {
      tasks.push(run(async () => {
        const active = (activeByDevice.get(serial) || 0) + 1;
        activeByDevice.set(serial, active);
        assert.equal(active, 1, "same device must never overlap");
        activeTotal++;
        peakTotal = Math.max(peakTotal, activeTotal);
        await new Promise(resolve => setImmediate(resolve));
        activeTotal--;
        activeByDevice.set(serial, activeByDevice.get(serial) - 1);
      }, { platform: "android", serial }));
    }
  }
  await Promise.all(tasks);
  assert.ok(peakTotal <= 3);
  assert.equal(peakTotal, 3);
  assert.ok([...activeByDevice.values()].every(value => value === 0));
});


test("shutdown rejects queued and new device operations, waits for active work, and can reopen", async () => {
  const run = createDeviceOperationQueue({ maxConcurrentDevices: 1 });
  let releaseActive;
  let queuedStarted = false;
  const active = run(async () => new Promise(resolve => { releaseActive = resolve; }), { platform: "android", serial: "A" });
  const queued = run(async () => { queuedStarted = true; }, { platform: "android", serial: "A" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(run.getCapacity().activeDeviceOperations, 1);
  assert.equal(run.getCapacity().queuedDeviceOperations, 1);

  run.close();
  await assert.rejects(queued, error => error.code === "DEVICE_OPERATION_QUEUE_CLOSED" && error.statusCode === 503);
  await assert.rejects(run(async () => "late"), error => error.code === "DEVICE_OPERATION_QUEUE_CLOSED");
  assert.equal(queuedStarted, false);
  assert.equal(run.getCapacity().queuedDeviceOperations, 0);

  let idle = false;
  const waiting = run.waitForIdle().then(() => { idle = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(idle, false, "active device work must be allowed to settle");
  releaseActive();
  await Promise.all([active, waiting]);
  assert.equal(idle, true);
  assert.equal(queuedStarted, false);

  run.reopen();
  assert.equal(await run(async () => "reopened"), "reopened");
});
