import assert from "node:assert/strict";
import test from "node:test";
import { PassThrough } from "node:stream";
import { createAgentSidecar } from "../src/main.mjs";

function setup(runtimeVersion = "24.22.3", approvalTimeoutMs = 65_000) {
  const input = new PassThrough();
  const output = new PassThrough();
  const errorOutput = new PassThrough();
  const chunks = [];
  output.on("data", chunk => chunks.push(chunk.toString()));
  const calls = [];
  const harness = {
    client: {
      start() { calls.push("client.start"); },
      onRequest(handler) { calls.push({ approvalHandler: handler }); },
    },
    async start() { calls.push("harness.start"); },
    async run(value, options) {
      calls.push({ input: value, options });
      options.onNotification({ method: "session.event", params: { sessionId: "s1" } });
      return { sessionId: options.sessionId ?? "s1", finalResponse: "ok", finishReason: "completed", events: [], notifications: [] };
    },
    async close() { calls.push("harness.close"); },
  };
  const sidecar = createAgentSidecar({
    input, output, errorOutput, runtimeVersion, approvalTimeoutMs,
    sdkLoader: async () => ({ DeepSeekHarness: class {
      constructor(options) { calls.push({ options }); Object.assign(this, harness); }
    } }),
  });
  const frames = () => chunks.join("").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  return { sidecar, calls, frames };
}

test("initializes SDK profile with pinned runtime options and approval bridge", async () => {
  const { sidecar, calls, frames } = setup();
  await sidecar.handleFrame({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
    workspace: "/workspace", dshHome: "/data/dsh", provider: "deepseek-official", model: "deepseek-v4-flash",
  } });
  assert.equal(sidecar.getState(), "ready");
  const options = calls.find(item => item.options)?.options;
  assert.equal(options.profile, "sdk");
  assert.equal(options.approvalRequests, true);
  assert.equal(options.cwd, "/workspace");
  assert.ok(calls.includes("client.start"));
  assert.ok(calls.includes("harness.start"));
  assert.ok(frames().some(frame => frame.id === 1 && frame.result?.state === "ready"));
  await sidecar.close();
});

test("routes prompt results and session notifications to the host", async () => {
  const { sidecar, calls, frames } = setup();
  await sidecar.handleFrame({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
    workspace: "/workspace", dshHome: "/data/dsh", provider: "deepseek-official", model: "deepseek-v4-flash",
  } });
  await sidecar.handleFrame({ jsonrpc: "2.0", id: 2, method: "prompt", params: { input: "run smoke", sessionId: "s1" } });
  assert.equal(calls.find(item => item.input)?.input, "run smoke");
  assert.equal(calls.find(item => item.input)?.options.sessionId, "s1");
  assert.ok(frames().some(frame => frame.method === "session/notification"));
  assert.ok(frames().some(frame => frame.id === 2 && frame.result?.finalResponse === "ok"));
  await sidecar.close();
});

test("approval requests are answered by the host and default to rejection", async () => {
  const { sidecar, calls, frames } = setup();
  await sidecar.handleFrame({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
    workspace: "/workspace", dshHome: "/data/dsh", provider: "deepseek-official", model: "deepseek-v4-flash",
  } });
  const handler = calls.find(item => item.approvalHandler)?.approvalHandler;
  assert.equal(typeof handler, "function");
  const pending = handler("approval/request", { sessionId: "s1", toolName: "httprunner.run_testcase" });
  await new Promise(resolve => setImmediate(resolve));
  const request = frames().find(frame => frame.method === "approval/request");
  assert.equal(request.params.toolName, "httprunner.run_testcase");
  await sidecar.handleFrame({ jsonrpc: "2.0", id: request.id, result: { outcome: "rejected" } });
  assert.deepEqual(await pending, { outcome: "rejected" });
  await sidecar.close();
});

test("rejects unsupported Node versions, malformed initialization, and unknown methods", async () => {
  const unsupported = setup("22.0.0");
  await unsupported.sidecar.handleFrame({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
    workspace: "/workspace", dshHome: "/data/dsh", provider: "deepseek-official", model: "deepseek-v4-flash",
  } });
  assert.match(unsupported.frames().find(frame => frame.id === 1)?.error?.message ?? "", /requires managed Node.js/);

  const { sidecar, frames } = setup();
  await sidecar.handleFrame({ jsonrpc: "2.0", id: 2, method: "initialize", params: {} });
  await sidecar.handleFrame({ jsonrpc: "2.0", id: 3, method: "unknown", params: {} });
  assert.ok(frames().some(frame => frame.id === 2 && frame.error));
  assert.equal(frames().find(frame => frame.id === 3)?.error?.code, -32601);
});

