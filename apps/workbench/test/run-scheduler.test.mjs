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

test("queue positions stay contiguous after cancellation and promote the next run to active", async () => {
  const scheduler = createRunScheduler();
  const firstGate = deferred();
  const secondGate = deferred();
  const firstStarted = deferred();
  const secondStarted = deferred();
  const first = makeRun("position-first");
  const removed = makeRun("position-removed");
  const second = makeRun("position-second");
  const third = makeRun("position-third");

  scheduler.enqueue(first, async () => { firstStarted.resolve(); await firstGate.promise; });
  scheduler.enqueue(removed, async () => assert.fail("removed queue entry must never execute"));
  scheduler.enqueue(second, async () => { secondStarted.resolve(); await secondGate.promise; });
  scheduler.enqueue(third, async () => {});

  await firstStarted.promise;
  assert.equal(scheduler.getQueuePosition(first.id), 0);
  assert.equal(scheduler.getQueuePosition(removed.id), 2);
  assert.equal(scheduler.getQueuePosition(second.id), 3);
  assert.equal(scheduler.getQueuePosition(third.id), 4);
  assert.equal(scheduler.getSnapshot().size, 4);

  assert.equal(scheduler.cancel(removed.id).status, "queued");
  assert.equal(scheduler.getQueuePosition(removed.id), null);
  assert.equal(scheduler.getQueuePosition(second.id), 2);
  assert.equal(scheduler.getQueuePosition(third.id), 3);
  assert.deepEqual(scheduler.getSnapshot().queuedRunIds, [second.id, third.id]);
  assert.equal(scheduler.getSnapshot().size, 3);

  firstGate.resolve();
  await secondStarted.promise;
  assert.equal(scheduler.activeRunId, second.id);
  assert.equal(scheduler.getQueuePosition(second.id), 0);
  assert.equal(scheduler.getQueuePosition(third.id), 2);

  secondGate.resolve();
  while (scheduler.size) await new Promise(resolve => setImmediate(resolve));
  assert.equal(scheduler.getQueuePosition(third.id), null);
  assert.equal(scheduler.getSnapshot().size, 0);
});

test("a run cancelled before the scheduled drain starts never enters execution", async () => {
  const scheduler = createRunScheduler();
  const run = makeRun("cancel-before-drain");
  let executions = 0;

  scheduler.enqueue(run, async () => { executions += 1; });
  assert.equal(run.status, "queued");
  assert.equal(scheduler.cancel(run.id).status, "queued");
  assert.equal(run.controller.signal.aborted, true);
  assert.equal(scheduler.getSnapshot().size, 0);

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(executions, 0);
  assert.equal(scheduler.activeRunId, null);
  assert.deepEqual(scheduler.getSnapshot().queuedRunIds, []);
});


test("multiple queued cancellations preserve FIFO order and promote remaining work", async () => {
  const scheduler = createRunScheduler();
  const activeGate = deferred();
  const keptGate = deferred();
  const activeStarted = deferred();
  const keptStarted = deferred();
  const events = [];
  const active = makeRun("multi-active");
  const cancelledFirst = makeRun("multi-cancel-first");
  const kept = makeRun("multi-kept");
  const cancelledLast = makeRun("multi-cancel-last");
  const final = makeRun("multi-final");

  scheduler.enqueue(active, async () => {
    events.push("active");
    activeStarted.resolve();
    await activeGate.promise;
  });
  scheduler.enqueue(cancelledFirst, async () => { events.push("cancelled-first"); });
  scheduler.enqueue(kept, async () => {
    events.push("kept");
    keptStarted.resolve();
    await keptGate.promise;
  });
  scheduler.enqueue(cancelledLast, async () => { events.push("cancelled-last"); });
  scheduler.enqueue(final, async () => { events.push("final"); });

  await activeStarted.promise;
  assert.deepEqual(scheduler.getSnapshot().queuedRunIds, [
    cancelledFirst.id, kept.id, cancelledLast.id, final.id,
  ]);
  assert.equal(scheduler.cancel(cancelledFirst.id).status, "queued");
  assert.equal(scheduler.cancel(cancelledLast.id).status, "queued");
  assert.equal(cancelledFirst.controller.signal.aborted, true);
  assert.equal(cancelledLast.controller.signal.aborted, true);
  assert.deepEqual(scheduler.getSnapshot().queuedRunIds, [kept.id, final.id]);
  assert.equal(scheduler.getQueuePosition(kept.id), 2);
  assert.equal(scheduler.getQueuePosition(final.id), 3);
  assert.equal(scheduler.getSnapshot().size, 3);

  activeGate.resolve();
  await keptStarted.promise;
  assert.equal(scheduler.activeRunId, kept.id);
  assert.equal(scheduler.getQueuePosition(kept.id), 0);
  assert.equal(scheduler.getQueuePosition(final.id), 2);
  assert.deepEqual(events, ["active", "kept"]);

  keptGate.resolve();
  while (scheduler.size) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ["active", "kept", "final"]);
  assert.equal(scheduler.getSnapshot().size, 0);
  assert.equal(scheduler.activeRunId, null);
});


test("repeated cancellation of an active run remains idempotent until execution settles", async () => {
  const scheduler = createRunScheduler();
  const gate = deferred();
  const started = deferred();
  const active = makeRun("repeat-active-cancel");
  let executions = 0;

  scheduler.enqueue(active, async () => {
    executions += 1;
    started.resolve();
    await gate.promise;
  });
  await started.promise;

  const first = scheduler.cancel(active.id);
  const second = scheduler.cancel(active.id);
  assert.deepEqual(first, { cancelled: true, status: "running" });
  assert.deepEqual(second, { cancelled: true, status: "running" });
  assert.equal(active.controller.signal.aborted, true);
  assert.equal(scheduler.activeRunId, active.id);
  assert.equal(scheduler.getSnapshot().size, 1);
  assert.equal(scheduler.getQueuePosition(active.id), 0);
  assert.equal(executions, 1);

  gate.resolve();
  while (scheduler.size) await new Promise(resolve => setImmediate(resolve));
  assert.equal(scheduler.activeRunId, null);
  assert.equal(scheduler.cancel(active.id).status, "not_found");
  assert.equal(executions, 1);
});


test("an escaped task failure is recorded, reported, and does not block later queued runs", async () => {
  const reportedFailures = [];
  const scheduler = createRunScheduler({
    onTaskError: async (run, error) => {
      reportedFailures.push({ id: run.id, message: error.message });
    },
  });
  const failed = makeRun("escaped-failure");
  const next = makeRun("after-escaped-failure");
  const nextStarted = deferred();

  scheduler.enqueue(failed, async () => {
    throw new Error("unexpected executor failure");
  });
  scheduler.enqueue(next, async () => {
    nextStarted.resolve();
  });

  await nextStarted.promise;
  while (scheduler.size) await new Promise(resolve => setImmediate(resolve));

  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "unexpected executor failure");
  assert.deepEqual(reportedFailures, [{ id: failed.id, message: "unexpected executor failure" }]);
  assert.equal(next.status, "starting");
  assert.equal(scheduler.activeRunId, null);
  assert.equal(scheduler.getSnapshot().size, 0);
});
