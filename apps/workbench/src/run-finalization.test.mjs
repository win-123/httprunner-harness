import test from "node:test";
import assert from "node:assert/strict";
import { persistRunCompletion } from "./run-finalization.mjs";

test("failed run-history persistence rolls back the completion marker for retry", async () => {
  const run = {
    id: "run-1",
    startedAt: "2026-12-29T00:00:00.000Z",
    finishedAt: null,
    durationMs: null,
    exitCode: null,
    signal: null,
  };
  let attempts = 0;
  const now = () => new Date("2026-12-29T00:00:05.000Z");

  await assert.rejects(
    persistRunCompletion(run, {
      code: 1,
      signal: "first attempt",
      now,
      persist: async () => {
        attempts += 1;
        throw new Error("history disk unavailable");
      },
    }),
    /history disk unavailable/,
  );

  assert.equal(run.finishedAt, null);
  assert.equal(run.durationMs, null);
  assert.equal(run.exitCode, null);
  assert.equal(run.signal, null);

  await persistRunCompletion(run, {
    code: 0,
    signal: null,
    now,
    persist: async () => { attempts += 1; },
  });

  assert.equal(attempts, 2);
  assert.equal(run.finishedAt, "2026-12-29T00:00:05.000Z");
  assert.equal(run.durationMs, 5000);
  assert.equal(run.exitCode, 0);
  assert.equal(run.signal, null);
});

test("failed persistence restores a pre-existing completion snapshot", async () => {
  const run = {
    startedAt: "2026-12-29T00:00:00.000Z",
    finishedAt: "2026-12-29T00:00:01.000Z",
    durationMs: 1000,
    exitCode: 7,
    signal: "previous",
  };

  await assert.rejects(persistRunCompletion(run, {
    code: 0,
    signal: null,
    now: () => new Date("2026-12-29T00:00:09.000Z"),
    persist: async () => { throw new Error("write failed"); },
  }));

  assert.equal(run.finishedAt, "2026-12-29T00:00:01.000Z");
  assert.equal(run.durationMs, 1000);
  assert.equal(run.exitCode, 7);
  assert.equal(run.signal, "previous");
});
