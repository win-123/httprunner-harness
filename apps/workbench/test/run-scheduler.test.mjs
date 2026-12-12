import test from "node:test";
import assert from "node:assert/strict";
import { createRunScheduler } from "../src/run-scheduler.mjs";

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function makeRun(id) {
  return { id, status: "created", controller: new AbortController() };
}

test("run scheduler executes accepted runs in FIFO order without overlap", async () => {
  const scheduler = createRunScheduler();
  const firstGate = deferred();
  const started = deferred();
  const events = [];
  const first = makeRun("first");
  const second = makeRun("second");
  scheduler.enqueue(first, async () => {
    events.push("first:start");
    started.resolve();
    await firstGate.promise;
    events.push("first:end");
  });
  scheduler.enqueue(second, async () => { events.push("second:start"); });
  await started.promise;
  assert.equal(first.status, "starting");
  assert.equal(second.status, "queued");
  assert.equal(scheduler.getQueuePosition("first"), 0);
  assert.equal(scheduler.getQueuePosition("second"), 2);
  assert.deepEqual(scheduler.getSnapshot().queuedRunIds, ["second"]);
  assert.deepEqual(events, ["first:start"]);
  firstGate.resolve();
  while (scheduler.size) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ["first:start", "first:end", "second:start"]);
  assert.equal(scheduler.activeRunId, null);
  scheduler.reopen();
  assert.equal(scheduler.size, 0);
});

test("queued run cancellation removes it without starting its task", async () => {
  const scheduler = createRunScheduler();
  const gate = deferred();
  const started = deferred();
  const first = makeRun("first");
  const queued = makeRun("queued");
  scheduler.enqueue(first, async () => { started.resolve(); await gate.promise; });
  scheduler.enqueue(queued, async () => assert.fail("cancelled task must not execute"));
  await started.promise;
  const result = scheduler.cancel("queued");
  assert.equal(result.cancelled, true);
  assert.equal(result.status, "queued");
  assert.equal(queued.controller.signal.aborted, true);
  assert.equal(scheduler.getQueuePosition("queued"), null);
  gate.resolve();
  while (scheduler.size) await new Promise(resolve => setImmediate(resolve));
  assert.equal(scheduler.size, 0);
});

test("scheduler shutdown rejects new work, cancels queued work, and aborts active work", async () => {
  const scheduler = createRunScheduler();
  const gate = deferred();
  const started = deferred();
  const active = makeRun("active");
  const queued = makeRun("queued");
  scheduler.enqueue(active, async () => { started.resolve(); await gate.promise; });
  scheduler.enqueue(queued, async () => assert.fail("shutdown must cancel queued task"));
  await started.promise;
  const result = scheduler.close();
  assert.deepEqual(result.cancelled.map(run => run.id), ["queued"]);
  assert.equal(active.controller.signal.aborted, true);
  assert.equal(queued.controller.signal.aborted, true);
  assert.throws(() => scheduler.enqueue(makeRun("late"), async () => {}), error => error.code === "RUN_SCHEDULER_CLOSED");
  gate.resolve();
  while (scheduler.size) await new Promise(resolve => setImmediate(resolve));
  assert.equal(scheduler.activeRunId, null);
});
