import assert from "node:assert/strict";
import test from "node:test";
import { createApplicationServiceLifecycle } from "../src/service-lifecycle.mjs";

function fixtures({ runtimePhase = "ready", mcpStart = async () => ({ state: "ready" }) } = {}) {
  let runtimeStarts = 0;
  let mcpStarts = 0;
  let mcpStops = 0;
  let resolveRuntime;
  const runtimeController = {
    start() {
      if (this.started) return false;
      this.started = true;
      runtimeStarts += 1;
      if (!this.promise) this.promise = new Promise(resolve => { resolveRuntime = resolve; });
      return true;
    },
    started: false,
    promise: null,
    getSnapshot: () => ({ phase: runtimePhase }),
    retry() {
      runtimePhase = "checking";
      this.started = false;
      this.promise = null;
      this.start();
      return { accepted: true, status: { phase: runtimePhase } };
    },
    complete(phase = "ready") {
      runtimePhase = phase;
      resolveRuntime?.();
    },
  };
  const mcpService = {
    state: "stopped",
    async start() {
      mcpStarts += 1;
      const result = await mcpStart();
      this.state = result.state;
      return result;
    },
    async stop() {
      mcpStops += 1;
      this.state = "stopped";
      return { state: "stopped", running: false };
    },
    getStatus() { return { state: this.state, running: this.state === "ready" }; },
  };
  return { runtimeController, mcpService, counts: () => ({ runtimeStarts, mcpStarts, mcpStops }) };
}

test("prepares the runtime then starts MCP exactly once during application startup", async () => {
  const f = fixtures();
  const lifecycle = createApplicationServiceLifecycle(f);
  const first = lifecycle.start();
  const second = lifecycle.start();
  assert.equal(first, second);
  f.runtimeController.complete();
  const status = await first;
  assert.equal(status.state, "ready");
  assert.deepEqual(f.counts(), { runtimeStarts: 1, mcpStarts: 1, mcpStops: 0 });
});

test("does not start MCP when runtime initialization fails", async () => {
  const errors = [];
  let lifecycle;
  let observedFailureState;
  const f = fixtures({ runtimePhase: "checking" });
  lifecycle = createApplicationServiceLifecycle({ ...f, onError: error => {
    errors.push(error.message);
    observedFailureState = lifecycle.getStatus().state;
  } });
  const pending = lifecycle.start();
  f.runtimeController.complete("failed");
  const status = await pending;
  assert.equal(status.state, "failed");
  assert.equal(observedFailureState, "failed");
  assert.equal(f.counts().mcpStarts, 0);
  assert.match(errors[0], /runtime is not ready/i);
});

test("shutdown during runtime preparation prevents a late MCP start", async () => {
  const f = fixtures();
  const lifecycle = createApplicationServiceLifecycle(f);
  const starting = lifecycle.start();
  const stopping = lifecycle.stop();
  f.runtimeController.complete();
  await starting;
  const stopped = await stopping;
  assert.equal(stopped.state, "stopped");
  assert.deepEqual(f.counts(), { runtimeStarts: 1, mcpStarts: 0, mcpStops: 1 });
});

test("repeated start calls share the same in-flight initialization", async () => {
  const f = fixtures();
  const lifecycle = createApplicationServiceLifecycle(f);
  const calls = Array.from({ length: 5 }, () => lifecycle.start());
  f.runtimeController.complete();
  await Promise.all(calls);
  assert.equal(f.counts().mcpStarts, 1);
});

test("waits for an in-flight MCP start before stopping the child service", async () => {
  let resolveMcpStart;
  const f = fixtures({ mcpStart: () => new Promise(resolve => { resolveMcpStart = resolve; }) });
  const lifecycle = createApplicationServiceLifecycle(f);
  const starting = lifecycle.start();
  f.runtimeController.complete();
  await new Promise(resolve => setImmediate(resolve));
  const stopping = lifecycle.stop();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.counts().mcpStops, 0);
  resolveMcpStart({ state: "ready" });
  await starting;
  const result = await stopping;
  assert.equal(result.state, "stopped");
  assert.deepEqual(f.counts(), { runtimeStarts: 1, mcpStarts: 1, mcpStops: 1 });
});

