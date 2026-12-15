import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { loadRunHistory, saveRunHistory } from "../src/run-store.mjs";
import { createReportArchiveStore } from "../src/report-archive-store.mjs";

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


test("same report filename retains immutable content-addressed revisions for separate run IDs", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-revision-isolation-"));
  const archive = createReportArchiveStore({ root: path.join(root, "archive") });
  const historyFile = path.join(root, "run-history.json");
  const contents = [
    JSON.stringify({ status: "failed", run: "failed-run" }),
    JSON.stringify({ status: "passed", run: "passed-run" }),
  ];
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");
  try {
    await archive.initialize();
    const [failedArchive, passedArchive] = await Promise.all(
      contents.map(content => archive.save(content, digest(content))),
    );
    assert.equal(failedArchive.status, "archived");
    assert.equal(passedArchive.status, "archived");
    await saveRunHistory(historyFile, [
      {
        id: "failed-run", command: "hrp run failed.yaml", status: "failed",
        startedAt: "2026-12-12T09:00:00.000Z", finishedAt: "2026-12-12T09:00:01.000Z",
        exitCode: 1, reports: [{
          path: "reports/summary.json", sha256: digest(contents[0]),
          archiveSha256: failedArchive.sha256, archiveStatus: failedArchive.status,
        }],
      },
      {
        id: "passed-run", command: "hrp run passed.yaml", status: "succeeded",
        startedAt: "2026-12-12T09:00:02.000Z", finishedAt: "2026-12-12T09:00:03.000Z",
        exitCode: 0, reports: [{
          path: "reports/summary.json", sha256: digest(contents[1]),
          archiveSha256: passedArchive.sha256, archiveStatus: passedArchive.status,
        }],
      },
    ]);
    const restored = await loadRunHistory(historyFile);
    const byId = new Map(restored.map(run => [run.id, run]));
    for (const [id, index, status, exitCode] of [
      ["failed-run", 0, "failed", 1],
      ["passed-run", 1, "succeeded", 0],
    ]) {
      const run = byId.get(id);
      assert.equal(run.status, status);
      assert.equal(run.exitCode, exitCode);
      assert.equal(run.reports[0].path, "reports/summary.json");
      assert.equal(run.reports[0].runId, id);
      assert.equal(run.reports[0].sha256, digest(contents[index]));
      const restoredReport = await archive.read(run.reports[0].archiveSha256);
      assert.equal(restoredReport.content, contents[index]);
      assert.equal(restoredReport.sha256, run.reports[0].sha256);
    }
    assert.notEqual(byId.get("failed-run").reports[0].archiveSha256,
      byId.get("passed-run").reports[0].archiveSha256);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("startup-style archive pruning preserves only report revisions referenced by persisted run history", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-history-prune-restart-"));
  const archiveRoot = path.join(root, "archive");
  const historyFile = path.join(root, "run-history.json");
  const archive = createReportArchiveStore({ root: archiveRoot });
  const retainedContent = JSON.stringify({ success: false, token: "retained-report-secret" });
  const orphanContent = JSON.stringify({ success: true, detail: "unreferenced report" });
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");
  const retainedSha = digest(retainedContent);
  const orphanSha = digest(orphanContent);

  try {
    await archive.initialize();
    await archive.save(retainedContent, retainedSha);
    await archive.save(orphanContent, orphanSha);
    await saveRunHistory(historyFile, [{
      id: "retained-run",
      command: "hrp run testcase.yaml",
      status: "failed",
      startedAt: "2026-12-15T08:00:00.000Z",
      finishedAt: "2026-12-15T08:00:01.000Z",
      reports: [{
        path: "reports/summary.json",
        sha256: retainedSha,
        archiveSha256: retainedSha,
        archiveSize: Buffer.byteLength(retainedContent),
        archiveStatus: "archived",
      }],
    }]);

    const restartedArchive = createReportArchiveStore({ root: archiveRoot });
    await restartedArchive.initialize();
    const restoredHistory = await loadRunHistory(historyFile);
    const referenced = restoredHistory.flatMap(run =>
      run.reports.map(report => report.archiveSha256).filter(Boolean));
    const cleanup = await restartedArchive.prune(referenced);

    assert.equal(cleanup.status, "completed");
    assert.deepEqual(cleanup.removed.map(item => item.sha256), [orphanSha]);
    assert.equal((await restartedArchive.read(retainedSha)).content, retainedContent);
    await assert.rejects(restartedArchive.read(orphanSha), { code: "ENOENT" });
    assert.equal((await restartedArchive.getUsage()).usedBytes, Buffer.byteLength(retainedContent));
    assert.equal(restoredHistory[0].reports[0].runId, "retained-run");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
