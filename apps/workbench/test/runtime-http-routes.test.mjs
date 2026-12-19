import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { createRuntimeHttpRouteHandler } from "../src/runtime-http-routes.mjs";

async function withHttpServer(dependencies, callback) {
  const route = createRuntimeHttpRouteHandler(dependencies);
  const server = http.createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url || "/", "http://127.0.0.1").pathname;
      const result = await route(request.method, pathname);
      if (!result) {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "Not found." }));
        return;
      }
      response.writeHead(result.statusCode, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify(result.body));
    } catch (error) {
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: error.message }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  try {
    await callback(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

function createDependencies() {
  let runtimeStarted = false;
  let runtimeStartCalls = 0;
  let runtimeInitializations = 0;
  let runtimeRetryResult = {
    statusCode: 202,
    accepted: true,
    status: { phase: "checking" },
  };
  let lifecycleRetryResult = {
    accepted: true,
    status: { state: "ready", runtime: { phase: "ready" }, mcp: { state: "ready" } },
  };
  const controller = {
    start() {
      runtimeStartCalls += 1;
      if (runtimeStarted) return false;
      runtimeStarted = true;
      runtimeInitializations += 1;
      return true;
    },
    getSnapshot() {
      return { phase: runtimeStarted ? "checking" : "idle", message: null };
    },
    retry() { return runtimeRetryResult; },
  };
  const lifecycle = {
    getStatus() {
      return { state: "ready", runtime: { phase: "ready" }, mcp: { state: "ready" } };
    },
    async retry() { return lifecycleRetryResult; },
  };
  return {
    dependencies: {
      getRuntimeInitializationController: () => controller,
      getApplicationServiceLifecycle: () => lifecycle,
    },
    controller,
    lifecycle,
    setRuntimeRetryResult(value) { runtimeRetryResult = value; },
    setLifecycleRetryResult(value) { lifecycleRetryResult = value; },
    getRuntimeStartCalls: () => runtimeStartCalls,
    getRuntimeInitializations: () => runtimeInitializations,
  };
}

test("GET runtime status is served over HTTP and initializes the runtime only once", async () => {
  const fixture = createDependencies();
  await withHttpServer(fixture.dependencies, async baseUrl => {
    const [first, second] = await Promise.all([
      fetch(`${baseUrl}/api/runtime/status`),
      fetch(`${baseUrl}/api/runtime/status`),
    ]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.deepEqual(await first.json(), { phase: "checking", message: null });
    assert.deepEqual(await second.json(), { phase: "checking", message: null });
    assert.equal(fixture.getRuntimeStartCalls(), 2);
    assert.equal(fixture.getRuntimeInitializations(), 1);
  });
});

test("POST runtime retry preserves accepted status and conflict details over HTTP", async () => {
  const fixture = createDependencies();
  fixture.setRuntimeRetryResult({
    statusCode: 409,
    accepted: false,
    status: { phase: "downloading" },
    error: "HttpRunner runtime initialization is already in progress.",
  });
  await withHttpServer(fixture.dependencies, async baseUrl => {
    const response = await fetch(`${baseUrl}/api/runtime/retry`, { method: "POST" });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), {
      accepted: false,
      status: { phase: "downloading" },
      error: "HttpRunner runtime initialization is already in progress.",
    });
  });
});

test("GET application service status returns the runtime and MCP state over HTTP", async () => {
  const fixture = createDependencies();
  await withHttpServer(fixture.dependencies, async baseUrl => {
    const response = await fetch(`${baseUrl}/api/services/status`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      state: "ready",
      runtime: { phase: "ready" },
      mcp: { state: "ready" },
    });
  });
});

test("POST application service retry awaits and returns the lifecycle recovery result", async () => {
  const fixture = createDependencies();
  let resolveRetry;
  let signalRetryCalled;
  const retryCalled = new Promise(resolve => { signalRetryCalled = resolve; });
  fixture.lifecycle.retry = () => {
    signalRetryCalled();
    return new Promise(resolve => { resolveRetry = resolve; });
  };
  await withHttpServer(fixture.dependencies, async baseUrl => {
    const pendingResponse = fetch(`${baseUrl}/api/services/retry`, { method: "POST" });
    await retryCalled;
    resolveRetry({
      accepted: false,
      status: { state: "failed", runtime: { phase: "failed" }, mcp: { state: "stopped" } },
      error: "Runtime initialization failed.",
    });
    const response = await pendingResponse;
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      accepted: false,
      status: { state: "failed", runtime: { phase: "failed" }, mcp: { state: "stopped" } },
      error: "Runtime initialization failed.",
    });
  });
});

test("unknown routes are not claimed by the runtime route handler", async () => {
  const fixture = createDependencies();
  await withHttpServer(fixture.dependencies, async baseUrl => {
    const response = await fetch(`${baseUrl}/api/not-a-runtime-route`);
    assert.equal(response.status, 404);
  });
});
