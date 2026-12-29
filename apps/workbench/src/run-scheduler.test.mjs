import test from "node:test";
import assert from "node:assert/strict";
import { createRunScheduler } from "./run-scheduler.mjs";

test("closed scheduler rejects a run without accepting it and preserves HTTP 503 metadata", () => {
  const scheduler = createRunScheduler();
  scheduler.close();
  assert.throws(
    () => scheduler.enqueue({ id: "rejected" }, async () => {}),
    error => error.code === "RUN_SCHEDULER_CLOSED" && error.statusCode === 503,
  );
  assert.equal(scheduler.size, 0);
});

test("shutdown returns queued runs and aborts their controllers for caller cleanup", async () => {
  const scheduler = createRunScheduler();
  let release;
  const blocker = new Promise(resolve => { release = resolve; });
  const active = { id: "active", controller: new AbortController() };
  const queued = { id: "queued", controller: new AbortController() };

  scheduler.enqueue(active, async () => { await blocker; });
  await new Promise(resolve => setImmediate(resolve));
  scheduler.enqueue(queued, async () => {});
  const closed = scheduler.close();

  assert.equal(closed.activeRun, active);
  assert.deepEqual(closed.cancelled, [queued]);
  assert.equal(queued.controller.signal.aborted, true);
  assert.equal(active.controller.signal.aborted, true);

  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(scheduler.size, 0);
});

test("a queued run cancelled before execution is returned for finishRun cleanup", async () => {
  const scheduler = createRunScheduler();
  let release;
  const blocker = new Promise(resolve => { release = resolve; });
  const active = { id: "active" };
  const queued = { id: "queued", controller: new AbortController() };

  scheduler.enqueue(active, async () => { await blocker; });
  await new Promise(resolve => setImmediate(resolve));
  scheduler.enqueue(queued, async () => assert.fail("cancelled task must not execute"));

  const result = scheduler.cancel("queued");
  assert.equal(result.status, "queued");
  assert.equal(result.run, queued);
  assert.equal(queued.controller.signal.aborted, true);

  release();
  await new Promise(resolve => setImmediate(resolve));
});

test("shutdown immediately after enqueue captures work before the drain microtask starts", async () => {
  const scheduler = createRunScheduler();
  let executed = false;
  const queued = { id: "queued-before-drain", controller: new AbortController() };

  scheduler.enqueue(queued, async () => { executed = true; });
  const closed = scheduler.close();

  assert.deepEqual(closed.cancelled, [queued]);
  assert.equal(queued.controller.signal.aborted, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(executed, false);
  assert.equal(scheduler.size, 0);
});

test("cancelling an active run aborts its signal and waits for execution to settle", async () => {
  const scheduler = createRunScheduler();
  let startedResolve;
  let finishResolve;
  const started = new Promise(resolve => { startedResolve = resolve; });
  const finish = new Promise(resolve => { finishResolve = resolve; });
  const run = { id: "active-cancel", controller: new AbortController() };
  let observedAbort = false;

  scheduler.enqueue(run, async () => {
    startedResolve();
    await finish;
    observedAbort = run.controller.signal.aborted;
  });
  await started;

  const result = scheduler.cancel(run.id);
  assert.deepEqual(result, { cancelled: true, status: "running" });
  assert.equal(run.controller.signal.aborted, true);
  assert.equal(scheduler.activeRunId, run.id);

  finishResolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(observedAbort, true);
  assert.equal(scheduler.activeRunId, null);
  assert.equal(scheduler.size, 0);
});
