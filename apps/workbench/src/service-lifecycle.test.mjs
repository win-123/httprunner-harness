import assert from "node:assert/strict";
import test from "node:test";
import { createApplicationServiceLifecycle } from "./service-lifecycle.mjs";

function runtimeController({ phase = "ready", deferred = null } = {}) {
  let currentPhase = phase;
  let starts = 0;
  let retries = 0;
  return {
    start() {
      starts += 1;
      return true;
    },
    getSnapshot() {
      return { phase: currentPhase, message: currentPhase === "error" ? "runtime download failed" : null };
    },
    get promise() {
      return deferred?.promise ?? Promise.resolve();
    },
    retry() {
      retries += 1;
      currentPhase = "ready";
      return { accepted: true, status: this.getSnapshot() };
    },
    setPhase(value) {
      currentPhase = value;
    },
    get starts() { return starts; },
    get retries() { return retries; },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function mcpService() {
  const calls = { starts: 0, stops: 0 };
  return {
    calls,
    async start() {
      calls.starts += 1;
      return { state: "ready", running: true };
    },
    async stop() {
      calls.stops += 1;
      return { state: "stopped", running: false };
    },
    getStatus() {
      return { state: calls.starts > calls.stops ? "ready" : "stopped", running: calls.starts > calls.stops };
    },
  };
}

test("starts MCP only after the managed runtime reports ready", async () => {
  const gate = deferred();
  const runtime = runtimeController({ phase: "checking", deferred: gate });
  const mcp = mcpService();
  const lifecycle = createApplicationServiceLifecycle({ runtimeController: runtime, mcpService: mcp });

  const startup = lifecycle.start();
  assert.equal(runtime.starts, 1);
  assert.equal(mcp.calls.starts, 0);
  runtime.setPhase("ready");
  gate.resolve();
  const status = await startup;

  assert.equal(mcp.calls.starts, 1);
  assert.equal(status.state, "ready");
  assert.equal(status.runtime.phase, "ready");
});

test("does not start MCP when runtime initialization fails and exposes the failure", async () => {
  const runtime = runtimeController({ phase: "error" });
  const mcp = mcpService();
  const errors = [];
  const lifecycle = createApplicationServiceLifecycle({
    runtimeController: runtime,
    mcpService: mcp,
    onError: error => errors.push(error.message),
  });

  const status = await lifecycle.start();
  assert.equal(mcp.calls.starts, 0);
  assert.equal(status.state, "failed");
  assert.match(status.error, /runtime download failed/);
  assert.deepEqual(errors, ["runtime download failed"]);
});

test("retry reinitializes a failed runtime before starting MCP", async () => {
  const runtime = runtimeController({ phase: "error" });
  const mcp = mcpService();
  const lifecycle = createApplicationServiceLifecycle({ runtimeController: runtime, mcpService: mcp });

  const result = await lifecycle.retry();
  assert.equal(runtime.retries, 1);
  assert.equal(runtime.starts, 1);
  assert.equal(mcp.calls.starts, 1);
  assert.equal(result.accepted, true);
  assert.equal(result.status.state, "ready");
});

test("shutdown requested during runtime initialization prevents a late MCP start", async () => {
  const gate = deferred();
  const runtime = runtimeController({ phase: "checking", deferred: gate });
  const mcp = mcpService();
  const lifecycle = createApplicationServiceLifecycle({ runtimeController: runtime, mcpService: mcp });

  const startup = lifecycle.start();
  const stopping = lifecycle.stop();
  gate.resolve();

  await startup;
  const stopped = await stopping;
  assert.equal(mcp.calls.starts, 0);
  assert.equal(mcp.calls.stops, 1);
  assert.equal(stopped.state, "stopped");
});
