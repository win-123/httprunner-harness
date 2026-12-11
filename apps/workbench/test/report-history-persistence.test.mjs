import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadRunHistory, saveRunHistory } from "../src/run-store.mjs";

test("report discovery baseline and associated report digests survive a storage restart", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-history-"));
  const historyFile = path.join(root, "run-history.json");
  const digestBefore = "a".repeat(64);
  const digestAfter = "b".repeat(64);
  const run = {
    id: "report-restart-run",
    command: "hrp",
    status: "succeeded",
    startedAt: "2026-12-11T07:00:00.000Z",
    finishedAt: "2026-12-11T07:00:02.000Z",
    reportDiscovery: "completed",
    reportSnapshot: [
      { path: "reports/summary.json", size: 40, modifiedAt: "2026-12-11T07:00:00.000Z", sha256: digestBefore },
    ],
    reports: [
      { path: "reports/summary.json", size: 42, modifiedAt: "2026-12-11T07:00:02.000Z", sha256: digestAfter, archiveSha256: digestAfter, archiveSize: 42, archiveStatus: "archived", runId: "report-restart-run" },
    ],
  };

  try {
    await saveRunHistory(historyFile, [run]);
    const restored = await loadRunHistory(historyFile);
    assert.equal(restored.length, 1);
    assert.equal(restored[0].reportDiscovery, "completed");
    assert.deepEqual(restored[0].reportSnapshot, run.reportSnapshot);
    assert.equal(restored[0].reports.length, 1);
    assert.equal(restored[0].reports[0].path, "reports/summary.json");
    assert.equal(restored[0].reports[0].sha256, digestAfter);
    assert.equal(restored[0].reports[0].runId, "report-restart-run");
    assert.equal(restored[0].reports[0].archiveSha256, digestAfter);
    assert.equal(restored[0].reports[0].archiveSize, 42);
    assert.equal(restored[0].reports[0].archiveStatus, "archived");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("report snapshot history is bounded and redacts sensitive report metadata", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-history-sanitize-"));
  const historyFile = path.join(root, "run-history.json");
  try {
    await saveRunHistory(historyFile, [{
      id: "report-sanitize-run",
      command: "hrp",
      status: "succeeded",
      startedAt: "2026-12-11T07:00:00.000Z",
      reportSnapshot: Array.from({ length: 40 }, (_, index) => ({ path: `reports/run-${index}.json`, token: index === 0 ? "should-not-persist" : undefined })),
    }]);
    const [restored] = await loadRunHistory(historyFile);
    assert.equal(restored.reportSnapshot.length, 40, "report baseline entries must not inherit the generic 25-item array cap");
    assert.equal(restored.reportSnapshot[0].token, "[REDACTED]");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