test("concurrent initialize requests share one SDK startup", async () => {
  const { sidecar, calls, frames } = setup();
  const params = {
    workspace: "/workspace", dshHome: "/data/dsh",
    provider: "deepseek-official", model: "deepseek-v4-flash",
  };
  await Promise.all([
    sidecar.handleFrame({ jsonrpc: "2.0", id: 10, method: "initialize", params }),
    sidecar.handleFrame({ jsonrpc: "2.0", id: 11, method: "initialize", params }),
  ]);
  assert.equal(calls.filter(call => call === "harness.start").length, 1);
  assert.ok(frames().some(frame => frame.id === 10 && frame.result?.state === "ready"));
  assert.ok(frames().some(frame => frame.id === 11 && frame.result?.state === "ready"));
  await sidecar.close();
});

test("closing the sidecar rejects outstanding host approval requests", async () => {
  const { sidecar, calls, frames } = setup();
  await sidecar.handleFrame({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
    workspace: "/workspace", dshHome: "/data/dsh",
    provider: "deepseek-official", model: "deepseek-v4-flash",
  } });
  const handler = calls.find(item => item.approvalHandler)?.approvalHandler;
  const pending = handler("approval/request", {
    sessionId: "s1", toolName: "httprunner.run_testcase",
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(frames().some(frame => frame.method === "approval/request"));
  await sidecar.close();
  await assert.rejects(pending, /shutting down/);
  assert.equal(sidecar.getState(), "closed");
});

test("shutdown during SDK loading prevents late runtime construction", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const errorOutput = new PassThrough();
  const chunks = [];
  output.on("data", chunk => chunks.push(chunk.toString()));
  let resolveSdk;
  const sdkPromise = new Promise(resolve => { resolveSdk = resolve; });
  let constructions = 0;
  const sidecar = createAgentSidecar({
    input, output, errorOutput,
    runtimeVersion: "24.22.3",
    sdkLoader: () => sdkPromise,
  });
  const initialization = sidecar.handleFrame({
    jsonrpc: "2.0", id: 21, method: "initialize", params: {
      workspace: "/workspace", dshHome: "/data/dsh",
      provider: "deepseek-official", model: "deepseek-v4-flash",
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  const closing = sidecar.close();
  resolveSdk({
    DeepSeekHarness: class {
      constructor() { constructions += 1; }
    },
  });
  await Promise.all([initialization, closing]);
  const frames = chunks.join("").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  assert.equal(constructions, 0);
  assert.ok(frames.some(frame => frame.id === 21 && frame.error));
  assert.equal(sidecar.getState(), "closed");
});

test("closing during an active prompt rejects the prompt waiting on host approval", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const errorOutput = new PassThrough();
  const chunks = [];
  output.on("data", chunk => chunks.push(chunk.toString()));
  let approvalHandler;
  let harnessClosed = false;
  let approvalPromise;
  let signalRunStarted;
  const runStarted = new Promise(resolve => { signalRunStarted = resolve; });
  const sidecar = createAgentSidecar({
    input, output, errorOutput,
    runtimeVersion: "24.22.3",
    sdkLoader: async () => ({ DeepSeekHarness: class {
      constructor() { this.client = { start() {}, onRequest(handler) { approvalHandler = handler; } }; }
      async start() {}
      async run() {
        approvalPromise = approvalHandler("approval/request", { sessionId: "shutdown-session", toolName: "httprunner.run_testcase" });
        signalRunStarted();
        return approvalPromise.then(() => ({ finalResponse: "unexpected" }));
      }
      async close() { harnessClosed = true; }
    } }),
  });
  await sidecar.handleFrame({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
    workspace: "/workspace", dshHome: "/data/dsh", provider: "deepseek-official", model: "deepseek-v4-flash",
  } });
  const prompt = sidecar.handleFrame({ jsonrpc: "2.0", id: 2, method: "prompt", params: { input: "run selected case", sessionId: "shutdown-session" } });
  await runStarted;
  assert.equal(typeof approvalPromise?.then, "function", "the SDK prompt should be waiting for host approval");
  assert.ok(chunks.join("").includes("approval/request"));
  await sidecar.close();
  await prompt;
  assert.equal(harnessClosed, true);
  assert.equal(sidecar.getState(), "closed");
  const frames = chunks.join("").trim().split(String.fromCharCode(10)).filter(Boolean).map(line => JSON.parse(line));
  assert.ok(frames.some(frame => frame.id === 2 && frame.error), "the interrupted prompt should return a JSON-RPC error");
});

test("only the exact allowed-once host outcome is forwarded as SDK approval", async () => {
  for (const outcome of ["approved", "allow", true, "allowed", null, undefined]) {
    const { sidecar, calls, frames } = setup();
    await sidecar.handleFrame({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
      workspace: "/workspace", dshHome: "/data/dsh", provider: "deepseek-official", model: "deepseek-v4-flash",
    } });
    const handler = calls.find(item => item.approvalHandler)?.approvalHandler;
    const pending = handler("approval/request", { sessionId: "s-invalid-outcome", toolName: "httprunner.run_testcase" });
    await new Promise(resolve => setImmediate(resolve));
    const request = frames().find(frame => frame.method === "approval/request");
    await sidecar.handleFrame({ jsonrpc: "2.0", id: request.id, result: { outcome } });
    assert.deepEqual(await pending, { outcome: "rejected" }, "non-canonical approval values must fail closed");
    await sidecar.close();
  }
});

