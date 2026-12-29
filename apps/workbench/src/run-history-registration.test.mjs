import test from "node:test";
import assert from "node:assert/strict";
import { createSerialTaskQueue } from "./serial-task-queue.mjs";
import { registerRunHistoryEntry } from "./run-history-registration.mjs";

test("run registration is visible to later queued archive cleanup", async () => {
  const queue = createSerialTaskQueue();
  const runs = new Map();
  const run = { id: "run-new", reports: [{ archiveSha256: "a".repeat(64) }] };
  let persisted;
  let cleanupReferences;

  const registration = queue.run(() => registerRunHistoryEntry({
    runs,
    run,
    persist: async snapshot => { persisted = snapshot; },
  }));
  const cleanup = queue.run(async () => {
    cleanupReferences = [...runs.values()].flatMap(item =>
      item.reports.map(report => report.archiveSha256));
  });

  await Promise.all([registration, cleanup]);
  assert.deepEqual(persisted, [run]);
  assert.deepEqual(cleanupReferences, ["a".repeat(64)]);
  assert.equal(runs.get(run.id), run);
});

test("failed run registration rolls back the in-memory entry and surfaces a server error", async () => {
  const runs = new Map();
  const run = { id: "run-failed" };
  await assert.rejects(registerRunHistoryEntry({
    runs,
    run,
    persist: async () => { throw new Error("history disk unavailable"); },
  }), error => error.message === "history disk unavailable" && error.statusCode === 500);
  assert.equal(runs.has(run.id), false);
});

test("registration preserves existing history while adding the new run", async () => {
  const existing = { id: "run-existing" };
  const next = { id: "run-next" };
  const runs = new Map([[existing.id, existing]]);
  let snapshot;
  await registerRunHistoryEntry({
    runs,
    run: next,
    persist: async items => { snapshot = items; },
  });
  assert.deepEqual(snapshot, [existing, next]);
  assert.equal(runs.size, 2);
});