test("manual MCP stop during runtime preparation cancels the pending MCP start", async () => {
  const f = fixtures();
  const lifecycle = createApplicationServiceLifecycle(f);
  const starting = lifecycle.start();
  const stopping = lifecycle.stopMcp();
  f.runtimeController.complete();
  await starting;
  const result = await stopping;
  assert.equal(result.state, "stopped");
  assert.deepEqual(f.counts(), { runtimeStarts: 1, mcpStarts: 0, mcpStops: 1 });
});

test("manual MCP stop waits for an in-flight MCP handshake before stopping", async () => {
  let resolveMcpStart;
  const f = fixtures({ mcpStart: () => new Promise(resolve => { resolveMcpStart = resolve; }) });
  const lifecycle = createApplicationServiceLifecycle(f);
  const starting = lifecycle.start();
  f.runtimeController.complete();
  await new Promise(resolve => setImmediate(resolve));
  const stopping = lifecycle.stopMcp();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.counts().mcpStops, 0);
  resolveMcpStart({ state: "ready" });
  await starting;
  const result = await stopping;
  assert.equal(result.state, "stopped");
  assert.deepEqual(f.counts(), { runtimeStarts: 1, mcpStarts: 1, mcpStops: 1 });
});

test("a new MCP start waits until an in-progress manual stop has completed", async () => {
  const f = fixtures();
  const lifecycle = createApplicationServiceLifecycle(f);
  const initialStart = lifecycle.start();
  f.runtimeController.complete();
  await initialStart;

  let resolveStop;
  const originalStop = f.mcpService.stop.bind(f.mcpService);
  f.mcpService.stop = () => new Promise(resolve => {
    resolveStop = async () => resolve(await originalStop());
  });

  const stopping = lifecycle.stopMcp();
  const starting = lifecycle.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.counts().mcpStarts, 1);
  assert.equal(f.counts().mcpStops, 0);

  await resolveStop();
  const stopped = await stopping;
  assert.equal(stopped.state, "stopped");
  const started = await starting;
  assert.equal(started.state, "ready");
  assert.deepEqual(f.counts(), { runtimeStarts: 2, mcpStarts: 2, mcpStops: 1 });
});

test("rejects runtime retry while a manual MCP stop is in progress", async () => {
  const f = fixtures();
  const lifecycle = createApplicationServiceLifecycle(f);
  const initialStart = lifecycle.start();
  f.runtimeController.complete();
  await initialStart;

  let resolveStop;
  f.mcpService.stop = () => new Promise(resolve => { resolveStop = resolve; });
  const stopping = lifecycle.stopMcp();
  const result = await lifecycle.retry();
  assert.equal(result.accepted, false);
  assert.match(result.error, /MCP is stopping/i);
  resolveStop({ state: "stopped", running: false });
  await stopping;
});


test("recovers from a failed first-launch runtime initialization through the application retry path", async () => {
  const errors = [];
  const f = fixtures({ runtimePhase: "checking" });
  const lifecycle = createApplicationServiceLifecycle({
    ...f,
    onError: error => errors.push(error.message),
  });

  const firstStart = lifecycle.start();
  f.runtimeController.complete("failed");
  const failed = await firstStart;
  assert.equal(failed.state, "failed");
  assert.equal(f.counts().mcpStarts, 0);
  assert.match(errors[0], /runtime is not ready/i);

  const retrying = lifecycle.retry();
  assert.equal(f.counts().runtimeStarts, 2);
  f.runtimeController.complete("ready");
  const recovered = await retrying;
  assert.equal(recovered.accepted, true);
  assert.equal(recovered.status.state, "ready");
  assert.deepEqual(f.counts(), { runtimeStarts: 2, mcpStarts: 1, mcpStops: 0 });
  assert.equal(errors.length, 1);
});
