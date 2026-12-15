import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createTestcaseSnapshotStore } from "../src/testcase-snapshot-store.mjs";
import { loadRunHistoryWithDiagnostics, saveRunHistory } from "../src/run-store.mjs";
import crypto from "node:crypto";
import { createReportArchiveStore } from "../src/report-archive-store.mjs";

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


test("workbench process restart restores persisted run history and testcase source over HTTP", async t => {
  const { spawn } = await import("node:child_process");
  const net = await import("node:net");
  const { mkdir, writeFile } = await import("node:fs/promises");
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-workbench-process-restart-"));
  const workspace = path.join(root, "workspace");
  const dataRoot = path.join(root, "user-data");
  const source = "config:\n  name: 00000000-0000-4000-8000-000000000113\nteststeps: []\n";
  const testcasePath = path.join(workspace, "tests", "restart.yaml");
  const historyFile = path.join(dataRoot, "run-history.json");
  const snapshotRoot = path.join(dataRoot, "testcase-snapshots");
  const reportArchiveRoot = path.join(dataRoot, "report-archives");
  const historicalReport = JSON.stringify({ success: true, revision: "before-workspace-overwrite" });
  const historicalReportSha = crypto.createHash("sha256").update(historicalReport).digest("hex");
  let child = null;

  async function reservePort() {
    const listener = net.createServer();
    await new Promise((resolve, reject) => listener.listen(0, "127.0.0.1", resolve).once("error", reject));
    const port = listener.address().port;
    await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
    return port;
  }

  async function startWorkbench(port) {
    const processHandle = spawn(process.execPath, ["apps/workbench/src/server.mjs"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        HTTPRUNNER_HARNESS_PORT: String(port),
        HTTPRUNNER_HARNESS_WORKSPACE: workspace,
        HTTPRUNNER_HARNESS_DATA_DIR: dataRoot,
        HTTPRUNNER_RUNTIME_MANIFEST_URL: "",
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    processHandle.stderr.setEncoding("utf8");
    processHandle.stderr.on("data", chunk => { stderr += chunk; });
    const origin = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (processHandle.exitCode !== null || processHandle.signalCode !== null) throw new Error(`Workbench exited during startup: ${stderr}`);
      try {
        const response = await fetch(origin);
        if (response.ok) return { processHandle, origin };
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    processHandle.kill("SIGTERM");
    throw new Error(`Workbench did not become ready: ${stderr}`);
  }

  async function stopWorkbench(processHandle) {
    if (processHandle.exitCode !== null || processHandle.signalCode !== null) return;
    processHandle.kill("SIGTERM");
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        processHandle.off("exit", onExit);
        reject(new Error("Workbench process did not exit after SIGTERM."));
      }, 5000);
      const onExit = () => {
        clearTimeout(timer);
        resolve();
      };
      processHandle.once("exit", onExit);
    });
  }

  try {
    await mkdir(path.dirname(testcasePath), { recursive: true });
    await mkdir(dataRoot, { recursive: true });
    await writeFile(testcasePath, source, "utf8");
    const snapshots = createTestcaseSnapshotStore({ root: snapshotRoot });
    await snapshots.initialize();
    const revision = await snapshots.save({ content: source, extension: ".yaml" });
    const reportArchive = createReportArchiveStore({ root: reportArchiveRoot });
    await reportArchive.initialize();
    await reportArchive.save(historicalReport, historicalReportSha);
    const orphanReport = "orphaned report from an interrupted cleanup";
    const orphanReportSha = crypto.createHash("sha256").update(orphanReport).digest("hex");
    await reportArchive.save(orphanReport, orphanReportSha);
    await saveRunHistory(historyFile, [{
      id: "00000000-0000-4000-8000-000000000113",
      command: "hrp",
      status: "succeeded",
      startedAt: "2026-12-11T07:00:00.000Z",
      finishedAt: "2026-12-11T07:00:01.000Z",
      testcase: {
        path: "tests/restart.yaml",
        sha256: revision.sha256,
        size: revision.size,
        modifiedAt: "2026-12-11T07:00:00.000Z",
        snapshot: { sha256: revision.sha256, extension: revision.extension },
      },
      reports: [{
        path: "reports/summary.json",
        sha256: historicalReportSha,
        archiveSha256: historicalReportSha,
        archiveSize: Buffer.byteLength(historicalReport),
        archiveStatus: "archived",
        runId: "00000000-0000-4000-8000-000000000113",
      }],
      reportDiscovery: "completed",
    }, {
      id: "00000000-0000-4000-8000-000000000117",
      command: "hrp",
      status: "succeeded",
      startedAt: "2026-12-11T07:01:00.000Z",
      finishedAt: "2026-12-11T07:01:01.000Z",
      reports: [{
        path: "reports/summary.json",
        sha256: historicalReportSha,
        archiveSha256: historicalReportSha,
        archiveSize: Buffer.byteLength(historicalReport),
        archiveStatus: "archived",
        runId: "00000000-0000-4000-8000-000000000117",
      }],
      reportDiscovery: "completed",
    }]);

    const port = await reservePort();
    child = await startWorkbench(port);
    const firstArchiveUsageResponse = await fetch(`${child.origin}/api/reports/archive/status`);
    assert.equal(firstArchiveUsageResponse.status, 200);
    const firstArchiveUsage = await firstArchiveUsageResponse.json();
    assert.equal(firstArchiveUsage.usedBytes, Buffer.byteLength(historicalReport));
    assert.equal(firstArchiveUsage.cleanup.status, "completed");
    assert.equal(firstArchiveUsage.usedBytes, Buffer.byteLength(historicalReport), "startup reconciliation removes orphan archives");
    assert.equal(firstArchiveUsage.maxBytes, 100 * 1024 * 1024);
    assert.equal(firstArchiveUsage.remainingBytes, firstArchiveUsage.maxBytes - firstArchiveUsage.usedBytes);
    const archiveDiagnosticsResponse = await fetch(`${child.origin}/api/reports/archive/diagnostics`);
    assert.equal(archiveDiagnosticsResponse.status, 200);
    const archiveDiagnostics = await archiveDiagnosticsResponse.json();
    assert.deepEqual(archiveDiagnostics.missing, []);
    assert.deepEqual(archiveDiagnostics.corrupt, []);
    assert.deepEqual(archiveDiagnostics.orphaned, []);
    assert.deepEqual(archiveDiagnostics.invalidFiles, []);
    const corruptOrphanContent = "corrupt orphan fixture";
    const corruptOrphanSha = crypto.createHash("sha256").update(corruptOrphanContent).digest("hex");
    const corruptOrphanPath = path.join(reportArchiveRoot, corruptOrphanSha.slice(0, 2), corruptOrphanSha + ".report");
    await mkdir(path.dirname(corruptOrphanPath), { recursive: true });
    await writeFile(corruptOrphanPath, "tampered bytes", "utf8");
    const quarantineResponse = await fetch(child.origin + "/api/reports/archive/quarantine", { method: "POST" });
    assert.equal(quarantineResponse.status, 200);
    const quarantineResult = await quarantineResponse.json();
    assert.equal(quarantineResult.quarantined.length, 1);
    assert.equal(quarantineResult.quarantined[0].sha256, corruptOrphanSha);
    assert.equal(quarantineResult.quarantined[0].reason, "digest_mismatch");
    assert.equal(quarantineResult.quarantined[0].moved, true);

    const firstHistory = await (await fetch(`${child.origin}/api/runs`)).json();
    assert.ok(firstHistory.runs.some(run => run.id === "00000000-0000-4000-8000-000000000113"));
    const firstSourceResponse = await fetch(`${child.origin}/api/runs/00000000-0000-4000-8000-000000000113/testcase-source`);
    assert.equal(firstSourceResponse.status, 200);
    assert.equal((await firstSourceResponse.json()).snapshot, source);
    const firstReportUrl = child.origin + "/api/runs/00000000-0000-4000-8000-000000000113/reports/" + historicalReportSha + "/content";
    const firstReportResponse = await fetch(firstReportUrl);
    assert.equal(firstReportResponse.status, 200);
    assert.equal((await firstReportResponse.json()).content, historicalReport);
    const firstPreviewResponse = await fetch(child.origin + "/api/runs/00000000-0000-4000-8000-000000000113/reports/" + historicalReportSha + "/preview");
    const firstPreviewBody = await firstPreviewResponse.text();
    assert.equal(firstPreviewResponse.status, 200, firstPreviewBody);
    assert.match(firstPreviewResponse.headers.get("content-disposition") || "", /^inline;/);
    assert.equal(firstPreviewResponse.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(firstPreviewBody, historicalReport);
    const firstDownloadResponse = await fetch(child.origin + "/api/runs/00000000-0000-4000-8000-000000000113/reports/" + historicalReportSha + "/download");
    assert.equal(firstDownloadResponse.status, 200);
    assert.equal(firstDownloadResponse.headers.get("content-disposition"), 'attachment; filename="summary.json"');
    assert.equal(firstDownloadResponse.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(await firstDownloadResponse.text(), historicalReport);
    const unrelatedDownloadResponse = await fetch(child.origin + "/api/runs/00000000-0000-4000-8000-000000000113/reports/" + "f".repeat(64) + "/download");
    assert.equal(unrelatedDownloadResponse.status, 404);
    const unrelatedReportResponse = await fetch(child.origin + "/api/runs/00000000-0000-4000-8000-000000000113/reports/" + "f".repeat(64) + "/content");
    assert.equal(unrelatedReportResponse.status, 404);

    // A report associated with a run must still fail closed if its archived
    // bytes are modified after startup; restore the fixture for restart checks.
    const archivedReportPath = path.join(reportArchiveRoot, historicalReportSha.slice(0, 2), historicalReportSha + ".report");
    await writeFile(archivedReportPath, "tampered historical report", "utf8");
    const tamperedReportResponse = await fetch(firstReportUrl);
    assert.equal(tamperedReportResponse.status, 409);
    assert.match((await tamperedReportResponse.json()).error, /integrity verification/i);
    await writeFile(archivedReportPath, historicalReport, "utf8");
    const restoredReportResponse = await fetch(firstReportUrl);
    assert.equal(restoredReportResponse.status, 200);
    assert.equal((await restoredReportResponse.json()).content, historicalReport);

    // Missing referenced archives are reported as missing (not silently
    // treated as orphaned) and the run-scoped content endpoint fails closed.
    await rm(archivedReportPath, { force: true });
    const missingArchiveDiagnosticsResponse = await fetch(child.origin + "/api/reports/archive/diagnostics");
    assert.equal(missingArchiveDiagnosticsResponse.status, 200);
    const missingArchiveDiagnostics = await missingArchiveDiagnosticsResponse.json();
    assert.ok(missingArchiveDiagnostics.missing.includes(historicalReportSha));
    assert.ok(!missingArchiveDiagnostics.orphaned.some(item => item.sha256 === historicalReportSha));
    const missingArchivedReportResponse = await fetch(firstReportUrl);
    assert.equal(missingArchivedReportResponse.status, 404);
    await writeFile(archivedReportPath, historicalReport, "utf8");
    const recoveredAfterMissingResponse = await fetch(firstReportUrl);
    assert.equal(recoveredAfterMissingResponse.status, 200);
    assert.equal((await recoveredAfterMissingResponse.json()).content, historicalReport);

    // Exercise the real HTTP execution route. The runtime may be unavailable in
    // CI, but testcase snapshotting must complete before engine startup is attempted.
    const createRunResponse = await fetch(`${child.origin}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ testcase: "tests/restart.yaml" }),
    });
    assert.equal(createRunResponse.status, 202);
    const createdRun = await createRunResponse.json();
    assert.match(createdRun.id, /^[0-9a-f-]{36}$/i);

    // A valid HTTP request with a missing testcase fails inside the scheduled task,
    // exercising the scheduler's task-error callback and durable completion path.
    const failureResponse = await fetch(`${child.origin}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ testcase: "tests/does-not-exist-scheduler-failure.yaml" }),
    });
    assert.equal(failureResponse.status, 202);
    const failureRun = await failureResponse.json();
    const failureDeadline = Date.now() + 10000;
    let failedRun = null;
    while (Date.now() < failureDeadline) {
      const response = await fetch(`${child.origin}/api/runs/${failureRun.id}`);
      assert.equal(response.status, 200);
      const detail = await response.json();
      if (detail.finishedAt) {
        failedRun = detail;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(failedRun, "missing testcase should fail and finish through the scheduler");
    assert.equal(failedRun.status, "failed");
    assert.match(failedRun.error, /does-not-exist-scheduler-failure/);
    assert.ok(failedRun.finishedAt);
    assert.equal(failedRun.exitCode, 1);

    let failurePersisted = false;
    const failurePersistenceDeadline = Date.now() + 5000;
    while (Date.now() < failurePersistenceDeadline) {
      try {
        const history = JSON.parse(await readFile(historyFile, "utf8"));
        const persisted = history.runs?.find(run => run.id === failureRun.id);
        failurePersisted = persisted?.status === "failed"
          && persisted?.error === failedRun.error
          && persisted?.finishedAt === failedRun.finishedAt
          && persisted?.exitCode === 1;
        if (failurePersisted) break;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(failurePersisted, true, "scheduler failure details should be durable before restart");

    // Compare both public views repeatedly; a run may legitimately finish
    // between independent HTTP requests, so accept only a stable matching pair.
    let queueViewsConsistent = false;
    const queueConsistencyDeadline = Date.now() + 5000;
    while (Date.now() < queueConsistencyDeadline) {
      const [queueResponse, runsResponse] = await Promise.all([
        fetch(`${child.origin}/api/runs/queue`),
        fetch(`${child.origin}/api/runs`),
      ]);
      assert.equal(queueResponse.status, 200);
      assert.equal(runsResponse.status, 200);
      const queueState = await queueResponse.json();
      const runsState = await runsResponse.json();
      const scheduledIds = [
        ...(queueState.active ? [queueState.active.id] : []),
        ...queueState.queued.map(run => run.id),
      ];
      queueViewsConsistent = queueState.size === runsState.queue.size
        && (queueState.active?.id ?? null) === runsState.queue.activeRunId
        && queueState.queued.length === runsState.queue.queuedRunIds.length
        && queueState.queued.map(run => run.id).every((id, index) => id === runsState.queue.queuedRunIds[index])
        && queueState.accepting === !runsState.queue.closed
        && new Set(scheduledIds).size === scheduledIds.length
        && scheduledIds.every(id => runsState.runs.some(run => run.id === id));
      if (queueViewsConsistent) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }

    assert.equal(queueViewsConsistent, true, "queue and run-history APIs should converge on the same scheduler state");

    // Submit a burst of work and exercise the real queued-run cancellation
    // endpoint whenever the server exposes waiting work.
    const burstResponses = await Promise.all(Array.from({ length: 3 }, () => fetch(`${child.origin}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ testcase: "tests/restart.yaml" }),
    })));
    for (const response of burstResponses) assert.equal(response.status, 202);
    const burstRuns = await Promise.all(burstResponses.map(response => response.json()));
    const burstIds = burstRuns.map(run => run.id);
    const burstQueueResponse = await fetch(`${child.origin}/api/runs/queue`);
    assert.equal(burstQueueResponse.status, 200);
    const burstQueue = await burstQueueResponse.json();
    assert.equal(burstQueue.size, burstQueue.queued.length + (burstQueue.active ? 1 : 0));
    assert.ok(burstQueue.queued.every(run => typeof run.id === "string" && run.status === "queued"));
    assert.ok(burstIds.every(id => typeof id === "string"));
    if (burstQueue.queued.length) {
      const queuedToCancel = burstQueue.queued[0];
      const cancelResponse = await fetch(`${child.origin}/api/runs/${queuedToCancel.id}/cancel`, { method: "POST" });
      assert.equal(cancelResponse.status, 202);
      const cancellation = await cancelResponse.json();
      assert.ok(
        ["cancelled", "cancelling"].includes(cancellation.status),
        `unexpected cancellation response status: ${cancellation.status}`,
      );
      const cancellationDeadline = Date.now() + 5000;
      let cancelledDetail = null;
      while (Date.now() < cancellationDeadline) {
        const detailResponse = await fetch(`${child.origin}/api/runs/${queuedToCancel.id}`);
        assert.equal(detailResponse.status, 200);
        const detail = await detailResponse.json();
        if (detail.status === "cancelled") {
          cancelledDetail = detail;
          break;
        }
        assert.equal(detail.status, "cancelling");
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.ok(cancelledDetail, "queued cancellation should settle to cancelled");
      assert.ok(cancelledDetail.finishedAt);
      const afterCancelQueue = await (await fetch(`${child.origin}/api/runs/queue`)).json();
      assert.equal(afterCancelQueue.queued.some(run => run.id === queuedToCancel.id), false);
      assert.notEqual(afterCancelQueue.active?.id, queuedToCancel.id);
    }

    const burstDeadline = Date.now() + 20000;
    const burstTerminal = new Set();
    while (Date.now() < burstDeadline && burstTerminal.size < burstIds.length) {
      for (const id of burstIds) {
        if (burstTerminal.has(id)) continue;
        const response = await fetch(`${child.origin}/api/runs/${id}`);
        if (response.status === 200) {
          const detail = await response.json();
          if (detail.finishedAt) burstTerminal.add(id);
        }
      }
      if (burstTerminal.size < burstIds.length) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(burstTerminal.size, burstIds.length, "all burst runs should settle before process restart");

    let executedRun = null;
    const executionDeadline = Date.now() + 20000;
    while (Date.now() < executionDeadline) {
      const detailResponse = await fetch(`${child.origin}/api/runs/${createdRun.id}`);
      if (detailResponse.ok) {
        const detail = await detailResponse.json();
        if (detail.finishedAt) {
          executedRun = detail;
          break;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(executedRun, "HTTP-created run should reach a terminal state");

    // A terminal in-memory state is published just before the history write settles.
    // Wait for the durable file to contain this run before simulating process loss.
    let persistedRun = false;
    const persistenceDeadline = Date.now() + 10000;
    while (Date.now() < persistenceDeadline) {
      try {
        const history = JSON.parse(await readFile(historyFile, "utf8"));
        persistedRun = history.runs?.some(run => run.id === createdRun.id) === true;
        if (persistedRun) break;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(persistedRun, true, "completed HTTP-created run should be durably written before restart");

    const executedSourceResponse = await fetch(`${child.origin}/api/runs/${createdRun.id}/testcase-source`);
    assert.equal(executedSourceResponse.status, 200);
    const executedSource = await executedSourceResponse.json();
    assert.equal(executedSource.snapshot, source);
    assert.equal(executedSource.executedSha256, executedRun.testcase.sha256);

    // Editing the workspace after execution must not mutate the historical snapshot.
    const editedSource = source.replace("00000000-0000-4000-8000-000000000113", "00000000-0000-4000-8000-000000000115");
    assert.notEqual(editedSource, source);
    await writeFile(testcasePath, editedSource, "utf8");

    await stopWorkbench(child.processHandle);
    child = await startWorkbench(port);
    const recoveredArchiveUsageResponse = await fetch(`${child.origin}/api/reports/archive/status`);
    assert.equal(recoveredArchiveUsageResponse.status, 200);
    const recoveredArchiveUsage = await recoveredArchiveUsageResponse.json();
    assert.equal(recoveredArchiveUsage.usedBytes, firstArchiveUsage.usedBytes);
    assert.equal(recoveredArchiveUsage.maxBytes, firstArchiveUsage.maxBytes);
    assert.equal(recoveredArchiveUsage.remainingBytes, firstArchiveUsage.remainingBytes);
    assert.equal(recoveredArchiveUsage.cleanup.status, "completed");

    const recoveredFailureResponse = await fetch(`${child.origin}/api/runs/${failureRun.id}`);
    assert.equal(recoveredFailureResponse.status, 200);
    const recoveredFailure = await recoveredFailureResponse.json();
    assert.equal(recoveredFailure.status, "failed");
    assert.equal(recoveredFailure.error, failedRun.error);
    assert.equal(recoveredFailure.finishedAt, failedRun.finishedAt);
    assert.equal(recoveredFailure.exitCode, 1);
    assert.equal(recoveredFailure.recoveredFromInterruption, undefined);
    const recovered = await (await fetch(`${child.origin}/api/runs`)).json();
    assert.ok(recovered.runs.some(run => run.id === "00000000-0000-4000-8000-000000000113"));
    const restoredResponse = await fetch(`${child.origin}/api/runs/00000000-0000-4000-8000-000000000113/testcase-source`);
    assert.equal(restoredResponse.status, 200);
    const restored = await restoredResponse.json();
    assert.equal(restored.snapshot, source);
    assert.equal(restored.executedSha256, revision.sha256);
    // The archive remains independent of workspace report files after restart.
    const recoveredAfterMissingResponse = await fetch(child.origin + "/api/runs/00000000-0000-4000-8000-000000000113/reports/" + historicalReportSha + "/content");
    assert.equal(recoveredAfterMissingResponse.status, 200);
    assert.deepEqual(await recoveredAfterMissingResponse.json(), {
      content: historicalReport,
      size: Buffer.byteLength(historicalReport),
      sha256: historicalReportSha,
    });

    const recoveredExecutedResponse = await fetch(`${child.origin}/api/runs/${createdRun.id}/testcase-source`);
    assert.equal(recoveredExecutedResponse.status, 200);
    const recoveredExecuted = await recoveredExecutedResponse.json();
    assert.equal(recoveredExecuted.snapshot, source);
    assert.equal(recoveredExecuted.executedSha256, executedSource.executedSha256);
    assert.equal(recoveredExecuted.current, editedSource);
    assert.equal(recoveredExecuted.unchanged, false);

    const [deleteHistoricalRunResponse, concurrentArchiveDiagnosticsResponse] = await Promise.all([
      fetch(child.origin + "/api/runs/00000000-0000-4000-8000-000000000113", { method: "DELETE" }),
      fetch(child.origin + "/api/reports/archive/diagnostics"),
    ]);
    assert.equal(deleteHistoricalRunResponse.status, 200);
    assert.equal(concurrentArchiveDiagnosticsResponse.status, 200);
    const concurrentArchiveDiagnostics = await concurrentArchiveDiagnosticsResponse.json();
    assert.equal(concurrentArchiveDiagnostics.referencedBytes, Buffer.byteLength(historicalReport),
      "diagnostics must observe a consistent reference snapshot before or after serialized deletion");
    const deletion = await deleteHistoricalRunResponse.json();
    assert.equal(deletion.deleted, "00000000-0000-4000-8000-000000000113");
    assert.equal(deletion.archiveCleanup.removedBytes, 0, "shared archive must remain while another run references it");
    const afterDeleteUsage = await (await fetch(child.origin + "/api/reports/archive/status")).json();
    assert.equal(afterDeleteUsage.usedBytes, Buffer.byteLength(historicalReport));
    const sharedReportResponse = await fetch(child.origin + "/api/runs/00000000-0000-4000-8000-000000000117/reports/" + historicalReportSha + "/content");
    assert.equal(sharedReportResponse.status, 200);
    assert.equal((await sharedReportResponse.json()).content, historicalReport);
    const deletedPreview = await fetch(child.origin + "/api/runs/00000000-0000-4000-8000-000000000113/reports/" + historicalReportSha + "/preview");
    assert.equal(deletedPreview.status, 404);

    const deleteFinalReferenceResponse = await fetch(child.origin + "/api/runs/00000000-0000-4000-8000-000000000117", { method: "DELETE" });
    assert.equal(deleteFinalReferenceResponse.status, 200);
    const finalDeletion = await deleteFinalReferenceResponse.json();
    assert.equal(finalDeletion.archiveCleanup.removedBytes, Buffer.byteLength(historicalReport));
    const afterFinalDeleteUsage = await (await fetch(child.origin + "/api/reports/archive/status")).json();
    assert.equal(afterFinalDeleteUsage.usedBytes, 0);

    const batchDeleteResponse = await fetch(`${child.origin}/api/runs`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [createdRun.id, "00000000-0000-4000-8000-000000000999"] }),
    });
    assert.equal(batchDeleteResponse.status, 200);
    const batchDeletion = await batchDeleteResponse.json();
    assert.deepEqual(batchDeletion.deleted, [createdRun.id]);
    assert.deepEqual(batchDeletion.notFound, ["00000000-0000-4000-8000-000000000999"]);
    assert.equal((await fetch(`${child.origin}/api/runs/${createdRun.id}`)).status, 404);

    const invalidBatchDelete = await fetch(`${child.origin}/api/runs`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [createdRun.id, createdRun.id] }),
    });
    assert.equal(invalidBatchDelete.status, 400);
  } finally {
    if (child?.processHandle) await stopWorkbench(child.processHandle).catch(() => child.processHandle.kill("SIGKILL"));
    await rm(root, { recursive: true, force: true });
  }
});
