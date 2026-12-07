import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { HttpRunnerEngineService, listHttpRunnerCommands, validateMcpToolArguments } from "../src/index.mjs";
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
test("captures stdout and stderr as structured output events", async () => {
  const child = fakeChild(), output = [], states = [];
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => child } });
  const promise = engine.execute(["run"], { onOutput: event => output.push(event), onState: state => states.push(state) });
  await new Promise(resolve => setImmediate(resolve));
  child.stdout.write("case started\\n");
  child.stderr.write("warning\\n");
  child.emit("close", 0, null);
  assert.deepEqual(await promise, { status: "succeeded", exitCode: 0, signal: null });
  assert.deepEqual(output, [{ stream: "stdout", text: "case started\\n" }, { stream: "stderr", text: "warning\\n" }]);
  assert.equal(states[0].status, "running");
});
test("marks a process as timed out and terminates it", async () => {
  const child = fakeChild();
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => child } });
  const result = await engine.execute(["run"], { timeoutMs: 5 });
  assert.equal(result.status, "timed_out");
  assert.equal(child.killed, true);
});
test("propagates process spawn errors and removes active listeners", async () => {
  const child = fakeChild();
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => child } });
  const promise = engine.execute(["run"]);
  await new Promise(resolve => setImmediate(resolve));
  child.emit("error", new Error("spawn failed"));
  await assert.rejects(promise, /spawn failed/);
});
test("cancels a running process", async () => {
  const child = fakeChild(), controller = new AbortController();
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => child } });
  const promise = engine.execute(["run"], { signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve)); controller.abort();
  assert.deepEqual(await promise, { status: "cancelled", exitCode: null, signal: "SIGTERM" });
});


test("starts managed UIXT MCP stdio server and discovers tools", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.kill = () => { child.killed = true; queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  const runtimeManager = { spawnHrp: async (args, options) => {
    assert.deepEqual(args, ["mcp-server"]);
    assert.deepEqual(options.stdio, ["pipe", "pipe", "pipe"]);
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
          : { tools: [{ name: "tap_xy", description: "Tap coordinates", inputSchema: { type: "object", properties: { x: { type: "number" } } } }] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager });
  const started = await service.start();
  assert.equal(started.state, "ready");
  assert.equal(started.serverInfo.name, "uixt");
  assert.equal(started.tools[0].name, "tap_xy");
  await service.stop();
  assert.equal(service.getStatus().state, "stopped");
});

test("rejects MCP tool calls before startup and unknown tool names", async () => {
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => fakeChild() } });
  await assert.rejects(service.callTool("tap_xy", {}), /not ready/);
});

test("validates MCP tool arguments against discovered JSON schema", () => {
  const tool = { name: "tap", inputSchema: { type: "object", required: ["x", "mode"], additionalProperties: false, properties: {
    x: { type: "integer", minimum: 0, maximum: 100 }, mode: { type: "string", enum: ["single", "double"] }, enabled: { type: "boolean" }
  } } };
  assert.deepEqual(validateMcpToolArguments(tool, { x: 20, mode: "single", enabled: true }), { x: 20, mode: "single", enabled: true });
  assert.throws(() => validateMcpToolArguments(tool, { mode: "single" }), /required/);
  assert.throws(() => validateMcpToolArguments(tool, { x: "20", mode: "single" }), /integer/);
  assert.throws(() => validateMcpToolArguments(tool, { x: 20, mode: "invalid" }), /allowed value/);
  assert.throws(() => validateMcpToolArguments(tool, { x: 20, mode: "single", extra: true }), /Unknown MCP argument/);
});

test("serializes concurrent MCP starts and reuses the ready service", async () => {
  const { HttpRunnerMcpLifecycle } = await import("../src/index.mjs");
  let starts = 0, release;
  const service = { state: "stopped", tools: [], getStatus() { return { state: this.state }; }, async start() { starts++; await new Promise(resolve => { release = resolve; }); this.state = "ready"; return this.getStatus(); }, async stop() { this.state = "stopped"; return this.getStatus(); }, async callTool(name, args) { return { name, args }; } };
  const lifecycle = new HttpRunnerMcpLifecycle({ service });
  const first = lifecycle.start(), second = lifecycle.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(starts, 1);
  release();
  await Promise.all([first, second]);
  assert.equal((await lifecycle.start()).state, "ready");
  assert.equal(starts, 1);
});

test("MCP lifecycle restores failed service on demand without replaying tool calls", async () => {
  const { HttpRunnerMcpLifecycle } = await import("../src/index.mjs");
  let starts = 0, calls = 0;
  const service = { state: "failed", getStatus() { return { state: this.state }; }, async start() { starts++; this.state = "ready"; return this.getStatus(); }, async stop() { this.state = "stopped"; return this.getStatus(); }, async callTool(name, args) { calls++; return { name, args }; } };
  const lifecycle = new HttpRunnerMcpLifecycle({ service });
  assert.deepEqual(await lifecycle.callTool("tap", { x: 1 }), { name: "tap", args: { x: 1 } });
  assert.equal(starts, 1);
  assert.equal(calls, 1);
  await lifecycle.stop();
  assert.equal(service.state, "stopped");
});


