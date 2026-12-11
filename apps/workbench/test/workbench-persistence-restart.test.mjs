import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createTestcaseSnapshotStore } from "../src/testcase-snapshot-store.mjs";
import { loadRunHistoryWithDiagnostics, saveRunHistory } from "../src/run-store.mjs";

test("run history keeps its testcase snapshot readable after storage instances are recreated", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-workbench-persistence-restart-"));
  const historyFile = path.join(root, "run-history.json");
  const snapshotRoot = path.join(root, "testcase-snapshots");
  const source = "config:\n  name: persisted-after-restart\nteststeps: []\n";
  const startedAt = "2026-12-11T07:00:00.000Z";

  try {
    const firstSnapshotStore = createTestcaseSnapshotStore({ root: snapshotRoot });
    await firstSnapshotStore.initialize();
    const revision = await firstSnapshotStore.save({ content: source, extension: ".yaml" });

    await saveRunHistory(historyFile, [{
      id: "restart-persistence-run",
      command: "hrp",
      status: "succeeded",
      startedAt,
      finishedAt: "2026-12-11T07:00:01.000Z",
      testcase: {
        path: "tests/persisted.yaml",
        sha256: revision.sha256,
        size: revision.size,
        modifiedAt: startedAt,
        snapshot: { sha256: revision.sha256, extension: revision.extension },
      },
    }]);

    // Recreate both stores to model a fresh application process.
    const secondSnapshotStore = createTestcaseSnapshotStore({ root: snapshotRoot });
    await secondSnapshotStore.initialize();
    const recovered = await loadRunHistoryWithDiagnostics(historyFile);

    assert.equal(recovered.recovery.status, "primary");
    assert.equal(recovered.runs.length, 1);
    assert.equal(recovered.runs[0].id, "restart-persistence-run");
    assert.deepEqual(recovered.runs[0].testcase.snapshot, {
      sha256: revision.sha256,
      extension: ".yaml",
    });

    const restoredSource = await secondSnapshotStore.read(recovered.runs[0].testcase.snapshot);
    assert.equal(restoredSource.content, source);
    assert.equal(restoredSource.sha256, revision.sha256);

    const pruneResult = await secondSnapshotStore.prune({
      referenced: recovered.runs.map(run => run.testcase?.snapshot).filter(Boolean),
      maxBytes: 0,
    });
    assert.equal(pruneResult.removed, 0);
    assert.equal(pruneResult.overQuota, true);
    assert.equal((await secondSnapshotStore.read(revision)).content, source);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
