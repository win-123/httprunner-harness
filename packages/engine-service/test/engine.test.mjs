import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { HttpRunnerEngineService } from "../src/index.mjs";

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => { child.killed = true; queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  child.pid = 123;
  return child;
}

test("executes through the managed runtime and streams output", async () => {
  const child = fakeChild();
  let received;
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async (...args) => { received = args; return child; } } });
  const output = [];
  const promise = engine.execute(["run", "case.yaml"], { cwd: "/workspace", onOutput: event => output.push(event) });
  await new Promise(resolve => setImmediate(resolve));
  child.stdout.write("running");
  child.emit("close", 0, null);
  assert.deepEqual(await promise, { status: "succeeded", exitCode: 0, signal: null });
  assert.deepEqual(received[0], ["run", "case.yaml"]);
  assert.equal(received[1].cwd, "/workspace");
  assert.equal(output[0].text, "running");
});

test("rejects unsafe argument shapes and invalid timeout", async () => {
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => fakeChild() } });
  await assert.rejects(engine.execute("run case.yaml"), /string array/);
  await assert.rejects(engine.execute(["run", "bad\0arg"]), /string array/);
  await assert.rejects(engine.execute(["run"], { timeoutMs: 0 }), /positive finite/);
});

test("returns cancelled without spawning when already aborted", async () => {
  let spawned = false;
  const controller = new AbortController();
  controller.abort();
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => { spawned = true; } } });
  assert.deepEqual(await engine.execute(["run"], { signal: controller.signal }), { status: "cancelled", exitCode: null, signal: null });
  assert.equal(spawned, false);
});

test("cancels a running process when its signal aborts", async () => {
  const child = fakeChild();
  const controller = new AbortController();
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => child } });
  const promise = engine.execute(["run"], { signal: controller.signal });
  controller.abort();
  assert.deepEqual(await promise, { status: "cancelled", exitCode: null, signal: "SIGTERM" });
});
