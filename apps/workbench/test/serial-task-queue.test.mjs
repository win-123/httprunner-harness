import test from "node:test";
import assert from "node:assert/strict";
import { createSerialTaskQueue } from "../src/serial-task-queue.mjs";

test("serial task queue prevents overlapping run-history and archive mutations", async () => {
  const queue = createSerialTaskQueue();
  const events = [];
  let releaseFirst;
  const gate = new Promise(resolve => { releaseFirst = resolve; });
  const first = queue.run(async () => {
    events.push("finish:begin");
    await gate;
    events.push("finish:archive-saved");
  });
  const deletion = queue.run(async () => {
    events.push("delete:history-committed");
    events.push("delete:prune");
  });
  const diagnostics = queue.run(async () => {
    events.push("diagnostics");
    return { referenced: true };
  });

  assert.deepEqual(events, ["finish:begin"]);
  assert.equal(queue.pending, 3);
  releaseFirst();
  await Promise.all([first, deletion, diagnostics]);
  assert.deepEqual(events, [
    "finish:begin",
    "finish:archive-saved",
    "delete:history-committed",
    "delete:prune",
    "diagnostics",
  ]);
  assert.equal(queue.pending, 0);
});

test("serial task queue continues after a rejected operation", async () => {
  const queue = createSerialTaskQueue();
  await assert.rejects(queue.run(async () => { throw new Error("disk failure"); }), /disk failure/);
  assert.equal(await queue.run(async () => "recovered"), "recovered");
  await queue.idle();
  assert.equal(queue.pending, 0);
});
