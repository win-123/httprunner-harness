import test from "node:test";
import assert from "node:assert/strict";
import { deleteRunsTransactionally } from "./run-history-deletion.mjs";

test("run deletion persists the candidate history before mutating the live map", async () => {
  const first = { id: "run-1", reports: [{ archiveSha256: "a".repeat(64) }] };
  const second = { id: "run-2", reports: [] };
  const runs = new Map([[first.id, first], [second.id, second]]);
  let persisted;
  const result = await deleteRunsTransactionally({
    runs,
    ids: ["run-1"],
    persist: async candidate => { persisted = candidate; },
  });

  assert.deepEqual(persisted, [second]);
  assert.equal(runs.has("run-1"), false);
  assert.equal(runs.get("run-2"), second);
  assert.deepEqual(result.deleted, ["run-1"]);
  assert.deepEqual(result.notFound, []);
  assert.deepEqual(result.remaining, [second]);
});

test("failed history persistence leaves every run and report reference intact", async () => {
  const first = { id: "run-1", reports: [{ archiveSha256: "a".repeat(64) }] };
  const second = { id: "run-2", reports: [{ archiveSha256: "b".repeat(64) }] };
  const runs = new Map([[first.id, first], [second.id, second]]);
  await assert.rejects(deleteRunsTransactionally({
    runs,
    ids: ["run-1"],
    persist: async candidate => {
      assert.deepEqual(candidate, [second]);
      throw new Error("history disk is unavailable");
    },
  }), /history disk is unavailable/);

  assert.equal(runs.size, 2);
  assert.equal(runs.get("run-1"), first);
  assert.equal(runs.get("run-1").reports[0].archiveSha256, "a".repeat(64));
  assert.equal(runs.get("run-2"), second);
});

test("missing IDs are reported and duplicate IDs are deleted only once", async () => {
  const run = { id: "run-1", reports: [] };
  const runs = new Map([[run.id, run]]);
  let persistCount = 0;
  const result = await deleteRunsTransactionally({
    runs,
    ids: ["run-1", "missing", "run-1"],
    persist: async candidate => { persistCount += 1; assert.deepEqual(candidate, []); },
  });

  assert.equal(persistCount, 1);
  assert.deepEqual(result.deleted, ["run-1"]);
  assert.deepEqual(result.notFound, ["missing"]);
  assert.equal(runs.size, 0);
});

test("deleting only missing IDs preserves history without unnecessary mutation", async () => {
  const run = { id: "run-1", reports: [] };
  const runs = new Map([[run.id, run]]);
  let persisted;
  const result = await deleteRunsTransactionally({
    runs,
    ids: ["missing"],
    persist: async candidate => { persisted = candidate; },
  });

  assert.deepEqual(persisted, [run]);
  assert.equal(runs.get("run-1"), run);
  assert.deepEqual(result.deleted, []);
  assert.deepEqual(result.notFound, ["missing"]);
});
