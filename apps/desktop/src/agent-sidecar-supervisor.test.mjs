import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createAgentSidecarSupervisor } from "./agent-sidecar-supervisor.mjs";

function fakeChild() {
  const child = new EventEmitter();
  child.pid = 4321;
  child.exitCode = null;
  child.signalCode = null;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = signal => { child.killed = true; child.signal = signal; return true; };
  child.respond = frame => child.stdout.write(JSON.stringify(frame) + "\n");
  child.close = (code = 0, signal = null) => { child.exitCode = code; child.signalCode = signal; child.emit("close", code, signal); };
  return child;
}

test("starts the sidecar with the managed Node executable and initializes its SDK runtime", async () => {
  const child = fakeChild();
  let spawned;
  const supervisor = createAgentSidecarSupervisor({
    resolveNodeRuntime: async () => ({ executable: "/managed/node", version: "v24.22.3" }),
    sidecarEntrypoint: "/app/agent-sidecar/main.mjs",
    spawnImpl: (...args) => { spawned = args; return child; },
  });
  const started = supervisor.start({
    workspace: "/workspace",
    dshHome: "/data/dsh",
    provider: "deepseek-official",
    model: "deepseek-v4-flash",
  });
  await new Promise(resolve => setImmediate(resolve));
  const frame = child.stdin.read()?.toString().trim();
  assert.ok(frame);
  const request = JSON.parse(frame);
  assert.equal(request.method, "initialize");
  assert.equal(spawned[0], "/managed/node");
  assert.deepEqual(spawned[1], ["/app/agent-sidecar/main.mjs"]);
  assert.equal(spawned[2].env.DSH_HOME, "/data/dsh");
  child.respond({ jsonrpc: "2.0", id: request.id, result: { state: "ready", serverInfo: { name: "sidecar" } } });
  assert.equal((await started).state, "ready");
  assert.equal(supervisor.getStatus().pid, 4321);
});

test("bridges host approval requests and session notifications", async () => {
  const child = fakeChild();
  const approvals = [];
  const notifications = [];
  const supervisor = createAgentSidecarSupervisor({
    resolveNodeRuntime: async () => ({ executable: "/managed/node", version: "24.22.3" }),
    sidecarEntrypoint: "/app/sidecar.mjs",
    spawnImpl: () => child,
    onApprovalRequest: async request => { approvals.push(request); return { outcome: "allowed-once" }; },
    onNotification: (method, params) => notifications.push({ method, params }),
  });
  const started = supervisor.start({ workspace: "/w", dshHome: "/d", provider: "p", model: "m" });
  await new Promise(resolve => setImmediate(resolve));
  const init = JSON.parse(child.stdin.read().toString().trim());
  child.respond({ jsonrpc: "2.0", id: init.id, result: { state: "ready" } });
  await started;
  child.respond({ jsonrpc: "2.0", id: "approval-1", method: "approval/request", params: { toolName: "run" } });
  child.respond({ jsonrpc: "2.0", method: "session/notification", params: { text: "working" } });
  await new Promise(resolve => setImmediate(resolve));
  const approvalResponse = JSON.parse(child.stdin.read().toString().trim());
  assert.equal(approvals.length, 1);
  assert.equal(approvalResponse.id, "approval-1");
  assert.deepEqual(approvalResponse.result, { outcome: "allowed-once" });
  assert.equal(notifications[0].method, "session/notification");
  const closing = supervisor.close();
  await new Promise(resolve => setImmediate(resolve));
  const closeFrame = JSON.parse(child.stdin.read().toString().trim());
  assert.equal(closeFrame.method, "close");
  child.respond({ jsonrpc: "2.0", id: closeFrame.id, result: { state: "closed" } });
  child.close();
  assert.equal((await closing).state, "closed");
});

test("rejects an unmanaged or unsupported Node runtime before spawning", async () => {
  let spawned = false;
  const supervisor = createAgentSidecarSupervisor({
    resolveNodeRuntime: async () => ({ executable: "/usr/bin/node", version: "v20.1.0" }),
    sidecarEntrypoint: "/app/sidecar.mjs",
    spawnImpl: () => { spawned = true; throw new Error("must not spawn"); },
  });
  await assert.rejects(supervisor.start({ workspace: "/w", dshHome: "/d", provider: "p", model: "m" }), /version is not supported/);
  assert.equal(spawned, false);
  assert.equal(supervisor.getStatus().state, "failed");
});

test("does not spawn a sidecar when shutdown wins the managed-runtime resolution race", async () => {
  let resolveRuntime;
  let spawnCount = 0;
  const supervisor = createAgentSidecarSupervisor({
    resolveNodeRuntime: () => new Promise(resolve => { resolveRuntime = resolve; }),
    sidecarEntrypoint: "/app/sidecar.mjs",
    spawnImpl: () => { spawnCount += 1; return fakeChild(); },
  });
  const starting = supervisor.start({ workspace: "/w", dshHome: "/d", provider: "p", model: "m" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(supervisor.getStatus().state, "starting");
  assert.deepEqual(await supervisor.close(), { state: "closed" });
  resolveRuntime({ executable: "/managed/node", version: "v24.22.3" });
  await assert.rejects(starting, /startup was cancelled/);
  assert.equal(spawnCount, 0);
  assert.equal(supervisor.getStatus().state, "closed");
});


test("rejects malformed approval requests and unknown sidecar request methods", async () => {
  const child = fakeChild();
  const supervisor = createAgentSidecarSupervisor({
    resolveNodeRuntime: async () => ({ executable: "/managed/node", version: "24.22.3" }),
    sidecarEntrypoint: "/app/sidecar.mjs",
    spawnImpl: () => child,
  });
  const started = supervisor.start({ workspace: "/w", dshHome: "/d", provider: "p", model: "m" });
  await new Promise(resolve => setImmediate(resolve));
  const init = JSON.parse(child.stdin.read().toString().trim());
  child.respond({ jsonrpc: "2.0", id: init.id, result: { state: "ready" } });
  await started;
  child.respond({ jsonrpc: "2.0", id: {}, method: "approval/request", params: {} });
  child.respond({ jsonrpc: "2.0", id: "unknown-1", method: "host/unknown", params: {} });
  await new Promise(resolve => setImmediate(resolve));
  const replies = child.stdin.read().toString().trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(replies, [
    { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } },
    { jsonrpc: "2.0", id: "unknown-1", error: { code: -32601, message: "Method not found" } },
  ]);
  const closing = supervisor.close();
  await new Promise(resolve => setImmediate(resolve));
  const closeFrame = JSON.parse(child.stdin.read().toString().trim());
  child.respond({ jsonrpc: "2.0", id: closeFrame.id, result: { state: "closed" } });
  child.close();
  await closing;
});
