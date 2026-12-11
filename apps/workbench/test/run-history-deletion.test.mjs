import test from "node:test";
import assert from "node:assert/strict";
import { deleteRunsTransactionally } from "../src/run-history-deletion.mjs";

test("run deletion leaves the live map unchanged when persistence fails", async () => {
  const first = { id: "run-1", reports: [{ archiveSha256: "a".repeat(64) }] };
  const second = { id: "run-2" };
  const runs = new Map([[first.id, first], [second.id, second]]);
  const before = [...runs.entries()];

  await assert.rejects(
    deleteRunsTransactionally({
      runs,
      ids: ["run-1"],
      persist: async candidate => {
        assert.deepEqual(candidate, [second]);
        throw new Error("simulated disk write failure");
      },
    }),
    /simulated disk write failure/,
  );

  assert.deepEqual([...runs.entries()], before);
  assert.equal(runs.get("run-1"), first);
  assert.equal(runs.get("run-2"), second);
});

test("run deletion commits the durable candidate before mutating memory", async () => {
  const runs = new Map([["run-1", { id: "run-1" }], ["run-2", { id: "run-2" }]]);
  let persisted = false;
  const result = await deleteRunsTransactionally({
    runs,
    ids: ["run-1", "missing"],
    persist: async candidate => {
      assert.deepEqual(candidate, [{ id: "run-2" }]);
      assert.equal(runs.has("run-1"), true);
      persisted = true;
    },
  });

  assert.equal(persisted, true);
  assert.deepEqual(result.deleted, ["run-1"]);
  assert.deepEqual(result.notFound, ["missing"]);
  assert.equal(runs.has("run-1"), false);
  assert.equal(runs.has("run-2"), true);
});