test("concurrent host approvals keep request ids and outcomes isolated", async () => {
  const { sidecar, calls, frames } = setup();
  await sidecar.handleFrame({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
    workspace: "/workspace", dshHome: "/data/dsh", provider: "deepseek-official", model: "deepseek-v4-flash",
  } });
  const handler = calls.find(item => item.approvalHandler)?.approvalHandler;
  const first = handler("approval/request", { sessionId: "session-first", toolName: "httprunner.run_testcase" });
  const second = handler("approval/request", { sessionId: "session-second", toolName: "httprunner.run_testcase" });
  await new Promise(resolve => setImmediate(resolve));
  const requests = frames().filter(frame => frame.method === "approval/request");
  assert.equal(requests.length, 2);
  assert.notEqual(requests[0].id, requests[1].id);
  const firstRequest = requests.find(frame => frame.params.sessionId === "session-first");
  const secondRequest = requests.find(frame => frame.params.sessionId === "session-second");
  assert.ok(firstRequest);
  assert.ok(secondRequest);
  await sidecar.handleFrame({ jsonrpc: "2.0", id: secondRequest.id, result: { outcome: "allowed-once" } });
  await sidecar.handleFrame({ jsonrpc: "2.0", id: firstRequest.id, result: { outcome: "rejected" } });
  assert.deepEqual(await first, { outcome: "rejected" });
  assert.deepEqual(await second, { outcome: "allowed-once" });
  await sidecar.close();
});

test("host approval timeout rejects the SDK request and ignores late authorization", async () => {
  const { sidecar, calls, frames } = setup("24.22.3", 100);
  await sidecar.handleFrame({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
    workspace: "/workspace", dshHome: "/data/dsh", provider: "deepseek-official", model: "deepseek-v4-flash",
  } });
  const handler = calls.find(item => item.approvalHandler)?.approvalHandler;
  const pending = handler("approval/request", { sessionId: "s-timeout", toolName: "httprunner.run_testcase" });
  const rejection = assert.rejects(pending, /Host approval timed out/);
  await new Promise(resolve => setImmediate(resolve));
  const request = frames().find(frame => frame.method === "approval/request");
  assert.ok(request);
  await rejection;
  await sidecar.handleFrame({ jsonrpc: "2.0", id: request.id, result: { outcome: "allowed-once" } });
  assert.equal(sidecar.getState(), "ready");
  await sidecar.close();
});


test("preserves host cancellation and propagates host approval transport errors", async () => {
  const { sidecar, calls, frames } = setup();
  await sidecar.handleFrame({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
    workspace: "/workspace", dshHome: "/data/dsh", provider: "deepseek-official", model: "deepseek-v4-flash",
  } });
  const handler = calls.find(item => item.approvalHandler)?.approvalHandler;

  const cancelled = handler("approval/request", { sessionId: "s-cancelled", toolName: "httprunner.run_testcase" });
  await new Promise(resolve => setImmediate(resolve));
  const cancelledRequest = frames().find(frame => frame.method === "approval/request");
  await sidecar.handleFrame({ jsonrpc: "2.0", id: cancelledRequest.id, result: { outcome: "cancelled" } });
  assert.deepEqual(await cancelled, { outcome: "cancelled" });

  const failed = handler("approval/request", { sessionId: "s-transport-error", toolName: "httprunner.run_testcase" });
  await new Promise(resolve => setImmediate(resolve));
  const failedRequest = frames().find(frame => frame.method === "approval/request" && frame.params.sessionId === "s-transport-error");
  await sidecar.handleFrame({ jsonrpc: "2.0", id: failedRequest.id, error: { code: -32001, message: "host approval UI unavailable" } });
  await assert.rejects(failed, /host approval UI unavailable/);
  await sidecar.close();
});
