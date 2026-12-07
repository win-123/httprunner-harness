import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { HttpRunnerEngineService, listHttpRunnerCommands } from "../src/index.mjs";
function fakeChild() {
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.kill = () => { child.killed = true; queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  child.pid = 123; return child;
}
test("executes supported commands through the managed runtime", async () => {
  const child = fakeChild(); let received;
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async (...args) => { received = args; return child; } } });
  const promise = engine.executeCommand("convert", ["case.json", "-o", "case.yaml"]);
  await new Promise(resolve => setImmediate(resolve)); child.emit("close", 0, null);
  assert.deepEqual(await promise, { status: "succeeded", exitCode: 0, signal: null });
  assert.deepEqual(received[0], ["convert", "case.json", "-o", "case.yaml"]);
});
test("lists supported, managed-service, and platform-pending command families", () => {
  const commands = listHttpRunnerCommands();
  assert.ok(commands.find(item => item.name === "run" && item.available));
  assert.ok(commands.find(item => item.name === "mcp-server" && !item.available));
  assert.ok(commands.find(item => item.name === "android" && !item.available));
});
test("rejects unsupported command lifecycle and unsafe arguments", async () => {
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => fakeChild() } });
  await assert.rejects(engine.executeCommand("mcp-server", []), /managed-service/);
  await assert.rejects(engine.executeCommand("not-a-command", []), /Unknown HttpRunner command/);
  await assert.rejects(engine.executeCommand("run", ["bad\0arg"]), /safe strings/);
  await assert.rejects(engine.executeCommand("run", Array(129).fill("x")), /128/);
});
test("validates timeouts and cancellation", async () => {
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => fakeChild() } });
  await assert.rejects(engine.execute(["run"], { timeoutMs: 0 }), /positive finite/);
  const controller = new AbortController(); controller.abort();
  assert.deepEqual(await engine.execute(["run"], { signal: controller.signal }), { status: "cancelled", exitCode: null, signal: null });
});
test("cancels a running process", async () => {
  const child = fakeChild(), controller = new AbortController();
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => child } });
  const promise = engine.execute(["run"], { signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve)); controller.abort();
  assert.deepEqual(await promise, { status: "cancelled", exitCode: null, signal: "SIGTERM" });
});