test("waits for the managed MCP child to exit before reporting stopped", async () => {
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.killed = false; child.exitCode = null; child.signalCode = null;
  child.kill = signal => {
    child.killed = true;
    assert.equal(signal, "SIGTERM");
    setTimeout(() => { child.signalCode = signal; child.emit("close", null, signal); }, 15);
    return true;
  };
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child } });
  service.child = child;
  service.state = "ready";
  service.tools = [{ name: "tap" }];
  const stopped = await service.stop();
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.running, false);
  assert.equal(service.child, null);
  assert.equal(service.tools.length, 0);
});


test("waits for exit even when a termination signal was already sent", async () => {
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.killed = true; child.exitCode = null; child.signalCode = null;
  child.kill = () => { throw new Error("must not send a duplicate termination signal"); };
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child } });
  service.child = child; service.state = "ready";
  const stopping = service.stop();
  setTimeout(() => { child.signalCode = "SIGTERM"; child.emit("close", null, "SIGTERM"); }, 15);
  const result = await stopping;
  assert.equal(result.state, "stopped");
  assert.equal(result.running, false);
});


test("limits pending MCP requests and releases capacity after timeout", async () => {
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  const service = new HttpRunnerMcpService({
    runtimeManager: { spawnHrp: async () => child },
    requestTimeoutMs: 25,
    maxPendingRequests: 1
  });
  service.child = child; service.state = "ready"; service.tools = [{ name: "tap", inputSchema: { type: "object", properties: {} } }];
  const first = service.callTool("tap", {});
  await assert.rejects(service.callTool("tap", {}), /capacity exceeded/);
  await assert.rejects(first, /timed out/);
  assert.equal(service.pending.size, 0);
  const third = service.callTool("tap", {});
  await assert.rejects(third, /timed out/);
  assert.equal(service.pending.size, 0);
});


test("rejects and clears all pending MCP requests when the child exits unexpectedly", async () => {
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.stdin.on("error", () => {});
  child.killed = false; child.exitCode = null; child.signalCode = null;
  child.kill = signal => { child.killed = true; return true; };
  child.stdin.on("data", chunk => {
    for (const line of chunk.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (request.id && request.method === "initialize") child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", serverInfo: { name: "test", version: "1" } } }) + "\n");
      if (request.id && request.method === "tools/list") child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "tap", inputSchema: { type: "object", properties: {} } }] } }) + "\n");
    }
  });
  const service = new HttpRunnerMcpService({
    runtimeManager: { spawnHrp: async () => child },
    requestTimeoutMs: 1000,
    maxPendingRequests: 3
  });
  await service.start();
  const first = service.callTool("tap", {});
  const second = service.callTool("tap", {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(service.pending.size, 2);
  child.emit("close", 1, null);
  await assert.rejects(first, /exited/);
  await assert.rejects(second, /exited/);
  assert.equal(service.pending.size, 0);
  assert.equal(service.getStatus().state, "failed");
  assert.equal(service.getStatus().running, false);
});


test("emits MCP status changes and performs a protocol health check", async () => {
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.killed = false; child.exitCode = null; child.signalCode = null;
  child.kill = signal => {
    child.killed = true;
    child.signalCode = signal;
    queueMicrotask(() => child.emit("close", null, signal));
    return true;
  };
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child }, requestTimeoutMs: 100 });
  const events = [];
  service.onStatusChange(status => events.push(status.state));
  child.stdin.on("data", chunk => {
    for (const line of chunk.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      let result;
      if (request.method === "initialize") result = { protocolVersion: "2024-11-05", serverInfo: { name: "test", version: "1" } };
      else if (request.method === "tools/list") result = { tools: [] };
      else if (request.method === "ping") result = {};
      else continue;
      child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
    }
  });
  await service.start();
  const result = await service.healthCheck();
  assert.equal(result.healthy, true);
  assert.ok(service.getStatus().lastHealthCheckAt);
  assert.ok(events.includes("starting"));
  assert.ok(events.includes("ready"));
  await service.stop();
  assert.ok(events.includes("stopping"));
  assert.ok(events.includes("stopped"));
});

test("MCP lifecycle restart stops before starting again", async () => {
  const { HttpRunnerMcpLifecycle } = await import("../src/index.mjs");
  const order = [];
  const service = { state: "ready", getStatus() { return { state: this.state }; }, async start() { order.push("start"); this.state = "ready"; return this.getStatus(); }, async stop() { order.push("stop"); this.state = "stopped"; return this.getStatus(); }, async callTool() {} };
  const lifecycle = new HttpRunnerMcpLifecycle({ service });
  await lifecycle.restart();
  assert.deepEqual(order, ["stop", "start"]);
});
