import test from "node:test";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MAX_RUN_HISTORY_BYTES, loadRunHistory, loadRunHistoryWithDiagnostics, sanitizeRunLogEvent, sanitizeRunOutput, serializeRunHistory, saveRunHistory } from "../src/run-store.mjs";

test("startup recovery marks unfinished UIXT operations as verification required", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-recovery-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await saveRunHistory(filePath, [{
      id: "operation-1",
      operationId: "operation-1",
      kind: "uixt",
      command: "uixt:tap",
      toolName: "tap",
      status: "running",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: null,
      uixt: {
        operationId: "operation-1",
        audit: {
          operationId: "operation-1",
          action: "tap",
          outcome: "running",
          requestedAt: "2026-12-09T10:00:00.000Z",
          after: null,
        },
      },
    }]);

    const [run] = await loadRunHistory(filePath);
    assert.equal(run.status, "interrupted");
    assert.equal(run.recoveredFromInterruption, true);
    assert.ok(run.finishedAt);
    assert.equal(run.exitCode, null);
    assert.equal(run.uixt.audit.outcome, "verification_required");
    assert.equal(run.uixt.audit.finishedAt, run.finishedAt);
    assert.equal(run.uixt.outcomeAssessment.requiresVerification, true);
    assert.equal(run.uixt.verification.status, "verification_required");
    assert.match(run.uixt.recoveryHint, /禁止自动重放/);
    assert.equal(run.clients.size, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("a device action that returned before its terminal snapshot is saved requires verification across repeated restarts", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-crash-after-device-action-"));
  const filePath = path.join(directory, "run-history.json");
  const intentAt = "2026-12-29T10:00:00.000Z";
  try {
    // This is the durable intent snapshot written before invoking the MCP tool.
    await saveRunHistory(filePath, [{
      id: "operation-crash-window",
      operationId: "operation-crash-window",
      kind: "uixt",
      command: "uixt:tap",
      toolName: "tap",
      status: "running",
      startedAt: intentAt,
      finishedAt: null,
      uixt: {
        operationId: "operation-crash-window",
        audit: {
          operationId: "operation-crash-window",
          action: "tap",
          outcome: "running",
          requestedAt: intentAt,
          before: { mcpState: "ready", mcpProcessGeneration: 7 },
          after: null,
        },
      },
    }]);

    // Simulate the external device action returning, followed by process death
    // before the successful result/terminal audit snapshot can be committed.
    let deviceActions = 1;
    const inMemoryOnlyResult = { content: [{ type: "text", text: "tap completed" }] };
    assert.equal(deviceActions, 1);
    assert.equal(inMemoryOnlyResult.content[0].text, "tap completed");

    const firstRestart = await loadRunHistory(filePath);
    const recovered = firstRestart.find(run => run.id === "operation-crash-window");
    assert.equal(recovered.status, "interrupted");
    assert.equal(recovered.recoveryReason, "execution_interrupted");
    assert.equal(recovered.uixt.failureCategory, "unknown");
    assert.equal(recovered.uixt.audit.outcome, "verification_required");
    assert.equal(recovered.uixt.outcomeAssessment.requiresVerification, true);
    assert.equal(recovered.uixt.verification.status, "verification_required");
    assert.match(recovered.uixt.error, /禁止自动重放/);
    assert.equal(recovered.uixt.result, undefined, "an uncommitted in-memory MCP result must not be fabricated as durable");

    // Startup recovery persists the conservative decision. A second restart
    // must retain it rather than turning it into pending/replayable work.
    const secondRestart = await loadRunHistory(filePath);
    const recoveredAgain = secondRestart.find(run => run.id === "operation-crash-window");
    assert.equal(recoveredAgain.status, "interrupted");
    assert.equal(recoveredAgain.uixt.audit.outcome, "verification_required");
    assert.equal(recoveredAgain.uixt.verification.status, "verification_required");
    assert.equal(recoveredAgain.uixt.outcomeAssessment.requiresVerification, true);
    assert.equal(deviceActions, 1, "recovery must never invoke the device action");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("startup recovery leaves completed UIXT operation outcomes unchanged", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-recovery-complete-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await saveRunHistory(filePath, [{
      id: "operation-2",
      kind: "uixt",
      command: "uixt:tap",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
      uixt: { audit: { outcome: "succeeded" } },
    }]);
    const [run] = await loadRunHistory(filePath);
    assert.equal(run.status, "succeeded");
    assert.equal(run.uixt.audit.outcome, "succeeded");
    assert.equal(run.finishedAt, "2026-12-09T10:00:01.000Z");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("corrupt primary history recovers from the last valid backup", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-backup-recovery-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await saveRunHistory(filePath, [{
      id: "backup-operation",
      kind: "uixt",
      command: "uixt:tap",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
      uixt: { audit: { outcome: "succeeded" } },
    }]);
    await copyFile(filePath, filePath + ".bak");
    await writeFile(filePath, "{ invalid json", "utf8");

    const [run] = await loadRunHistory(filePath);
    assert.equal(run.id, "backup-operation");
    assert.equal(run.status, "succeeded");
    assert.equal(run.uixt.audit.outcome, "succeeded");
    const files = await readdir(directory);
    assert.ok(files.some(name => name.startsWith("run-history.json.corrupt-")));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("missing run history starts empty without treating absence as corruption", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-missing-"));
  try {
    assert.deepEqual(await loadRunHistory(path.join(directory, "not-created.json")), []);
    assert.deepEqual(await readdir(directory), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("run and UIXT audit outcome conflicts require verification without inventing an outcome", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-audit-reconcile-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await saveRunHistory(filePath, [{
      id: "mismatch-operation",
      operationId: "mismatch-operation",
      kind: "uixt",
      command: "uixt:tap",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
      uixt: { audit: { operationId: "mismatch-operation", outcome: "failed" } },
    }]);

    const [run] = await loadRunHistory(filePath);
    assert.equal(run.status, "succeeded");
    assert.equal(run.uixt.audit.outcome, "verification_required");
    assert.equal(run.uixt.audit.reconciliation.originalAuditOutcome, "failed");
    assert.equal(run.uixt.audit.reconciliation.reason, "run-audit-outcome-mismatch");
    assert.equal(run.uixt.outcomeAssessment.requiresVerification, true);
    assert.equal(run.uixt.verification.status, "verification_required");
    assert.equal(run.uixt.automaticReplay, undefined);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("failed run with a succeeded UIXT audit is also marked for verification", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-audit-reconcile-failed-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await saveRunHistory(filePath, [{
      id: "failed-mismatch-operation",
      kind: "uixt",
      status: "failed",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
      uixt: { audit: { outcome: "succeeded" } },
    }]);
    const [run] = await loadRunHistory(filePath);
    assert.equal(run.status, "failed");
    assert.equal(run.uixt.audit.outcome, "verification_required");
    assert.equal(run.uixt.audit.reconciliation.originalAuditOutcome, "succeeded");
    assert.equal(run.uixt.outcomeAssessment.requiresVerification, true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("corrupt history quarantine never overwrites an existing same-timestamp archive", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-quarantine-collision-"));
  const filePath = path.join(directory, "run-history.json");
  const backupPath = filePath + ".bak";
  const originalPrimary = "{ broken primary";
  const originalBackup = "{ broken backup";
  const timestamp = Date.now();
  const originalDateNow = Date.now;
  const existingArchive = filePath + ".corrupt-" + timestamp;
  const sentinel = "preserve previously quarantined evidence";
  try {
    await writeFile(filePath, originalPrimary, "utf8");
    await writeFile(backupPath, originalBackup, "utf8");
    await writeFile(existingArchive, sentinel, "utf8");

    let result;
    Date.now = () => timestamp;
    try {
      result = await loadRunHistoryWithDiagnostics(filePath);
    } finally {
      Date.now = originalDateNow;
    }

    assert.equal(result.recovery.status, "unrecoverable");
    assert.equal(await readFile(existingArchive, "utf8"), sentinel);
    const files = await readdir(directory);
    const primaryArchives = files.filter(name => name.startsWith("run-history.json.corrupt-") && name !== path.basename(existingArchive));
    const backupArchives = files.filter(name => name.startsWith("run-history.json.bak.corrupt-"));
    assert.equal(primaryArchives.length, 1);
    assert.equal(backupArchives.length, 1);
    assert.match(primaryArchives[0], new RegExp("^run-history\\.json\\.corrupt-" + timestamp + "-[0-9a-f-]{36}$"));
    assert.match(backupArchives[0], /^run-history\.json\.bak\.corrupt-[0-9]+-[0-9a-f-]{36}$/);
    assert.equal(await readFile(path.join(directory, primaryArchives[0]), "utf8"), originalPrimary);
    assert.equal(await readFile(path.join(directory, backupArchives[0]), "utf8"), originalBackup);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("invalid primary and backup history report unrecoverable data loss", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-unrecoverable-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await writeFile(filePath, "{ primary is broken", "utf8");
    await writeFile(filePath + ".bak", "{ backup is broken", "utf8");

    const result = await loadRunHistoryWithDiagnostics(filePath);
    assert.deepEqual(result.runs, []);
    assert.equal(result.recovery.status, "unrecoverable");
    assert.equal(result.recovery.dataLoss, true);
    const files = await readdir(directory);
    assert.ok(files.some(name => name.startsWith("run-history.json.corrupt-")));
    assert.ok(files.some(name => name.startsWith("run-history.json.bak.corrupt-")));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("missing primary with a valid backup restores the backup history", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-backup-only-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await writeFile(filePath + ".bak", JSON.stringify({ version: 1, runs: [{
      id: "backup-only-operation",
      kind: "uixt",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
      uixt: { audit: { outcome: "succeeded" } },
    }] }), "utf8");
    const result = await loadRunHistoryWithDiagnostics(filePath);
    assert.equal(result.runs[0].id, "backup-only-operation");
    assert.equal(result.recovery.status, "recovered_from_backup");
    assert.equal(result.recovery.dataLoss, false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("history recovery waits for an active writer lock before reading primary and backup", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-read-lock-"));
  const filePath = path.join(directory, "run-history.json");
  const lockPath = filePath + ".lock";
  try {
    await mkdir(lockPath);
    await writeFile(path.join(lockPath, "owner.json"), JSON.stringify({
      pid: process.pid,
      token: "active-writer",
      createdAt: Date.now(),
    }), "utf8");
    await writeFile(filePath, JSON.stringify({ version: 1, runs: [{
      id: "consistent-primary",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
    }] }), "utf8");

    let settled = false;
    const pendingRead = loadRunHistoryWithDiagnostics(filePath).then(result => {
      settled = true;
      return result;
    });
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(settled, false);

    await rm(lockPath, { recursive: true, force: true });
    const result = await pendingRead;
    assert.equal(result.recovery.status, "primary");
    assert.equal(result.runs[0].id, "consistent-primary");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("history recovery reads the committed primary only after an active writer releases its lock", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-recovery-writer-race-"));
  const filePath = path.join(directory, "run-history.json");
  const lockPath = filePath + ".lock";
  try {
    await mkdir(lockPath);
    await writeFile(path.join(lockPath, "owner.json"), JSON.stringify({
      pid: process.pid,
      token: "recovery-writer",
      createdAt: Date.now(),
    }), "utf8");
    await writeFile(filePath, "{ interrupted writer snapshot", "utf8");
    await writeFile(filePath + ".bak", JSON.stringify({ version: 1, runs: [{
      id: "previous-backup",
      status: "succeeded",
      startedAt: "2026-12-09T09:00:00.000Z",
      finishedAt: "2026-12-09T09:00:01.000Z",
    }] }), "utf8");

    let settled = false;
    const pendingRead = loadRunHistoryWithDiagnostics(filePath).then(result => {
      settled = true;
      return result;
    });
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(settled, false);

    const committed = { version: 1, runs: [{
      id: "writer-committed-primary",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
    }] };
    await writeFile(filePath, JSON.stringify(committed), "utf8");
    await writeFile(filePath + ".bak", JSON.stringify({ version: 1, runs: [{
      id: "previous-primary",
      status: "succeeded",
      startedAt: "2026-12-09T08:00:00.000Z",
      finishedAt: "2026-12-09T08:00:01.000Z",
    }] }), "utf8");
    await rm(lockPath, { recursive: true, force: true });

    const result = await pendingRead;
    assert.equal(result.recovery.status, "primary");
    assert.equal(result.runs[0].id, "writer-committed-primary");
    assert.equal(JSON.parse(await readFile(filePath, "utf8")).runs[0].id, "writer-committed-primary");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("concurrent history readers reclaim a stale lock with malformed owner metadata once", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-malformed-lock-readers-"));
  const filePath = path.join(directory, "run-history.json");
  const lockPath = filePath + ".lock";
  try {
    await writeFile(filePath, JSON.stringify({ version: 1, runs: [{
      id: "read-after-malformed-lock",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
    }] }), "utf8");
    await mkdir(lockPath);
    await writeFile(path.join(lockPath, "owner.json"), "{ malformed owner", "utf8");
    const staleTime = new Date(Date.now() - 6000);
    await utimes(lockPath, staleTime, staleTime);

    const readers = await Promise.all(Array.from({ length: 8 }, async (_, index) => {
      const store = await import(`../src/run-store.mjs?malformed-lock-reader=${index}`);
      return store.loadRunHistoryWithDiagnostics(filePath);
    }));

    for (const result of readers) {
      assert.equal(result.runs[0].id, "read-after-malformed-lock");
      assert.equal(result.recovery.status, "primary");
    }
    assert.equal((await readdir(directory)).includes(path.basename(lockPath)), false);
    assert.equal((await readdir(directory)).some(name => name.includes(".stale-")), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("history reader reclaims an abandoned lock directory created before owner metadata", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-incomplete-lock-"));
  const filePath = path.join(directory, "run-history.json");
  const lockPath = filePath + ".lock";
  try {
    await mkdir(lockPath);
    const abandonedAt = new Date(Date.now() - 6000);
    await utimes(lockPath, abandonedAt, abandonedAt);
    const result = await loadRunHistoryWithDiagnostics(filePath);
    assert.equal(result.recovery.status, "missing");
    assert.equal(await readFile(lockPath).then(() => true, () => false), false);
    assert.equal((await readdir(directory)).some(name => name.includes(".stale-")), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("independent history readers and writers never observe or leave partial snapshots", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-cross-instance-read-write-"));
  const filePath = path.join(directory, "run-history.json");
  const isolatedStore = await import("../src/run-store.mjs?independent-reader-writer");
  const makeRun = id => ({ id, kind: "httprunner", status: "succeeded", startedAt: "2026-12-09T10:00:00.000Z", finishedAt: "2026-12-09T10:00:01.000Z" });
  try {
    await saveRunHistory(filePath, [makeRun("before-race")]);
    const [readResult] = await Promise.all([isolatedStore.loadRunHistoryWithDiagnostics(filePath), saveRunHistory(filePath, [makeRun("during-race")])]);
    assert.ok(["before-race", "during-race"].includes(readResult.runs[0]?.id));
    const primary = JSON.parse(await readFile(filePath, "utf8"));
    const backup = JSON.parse(await readFile(filePath + ".bak", "utf8"));
    assert.equal(primary.version, 1);
    assert.equal(backup.version, 1);
    assert.ok(Array.isArray(primary.runs));
    assert.ok(Array.isArray(backup.runs));
    assert.equal(primary.runs[0].id, "during-race");
    assert.ok(["before-race", "during-race"].includes(backup.runs[0]?.id));
    assert.equal(await readFile(filePath + ".lock").then(() => true, () => false), false);
    assert.equal((await readdir(directory)).some(name => name.endsWith(".tmp")), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("concurrent writers safely contend while reclaiming one abandoned history lock", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-stale-lock-contention-"));
  const filePath = path.join(directory, "run-history.json");
  const lockPath = filePath + ".lock";
  try {
    await mkdir(lockPath);
    await writeFile(path.join(lockPath, "owner.json"), JSON.stringify({
      pid: 2147483647,
      token: "abandoned-owner-token",
      createdAt: Date.now() - 60000,
    }), "utf8");
    const writers = await Promise.all(Array.from({ length: 8 }, async (_, index) => {
      const store = await import(`../src/run-store.mjs?stale-lock-contention=${index}`);
      return store.saveRunHistory(filePath, [{
        id: `concurrent-reclaim-${index}`,
        status: "succeeded",
        startedAt: "2026-12-09T10:00:00.000Z",
        finishedAt: "2026-12-09T10:00:01.000Z",
      }]);
    }));
    await Promise.all(writers);

    const primary = JSON.parse(await readFile(filePath, "utf8"));
    const backup = JSON.parse(await readFile(filePath + ".bak", "utf8"));
    assert.equal(primary.version, 1);
    assert.equal(primary.runs.length, 1);
    assert.match(primary.runs[0].id, /^concurrent-reclaim-[0-7]$/);
    assert.equal(backup.version, 1);
    assert.equal(backup.runs.length, 1);
    assert.match(backup.runs[0].id, /^concurrent-reclaim-[0-7]$/);
    assert.equal((await readdir(directory)).some(name => name.endsWith(".tmp")), false);
    assert.equal((await readdir(directory)).includes(path.basename(lockPath)), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("history lock timeout does not steal a lock held by a live process", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-lock-timeout-"));
  const filePath = path.join(directory, "run-history.json");
  const lockPath = filePath + ".lock";
  const owner = { pid: process.pid, token: "live-owner-token", createdAt: Date.now() - 24 * 60 * 60 * 1000 };
  try {
    await mkdir(lockPath);
    await writeFile(path.join(lockPath, "owner.json"), JSON.stringify(owner), "utf8");
    const staleTime = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await utimes(lockPath, staleTime, staleTime);
    await writeFile(filePath, JSON.stringify({ version: 1, runs: [{
      id: "preserve-while-locked",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
    }] }), "utf8");

    await assert.rejects(loadRunHistoryWithDiagnostics(filePath), error => {
      assert.equal(error.code, "ERR_RUN_HISTORY_LOCK_TIMEOUT");
      return true;
    });

    assert.deepEqual(JSON.parse(await readFile(path.join(lockPath, "owner.json"), "utf8")), owner);
    assert.equal(JSON.parse(await readFile(filePath, "utf8")).runs[0].id, "preserve-while-locked");
    assert.equal((await readdir(directory)).some(name => name.includes(".stale-")), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("run history writer atomically reclaims a lock owned by a dead process", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-stale-lock-"));
  const filePath = path.join(directory, "run-history.json");
  const lockPath = filePath + ".lock";
  try {
    await mkdir(lockPath);
    await writeFile(path.join(lockPath, "owner.json"), JSON.stringify({
      pid: 2147483647,
      token: "abandoned-owner",
      createdAt: Date.now() - 60000,
    }), "utf8");
    await saveRunHistory(filePath, [{
      id: "after-stale-lock",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
    }]);
    assert.equal(JSON.parse(await readFile(filePath, "utf8")).runs[0].id, "after-stale-lock");
    assert.equal(await readFile(lockPath).then(() => true, () => false), false);
    assert.equal((await readdir(directory)).some(name => name.includes(".stale-")), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("history lock cleanup removes only claims with verifiably dead owners", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-claim-cleanup-"));
  const filePath = path.join(directory, "run-history.json");
  const lockPath = filePath + ".lock";
  const deadClaim = lockPath + ".claim-11111111-1111-4111-8111-111111111111";
  const liveClaim = lockPath + ".claim-22222222-2222-4222-8222-222222222222";
  const malformedClaim = lockPath + ".claim-33333333-3333-4333-8333-333333333333";
  try {
    await writeFile(deadClaim, JSON.stringify({ pid: 2147483647, token: "dead", createdAt: Date.now() }), "utf8");
    await writeFile(liveClaim, JSON.stringify({ pid: process.pid, token: "live", createdAt: Date.now() }), "utf8");
    await writeFile(malformedClaim, "{ incomplete owner", "utf8");

    await saveRunHistory(filePath, [{
      id: "claim-cleanup",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
    }]);

    const remaining = await readdir(directory);
    assert.equal(remaining.includes(path.basename(deadClaim)), false);
    assert.equal(remaining.includes(path.basename(liveClaim)), true);
    assert.equal(remaining.includes(path.basename(malformedClaim)), true);
    assert.equal(remaining.includes(path.basename(lockPath)), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("new history locks publish complete owner metadata as an atomic file", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-atomic-lock-publish-"));
  const filePath = path.join(directory, "run-history.json");
  const lockPath = filePath + ".lock";
  let finished = false;
  let observations = 0;
  try {
    const writers = Array.from({ length: 24 }, async (_, index) => {
      const store = await import(`../src/run-store.mjs?atomic-lock-publish=${index}`);
      await store.saveRunHistory(filePath, [{
        id: `atomic-publish-${index}`,
        status: "succeeded",
        startedAt: "2026-12-09T10:00:00.000Z",
        finishedAt: "2026-12-09T10:00:01.000Z",
      }]);
    });
    // Wait for every writer even if one fails: Promise.all rejects early and
    // would let this test remove the shared directory while sibling writers
    // are still publishing their claim files on Windows.
    const allWriters = Promise.allSettled(writers).then(results => {
      finished = true;
      const failures = results.filter(result => result.status === "rejected");
      assert.deepEqual(failures, [], "every concurrent history writer must settle successfully");
    });

    while (!finished) {
      try {
        const info = await stat(lockPath);
        assert.equal(info.isFile(), true, "published lock must be a file, not an ownerless directory");
        let ownerText;
        for (let attempt = 0; attempt < 20; attempt += 1) {
          try {
            ownerText = await readFile(lockPath, "utf8");
            break;
          } catch (error) {
            // Windows security scanners can briefly deny opening a newly
            // published hard-link claim. Retry only transient sharing errors.
            if (!["EPERM", "EBUSY", "EACCES"].includes(error.code) || attempt === 19) throw error;
            await new Promise(resolve => setTimeout(resolve, 10));
          }
        }
        const owner = JSON.parse(ownerText);
        assert.equal(owner.pid > 0, true);
        assert.match(owner.token, /^[0-9a-f-]{36}$/);
        assert.equal(Number.isFinite(owner.createdAt), true);
        observations += 1;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    await allWriters;
    assert.ok(observations > 0, "the test should observe at least one published lock");
    assert.equal(await readFile(lockPath).then(() => true, () => false), false);
    assert.equal(JSON.parse(await readFile(filePath, "utf8")).version, 1);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("independent Node.js processes serialize writes through the history filesystem lock", { timeout: 30000 }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-process-contention-"));
  const filePath = path.join(directory, "run-history.json");
  const moduleUrl = new URL("../src/run-store.mjs", import.meta.url).href;
  const workerSource = `
    import { saveRunHistory } from ${JSON.stringify(moduleUrl)};
    const [filePath, runId] = process.argv.slice(1);
    await saveRunHistory(filePath, [{
      id: runId,
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
    }]);
  `;
  const runWriter = runId => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", workerSource, filePath, runId], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`History writer ${runId} exited with code ${code} (signal ${signal ?? "none"}): ${stderr}`));
    });
  });
  const runIds = Array.from({ length: 6 }, (_, index) => `process-writer-${index}`);
  try {
    await Promise.all(runIds.map(runWriter));

    const primary = JSON.parse(await readFile(filePath, "utf8"));
    const backup = JSON.parse(await readFile(filePath + ".bak", "utf8"));
    assert.equal(primary.version, 1);
    assert.equal(primary.runs.length, 1);
    assert.ok(runIds.includes(primary.runs[0].id));
    assert.equal(backup.version, 1);
    assert.equal(backup.runs.length, 1);
    assert.ok(runIds.includes(backup.runs[0].id));
    const remaining = await readdir(directory);
    assert.equal(remaining.includes(path.basename(filePath + ".lock")), false);
    assert.equal(remaining.some(name => name.includes(".claim-") || name.includes(".stale-") || name.endsWith(".tmp")), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("independent run store instances coordinate writes through a filesystem lock", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-cross-instance-"));
  const filePath = path.join(directory, "run-history.json");
  const isolatedStore = await import("../src/run-store.mjs?independent-writer");
  const makeRun = id => ({
    id,
    kind: "httprunner",
    status: "succeeded",
    startedAt: "2026-12-09T10:00:00.000Z",
    finishedAt: "2026-12-09T10:00:01.000Z",
  });
  try {
    await saveRunHistory(filePath, [makeRun("initial")]);
    await Promise.all([
      saveRunHistory(filePath, [makeRun("writer-one")]),
      isolatedStore.saveRunHistory(filePath, [makeRun("writer-two")]),
    ]);

    const primary = JSON.parse(await readFile(filePath, "utf8"));
    const backup = JSON.parse(await readFile(filePath + ".bak", "utf8"));
    const primaryId = primary.runs[0].id;
    const backupId = backup.runs[0].id;
    assert.ok(["writer-one", "writer-two"].includes(primaryId));
    assert.ok(["writer-one", "writer-two"].includes(backupId));
    assert.notEqual(primaryId, backupId);
    assert.equal(await readFile(filePath + ".lock").then(() => true, () => false), false);
    assert.equal((await readdir(directory)).some(name => name.endsWith(".tmp")), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("concurrent run history saves are serialized and retain the previous valid snapshot", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-concurrent-"));
  const filePath = path.join(directory, "run-history.json");
  const makeRun = id => ({
    id,
    kind: "httprunner",
    status: "succeeded",
    startedAt: "2026-12-09T10:00:00.000Z",
    finishedAt: "2026-12-09T10:00:01.000Z",
  });
  try {
    await saveRunHistory(filePath, [makeRun("initial")]);
    await Promise.all([
      saveRunHistory(filePath, [makeRun("second")]),
      saveRunHistory(filePath, [makeRun("third")]),
    ]);

    const primary = JSON.parse(await readFile(filePath, "utf8"));
    const backup = JSON.parse(await readFile(filePath + ".bak", "utf8"));
    assert.equal(primary.runs[0].id, "third");
    assert.equal(backup.runs[0].id, "second");
    const files = await readdir(directory);
    assert.equal(files.some(name => name.endsWith(".tmp")), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("history recovery skips malformed records and keeps the newest duplicate ID", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-malformed-records-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await saveRunHistory(filePath, [
      null,
      "not-a-record",
      { id: "", startedAt: "2026-12-09T10:00:00.000Z" },
      { id: "invalid-time", startedAt: "not-a-date" },
      { id: "duplicate-operation", status: "succeeded", startedAt: "2026-12-09T10:00:00.000Z", finishedAt: "2026-12-09T10:00:01.000Z" },
      { id: "duplicate-operation", status: "failed", startedAt: "2026-12-09T11:00:00.000Z", finishedAt: "2026-12-09T11:00:01.000Z" },
      { id: "valid-operation", status: "succeeded", startedAt: "2026-12-09T09:00:00.000Z", finishedAt: "2026-12-09T09:00:01.000Z" },
    ]);
    const runs = await loadRunHistory(filePath);
    assert.deepEqual(runs.map(run => run.id), ["duplicate-operation", "valid-operation"]);
    assert.equal(runs[0].status, "failed");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("non-array run history input safely serializes to an empty history", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-invalid-container-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await saveRunHistory(filePath, null);
    assert.deepEqual(await loadRunHistory(filePath), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("backup recovery restores the primary file and is stable on the next startup", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-repair-primary-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await writeFile(filePath + ".bak", JSON.stringify({ version: 1, runs: [{
      id: "restored-operation",
      kind: "uixt",
      status: "running",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: null,
      uixt: { audit: { outcome: "running" } },
    }] }), "utf8");
    await writeFile(filePath, "{ broken primary", "utf8");

    const first = await loadRunHistoryWithDiagnostics(filePath);
    assert.equal(first.recovery.status, "recovered_from_backup");
    assert.equal(first.runs[0].status, "interrupted");
    assert.equal(first.runs[0].uixt.audit.outcome, "verification_required");

    const repaired = JSON.parse(await readFile(filePath, "utf8"));
    assert.equal(repaired.version, 1);
    assert.equal(repaired.runs[0].id, "restored-operation");
    assert.equal(repaired.runs[0].status, "interrupted");
    assert.equal(repaired.runs[0].uixt.audit.outcome, "verification_required");

    const second = await loadRunHistoryWithDiagnostics(filePath);
    assert.equal(second.recovery.status, "primary");
    assert.equal(second.runs[0].status, "interrupted");
    assert.equal(second.runs[0].uixt.audit.outcome, "verification_required");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("primary recovery persists interrupted operation verification state", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-persist-recovery-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await writeFile(filePath, JSON.stringify({ version: 1, runs: [{
      id: "interrupted-primary",
      kind: "uixt",
      status: "running",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: null,
      uixt: { audit: { outcome: "running" } },
    }] }), "utf8");
    const result = await loadRunHistoryWithDiagnostics(filePath);
    const persisted = JSON.parse(await readFile(filePath, "utf8"));
    assert.equal(result.runs[0].uixt.audit.outcome, "verification_required");
    assert.equal(persisted.runs[0].status, "interrupted");
    assert.equal(persisted.runs[0].uixt.audit.outcome, "verification_required");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("run output redaction covers all sensitive field families", () => {
  const output = ["password=one", "passphrase:two", "credential three", "private_key=four", "access-key=five", "signing_key=six", "encryption-key=seven", "api_token=eight"].join(" ");
  const sanitized = sanitizeRunOutput(output);
  for (const secret of ["one", "two", "three", "four", "five", "six", "seven", "eight"]) {
    assert.equal(sanitized.includes(secret), false, "secret value " + secret + " must be redacted");
  }
  assert.match(sanitized, /private_key=\[REDACTED\]/);
  assert.match(sanitized, /passphrase:\[REDACTED\]/);
});

test("sanitizes sensitive values in live log events, including bearer authorization", () => {
  const original = { stream: "stderr", text: '{"access_token":"json-secret","authorization":"Bearer json-bearer"}\nAuthorization: Bearer header-secret\nAuthorization: Basic basic-secret\npassword=plain-secret' };
  const sanitized = sanitizeRunLogEvent(original);
  assert.equal(sanitized.stream, "stderr");
  for (const secret of ["json-secret", "json-bearer", "header-secret", "basic-secret", "plain-secret"]) {
    assert.equal(sanitized.text.includes(secret), false, secret + " must not reach the event stream");
  }
  assert.equal(original.text.includes("json-secret"), true, "sanitization must not mutate engine output");
});

test("history serialization bounds nested payloads and redacts sensitive fields", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-bounded-payload-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    const circular = { note: "safe" };
    circular.self = circular;
    const oversized = "x".repeat(5000);
    await saveRunHistory(filePath, [{
      id: "bounded-history",
      kind: "uixt",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
      reports: Array.from({ length: 80 }, (_, index) => ({ path: "report-" + index, api_token: "secret-value" })),
      uixt: {
        arguments: { password: "do-not-persist", nested: { access_key: "also-secret" } },
        largeText: oversized,
        manyItems: Array.from({ length: 80 }, (_, index) => index),
        circular,
      },
      resultDetails: {
        status: "passed",
        totals: { api_key: "hidden", records: 1 },
        cases: [{
          id: "case-1",
          steps: [{
            id: "step-1",
            validations: [{ check: "status", expected: { password: "hidden" }, checkValue: oversized }],
          }],
        }],
      },
    }]);

    const persistedText = await readFile(filePath, "utf8");
    assert.equal(persistedText.includes("do-not-persist"), false);
    assert.equal(persistedText.includes("also-secret"), false);
    assert.equal(persistedText.includes("secret-value"), false);
    const [run] = await loadRunHistory(filePath);
    assert.equal(run.uixt.arguments.password, "[REDACTED]");
    assert.equal(run.uixt.arguments.nested.access_key, "[REDACTED]");
    assert.equal(run.uixt.largeText.length < oversized.length, true);
    assert.equal(run.uixt.manyItems.length, 25);
    assert.equal(run.uixt.circular.self, "[CIRCULAR]");
    assert.equal(run.reports.length, 25);
    assert.equal(run.resultDetails.totals.api_key, "[REDACTED]");
    assert.equal(run.resultDetails.cases[0].steps[0].validations[0].expected.password, "[REDACTED]");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("run history snapshots stay below the global byte limit while retaining newest runs", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-global-limit-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    const runs = Array.from({ length: 100 }, (_, index) => ({
      id: "bounded-" + index,
      kind: "uixt",
      status: "succeeded",
      startedAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
      finishedAt: new Date(Date.UTC(2026, 0, 1, 0, index, 1)).toISOString(),
      uixt: {
        payload: Array.from({ length: 500 }, (_, item) => ({
          description: "d".repeat(2000),
          item,
          metadata: { note: "n".repeat(1000), private_key: "never-write-this" },
        })),
      },
    }));
    await saveRunHistory(filePath, runs);
    const content = await readFile(filePath, "utf8");
    assert.ok(Buffer.byteLength(content, "utf8") <= MAX_RUN_HISTORY_BYTES);
    const saved = JSON.parse(content);
    assert.ok(saved.runs.length > 0 && saved.runs.length <= 100);
    assert.equal(saved.runs[0].id, "bounded-99");
    assert.equal(content.includes("never-write-this"), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("oversized primary history recovers from valid backup without overwriting that backup", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-oversized-primary-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    const backupPayload = JSON.stringify({ version: 1, runs: [{
      id: "oversized-recovery",
      kind: "httprunner",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
    }] });
    await writeFile(filePath + ".bak", backupPayload, "utf8");
    await writeFile(filePath, "x".repeat(MAX_RUN_HISTORY_BYTES + 1), "utf8");

    const result = await loadRunHistoryWithDiagnostics(filePath);
    assert.equal(result.recovery.status, "recovered_from_backup");
    assert.equal(result.recovery.dataLoss, false);
    assert.equal(result.recovery.primaryError.includes("safety limit"), true);
    assert.equal(result.runs[0].id, "oversized-recovery");
    assert.equal(await readFile(filePath + ".bak", "utf8"), backupPayload);
    const repaired = JSON.parse(await readFile(filePath, "utf8"));
    assert.equal(repaired.runs[0].id, "oversized-recovery");
    const files = await readdir(directory);
    assert.ok(files.some(name => name.startsWith("run-history.json.corrupt-")));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("failed history snapshot replacement preserves primary data and allows retry", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-write-retry-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await saveRunHistory(filePath, [{
      id: "before-failure",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
    }]);
    await mkdir(filePath + ".bak");
    await assert.rejects(saveRunHistory(filePath, [{
      id: "after-failure",
      status: "succeeded",
      startedAt: "2026-12-09T11:00:00.000Z",
      finishedAt: "2026-12-09T11:00:01.000Z",
    }]));
    assert.equal(JSON.parse(await readFile(filePath, "utf8")).runs[0].id, "before-failure");
    assert.equal((await readdir(directory)).some(name => name.endsWith(".tmp")), false);
    assert.equal(await readFile(filePath + ".lock").then(() => true, () => false), false);

    await rm(filePath + ".bak", { recursive: true, force: true });
    await saveRunHistory(filePath, [{
      id: "after-retry",
      status: "succeeded",
      startedAt: "2026-12-09T12:00:00.000Z",
      finishedAt: "2026-12-09T12:00:01.000Z",
    }]);
    assert.equal(JSON.parse(await readFile(filePath, "utf8")).runs[0].id, "after-retry");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("legacy array history migrates to the current versioned format on startup", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-legacy-array-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await writeFile(filePath, JSON.stringify([{
      id: "legacy-array-run",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
      output: "legacy output",
    }]), "utf8");
    const result = await loadRunHistoryWithDiagnostics(filePath);
    assert.equal(result.runs[0].id, "legacy-array-run");
    assert.equal(result.recovery.status, "primary");
    const migrated = JSON.parse(await readFile(filePath, "utf8"));
    assert.equal(migrated.version, 1);
    assert.equal(migrated.runs[0].id, "legacy-array-run");
    assert.equal(migrated.runs[0].output, "legacy output");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("legacy unversioned history documents migrate without losing valid runs", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-legacy-document-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await writeFile(filePath, JSON.stringify({ runs: [{
      id: "legacy-unversioned-run",
      kind: "httprunner",
      status: "failed",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
      error: "legacy failure",
    }] }), "utf8");
    const result = await loadRunHistoryWithDiagnostics(filePath);
    assert.equal(result.runs[0].id, "legacy-unversioned-run");
    assert.equal(result.runs[0].status, "failed");
    const migrated = JSON.parse(await readFile(filePath, "utf8"));
    assert.equal(migrated.version, 1);
    assert.equal(migrated.runs[0].error, "legacy failure");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("unknown future run history versions are rejected and valid backup remains recoverable", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-future-version-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    const backup = { version: 1, runs: [{
      id: "stable-backup",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
    }] };
    await writeFile(filePath, JSON.stringify({ version: 99, runs: [] }), "utf8");
    await writeFile(filePath + ".bak", JSON.stringify(backup), "utf8");
    const result = await loadRunHistoryWithDiagnostics(filePath);
    assert.equal(result.recovery.status, "recovered_from_backup");
    assert.equal(result.runs[0].id, "stable-backup");
    assert.equal(JSON.parse(await readFile(filePath, "utf8")).version, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("legacy migration is idempotent and writes a canonical versioned backup", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-migration-idempotent-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await writeFile(filePath, JSON.stringify([{
      id: "idempotent-legacy",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
      output: "legacy output",
    }]), "utf8");

    const first = await loadRunHistoryWithDiagnostics(filePath);
    const primaryAfterFirst = await readFile(filePath, "utf8");
    const backupAfterFirst = JSON.parse(await readFile(filePath + ".bak", "utf8"));
    assert.equal(backupAfterFirst.version, 1);
    assert.equal(backupAfterFirst.runs[0].id, "idempotent-legacy");

    const second = await loadRunHistoryWithDiagnostics(filePath);
    assert.equal(second.recovery.status, "primary");
    assert.deepEqual(second.runs, first.runs);
    assert.equal(await readFile(filePath, "utf8"), primaryAfterFirst);
    assert.equal(JSON.parse(await readFile(filePath + ".bak", "utf8")).version, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("concurrent readers perform one backup recovery and observe the same repaired snapshot", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-concurrent-backup-recovery-"));
  const filePath = path.join(directory, "run-history.json");
  const backupPath = filePath + ".bak";
  const corruptPrimary = "{ damaged primary snapshot";
  const backupPayload = JSON.stringify({ version: 1, runs: [{
    id: "single-recovery-source",
    kind: "httprunner",
    status: "succeeded",
    startedAt: "2026-12-09T10:00:00.000Z",
    finishedAt: "2026-12-09T10:00:01.000Z",
  }] }, null, 2);
  try {
    await writeFile(filePath, corruptPrimary, "utf8");
    await writeFile(backupPath, backupPayload, "utf8");

    const readers = await Promise.all(Array.from({ length: 8 }, async (_, index) => {
      const store = await import(`../src/run-store.mjs?concurrent-backup-recovery=${index}`);
      return store.loadRunHistoryWithDiagnostics(filePath);
    }));

    assert.equal(readers.filter(result => result.recovery.status === "recovered_from_backup").length, 1);
    assert.equal(readers.filter(result => result.recovery.status === "primary").length, 7);
    for (const result of readers) {
      assert.equal(result.runs.length, 1);
      assert.equal(result.runs[0].id, "single-recovery-source");
    }
    assert.equal(JSON.parse(await readFile(backupPath, "utf8")).runs[0].id, "single-recovery-source");
    assert.equal(JSON.parse(await readFile(filePath, "utf8")).runs[0].id, "single-recovery-source");
    const files = await readdir(directory);
    const corruptFiles = files.filter(name => name.startsWith("run-history.json.corrupt-"));
    assert.equal(corruptFiles.length, 1);
    assert.equal(await readFile(path.join(directory, corruptFiles[0]), "utf8"), corruptPrimary);
    assert.equal(files.some(name => name.endsWith(".tmp")), false);
    assert.equal(files.includes(path.basename(filePath + ".lock")), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("backup replacement failure preserves the existing backup and primary snapshot", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-backup-replace-failure-"));
  const filePath = path.join(directory, "run-history.json");
  const backupPath = filePath + ".bak";
  try {
    await saveRunHistory(filePath, [{
      id: "stable-primary-before-backup-failure",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
    }]);
    await mkdir(backupPath);
    await writeFile(path.join(backupPath, "do-not-delete"), "preserve existing backup entry", "utf8");

    await assert.rejects(saveRunHistory(filePath, [{
      id: "must-not-be-committed",
      status: "succeeded",
      startedAt: "2026-12-09T11:00:00.000Z",
      finishedAt: "2026-12-09T11:00:01.000Z",
    }]));

    assert.equal(JSON.parse(await readFile(filePath, "utf8")).runs[0].id, "stable-primary-before-backup-failure");
    assert.equal(await readFile(path.join(backupPath, "do-not-delete"), "utf8"), "preserve existing backup entry");
    assert.equal((await readdir(directory)).some(name => name.endsWith(".tmp")), false);
    assert.equal(await readFile(filePath + ".lock").then(() => true, () => false), false);

    await rm(backupPath, { recursive: true, force: true });
    await saveRunHistory(filePath, [{
      id: "successful-retry-after-backup-failure",
      status: "succeeded",
      startedAt: "2026-12-09T12:00:00.000Z",
      finishedAt: "2026-12-09T12:00:01.000Z",
    }]);
    assert.equal(JSON.parse(await readFile(filePath, "utf8")).runs[0].id, "successful-retry-after-backup-failure");
    assert.equal(JSON.parse(await readFile(backupPath, "utf8")).runs[0].id, "stable-primary-before-backup-failure");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("saving over an unreadable primary does not replace a valid backup", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-preserve-backup-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    const backupPayload = JSON.stringify({ version: 1, runs: [{
      id: "known-good-backup",
      status: "succeeded",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
    }] });
    await writeFile(filePath, "{ malformed primary", "utf8");
    await writeFile(filePath + ".bak", backupPayload, "utf8");

    await saveRunHistory(filePath, [{
      id: "replacement-primary",
      status: "succeeded",
      startedAt: "2026-12-09T11:00:00.000Z",
      finishedAt: "2026-12-09T11:00:01.000Z",
    }]);

    assert.equal(JSON.parse(await readFile(filePath, "utf8")).runs[0].id, "replacement-primary");
    assert.equal(await readFile(filePath + ".bak", "utf8"), backupPayload);
    await writeFile(filePath, "{ malformed again", "utf8");
    const recovered = await loadRunHistoryWithDiagnostics(filePath);
    assert.equal(recovered.recovery.status, "recovered_from_backup");
    assert.equal(recovered.runs[0].id, "known-good-backup");
    assert.equal(await readFile(filePath + ".bak", "utf8"), backupPayload);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("startup removes only stale run history snapshot temporaries", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-stale-temporaries-"));
  const filePath = path.join(directory, "run-history.json");
  const stalePrimaryTemp = filePath + ".12345678-1234-1234-1234-123456789abc.tmp";
  const staleBackupTemp = filePath + ".bak.abcdefab-cdef-abcd-efab-cdefabcdefab.tmp";
  const freshTemp = filePath + ".aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.tmp";
  try {
    await Promise.all([
      writeFile(stalePrimaryTemp, "incomplete primary snapshot", "utf8"),
      writeFile(staleBackupTemp, "incomplete backup snapshot", "utf8"),
      writeFile(freshTemp, "recent temporary", "utf8"),
    ]);
    const staleTime = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    await Promise.all([
      utimes(stalePrimaryTemp, staleTime, staleTime),
      utimes(staleBackupTemp, staleTime, staleTime),
    ]);

    const result = await loadRunHistoryWithDiagnostics(filePath);
    assert.equal(result.recovery.status, "missing");
    const remaining = await readdir(directory);
    assert.equal(remaining.includes(path.basename(stalePrimaryTemp)), false);
    assert.equal(remaining.includes(path.basename(staleBackupTemp)), false);
    assert.equal(remaining.includes(path.basename(freshTemp)), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("history persistence redacts separated CLI secrets and credentials embedded in nested URLs", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uixt-run-history-argument-redaction-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await saveRunHistory(filePath, [{
      id: "argument-redaction",
      status: "failed",
      startedAt: "2026-12-10T10:00:00.000Z",
      finishedAt: "2026-12-10T10:00:01.000Z",
      args: ["run", "--token", "cli-secret", "--api-key=inline-secret"],
      resultDetails: {
        status: "failed",
        cases: [{
          id: "case-1",
          steps: [{
            id: "step-1",
            request: { method: "GET", url: "https://example.test/path?access_token=url-secret&safe=visible" },
          }],
        }],
      },
    }]);
    const content = await readFile(filePath, "utf8");
    for (const secret of ["cli-secret", "inline-secret", "url-secret"]) {
      assert.equal(content.includes(secret), false, secret + " must not be persisted");
    }
    assert.match(content, /\[REDACTED\]/);
    assert.equal(content.includes("safe=visible"), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("sanitizes sensitive fields across all live run event types without mutating input", async () => {
  const { sanitizeRunEventPayload } = await import("../src/run-store.mjs");
  const original = {
    message: "Request failed with token=error-secret",
    args: ["--password", "argument-secret", "Authorization: Basic header-secret"],
    details: { api_key: "nested-secret", safe: "ordinary diagnostic" },
    stepResults: [{ error: "credential:step-secret", status: "failed" }],
    malformedArgs: ["--token", "--verbose", "--api-key", "following-secret"],
  };
  const sanitized = sanitizeRunEventPayload(original);
  for (const secret of ["error-secret", "argument-secret", "header-secret", "nested-secret", "step-secret"]) {
    assert.equal(JSON.stringify(sanitized).includes(secret), false, secret + " must not reach live run events");
  }
  assert.equal(sanitized.details.safe, "ordinary diagnostic");
  assert.deepEqual(sanitized.malformedArgs, ["--token", "--verbose", "--api-key", "[REDACTED]"]);
  assert.equal(original.message.includes("error-secret"), true, "sanitization must not mutate source payload");
});

test("run history retains validated testcase source revision metadata", () => {
  const [run] = serializeRunHistory([{
    id: "run-with-source",
    status: "succeeded",
    startedAt: "2026-12-11T10:00:00.000Z",
    finishedAt: "2026-12-11T10:00:01.000Z",
    testcase: {
      path: "tests/smoke.yaml",
      sha256: "a".repeat(64),
      size: 128,
      modifiedAt: "2026-12-11T09:59:00.000Z",
    },
  }]);
  assert.deepEqual(run.testcase, {
    path: "tests/smoke.yaml",
    sha256: "a".repeat(64),
    size: 128,
    modifiedAt: "2026-12-11T09:59:00.000Z",
  });
});

test("run history rejects malformed testcase revision hashes", () => {
  const [run] = serializeRunHistory([{
    id: "run-bad-source",
    status: "succeeded",
    startedAt: "2026-12-11T10:00:00.000Z",
    testcase: { path: "tests/smoke.yaml", sha256: "not-a-hash", size: 2, modifiedAt: "not-a-date" },
  }]);
  assert.equal(run.testcase.sha256, null);
  assert.equal(run.testcase.modifiedAt, null);
});

test("run history preserves testcase provenance attached to generated reports", () => {
  const [run] = serializeRunHistory([{
    id: "run-report-source",
    status: "succeeded",
    startedAt: "2026-12-11T10:00:00.000Z",
    finishedAt: "2026-12-11T10:00:01.000Z",
    testcase: { path: "tests/login.yaml", sha256: "b".repeat(64), size: 42, modifiedAt: "2026-12-11T09:59:00.000Z" },
    reports: [{
      path: "reports/summary.json",
      size: 512,
      modifiedAt: "2026-12-11T10:00:01.000Z",
      testcase: { path: "tests/login.yaml", sha256: "b".repeat(64) },
    }],
  }]);
  assert.equal(run.reports[0].testcase.path, "tests/login.yaml");
  assert.equal(run.reports[0].testcase.sha256, "b".repeat(64));
  assert.equal(run.reports[0].runId, "run-report-source");
  assert.equal(run.reports[0].testcase.snapshotSha256, null);
  assert.equal(run.reports[0].testcase.snapshotExtension, null);
});

test("run history binds report provenance to its owning testcase snapshot", () => {
  const [run] = serializeRunHistory([{
    id: "run-report-snapshot",
    status: "succeeded",
    startedAt: "2026-12-11T10:00:00.000Z",
    finishedAt: "2026-12-11T10:00:01.000Z",
    testcase: {
      path: "tests/payment.yaml",
      sha256: "c".repeat(64),
      snapshot: { sha256: "d".repeat(64), extension: ".yaml" },
    },
    reports: [{
      path: "reports/summary.json",
      runId: "another-run",
      testcase: { path: "wrong.yaml", sha256: "e".repeat(64) },
    }],
  }]);
  assert.equal(run.reports[0].runId, "run-report-snapshot");
  assert.equal(run.reports[0].testcase.path, "tests/payment.yaml");
  assert.equal(run.reports[0].testcase.sha256, "c".repeat(64));
  assert.equal(run.reports[0].testcase.snapshotSha256, "d".repeat(64));
  assert.equal(run.reports[0].testcase.snapshotExtension, ".yaml");
});


test("run history preserves only validated testcase snapshot references", () => {
  const sha = "a".repeat(64);
  const [run] = serializeRunHistory([{
    id: "snapshot-run",
    command: "hrp",
    status: "succeeded",
    startedAt: "2026-12-11T10:00:00.000Z",
    finishedAt: "2026-12-11T10:00:01.000Z",
    testcase: { path: "tests/demo.yaml", sha256: sha, snapshot: { sha256: sha, extension: ".yaml" } },
  }]);
  assert.deepEqual(run.testcase.snapshot, { sha256: sha, extension: ".yaml" });
  const [invalid] = serializeRunHistory([{
    id: "invalid-snapshot-run",
    command: "hrp",
    status: "succeeded",
    startedAt: "2026-12-11T10:00:00.000Z",
    testcase: { path: "tests/demo.yaml", sha256: sha, snapshot: { sha256: "../escape", extension: ".yaml" } },
  }]);
  assert.equal(invalid.testcase.snapshot, undefined);
});


test("concurrent history persistence keeps failed and successful run results and report ownership isolated", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "httprunner-run-result-isolation-"));
  const filePath = path.join(directory, "run-history.json");
  const runs = [
    {
      id: "run-failed-isolated",
      command: "hrp run failing.yaml",
      status: "failed",
      startedAt: "2026-12-12T10:00:00.000Z",
      finishedAt: "2026-12-12T10:00:02.000Z",
      exitCode: 1,
      reports: [{
        path: "artifacts/run-failed-isolated/summary.json",
        sha256: "a".repeat(64),
        archiveSha256: "a".repeat(64),
        archiveStatus: "archived",
      }],
    },
    {
      id: "run-succeeded-isolated",
      command: "hrp run passing.yaml",
      status: "succeeded",
      startedAt: "2026-12-12T10:00:01.000Z",
      finishedAt: "2026-12-12T10:00:03.000Z",
      exitCode: 0,
      reports: [{
        path: "artifacts/run-succeeded-isolated/summary.json",
        sha256: "b".repeat(64),
        archiveSha256: "b".repeat(64),
        archiveStatus: "archived",
      }],
    },
  ];

  try {
    await Promise.all([
      saveRunHistory(filePath, runs),
      saveRunHistory(filePath, runs),
    ]);
    const restored = await loadRunHistory(filePath);
    assert.equal(restored.length, 2);
    const byId = new Map(restored.map(run => [run.id, run]));
    assert.equal(byId.get("run-failed-isolated").status, "failed");
    assert.equal(byId.get("run-failed-isolated").exitCode, 1);
    assert.equal(byId.get("run-failed-isolated").reports[0].runId, "run-failed-isolated");
    assert.equal(byId.get("run-failed-isolated").reports[0].path, "artifacts/run-failed-isolated/summary.json");
    assert.equal(byId.get("run-succeeded-isolated").status, "succeeded");
    assert.equal(byId.get("run-succeeded-isolated").exitCode, 0);
    assert.equal(byId.get("run-succeeded-isolated").reports[0].runId, "run-succeeded-isolated");
    assert.equal(byId.get("run-succeeded-isolated").reports[0].path, "artifacts/run-succeeded-isolated/summary.json");
    assert.notEqual(byId.get("run-failed-isolated").reports[0].archiveSha256,
      byId.get("run-succeeded-isolated").reports[0].archiveSha256);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("startup recovery distinguishes queued work from interrupted execution without replaying either", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "run-queue-recovery-"));
  const filePath = path.join(directory, "run-history.json");
  try {
    await saveRunHistory(filePath, [
      {
        id: "queued-run",
        command: "run",
        status: "queued",
        queuedAt: "2026-12-12T01:00:00.000Z",
        startedAt: "2026-12-12T01:00:00.000Z",
        finishedAt: null,
        args: ["run", "queued.yaml"],
      },
      {
        id: "active-run",
        command: "run",
        status: "running",
        queuedAt: "2026-12-12T00:59:00.000Z",
        startedAt: "2026-12-12T00:59:01.000Z",
        finishedAt: null,
        args: ["run", "active.yaml"],
      },
    ]);
    const recovered = await loadRunHistory(filePath);
    const queued = recovered.find(run => run.id === "queued-run");
    const active = recovered.find(run => run.id === "active-run");
    assert.equal(queued.status, "interrupted");
    assert.equal(queued.recoveryReason, "queued_not_started");
    assert.equal(queued.queuedAt, "2026-12-12T01:00:00.000Z");
    assert.equal(active.status, "interrupted");
    assert.equal(active.recoveryReason, "execution_interrupted");
    assert.equal(queued.finishedAt !== null, true);
    assert.equal(active.finishedAt !== null, true);
    assert.equal(queued.controller.signal.aborted, false);
    assert.equal(active.controller.signal.aborted, false);
    assert.equal(queued.automaticReplay, undefined);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("unexpected scheduler failures survive history serialization and process restart", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "httprunner-scheduler-failure-restart-"));
  const filePath = path.join(directory, "run-history.json");
  const finishedAt = "2026-12-12T12:30:02.000Z";
  const failure = {
    id: "scheduler-failure-restart",
    command: "hrp",
    status: "failed",
    startedAt: "2026-12-12T12:30:00.000Z",
    finishedAt,
    durationMs: 2000,
    exitCode: 1,
    signal: "unexpected executor failure",
    error: "unexpected executor failure",
    output: "",
  };

  try {
    await saveRunHistory(filePath, [failure]);
    const restored = await loadRunHistory(filePath);
    assert.equal(restored.length, 1);
    assert.equal(restored[0].id, failure.id);
    assert.equal(restored[0].status, "failed");
    assert.equal(restored[0].error, "unexpected executor failure");
    assert.equal(restored[0].exitCode, 1);
    assert.equal(restored[0].finishedAt, finishedAt);
    assert.equal(restored[0].durationMs, 2000);
    assert.equal(restored[0].recoveredFromInterruption, undefined);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("run history preserves source coordinates and source mapping diagnostics", () => {
  const [run] = serializeRunHistory([{
    id: "source-map-run",
    command: "run",
    status: "failed",
    startedAt: "2026-12-29T10:00:00.000Z",
    finishedAt: "2026-12-29T10:00:01.000Z",
    sourceLocationMapping: { mappedCount: 1, reason: "ordered_exact_name_and_type_match" },
    resultDetails: {
      status: "failed",
      durationMs: 1000,
      totals: {},
      cases: [{
        id: "case-1", name: "smoke", status: "failed", durationMs: 1000,
        steps: [{
          id: "step-1", name: "health", type: "request", status: "failed", durationMs: 100,
          sourceLine: 12, sourceColumn: 5,
          request: null, response: null, validations: [], actions: [],
        }],
      }],
    },
  }]);
  assert.deepEqual(run.sourceLocationMapping, {
    mappedCount: 1,
    reason: "ordered_exact_name_and_type_match",
  });
  assert.equal(run.resultDetails.cases[0].steps[0].sourceLine, 12);
  assert.equal(run.resultDetails.cases[0].steps[0].sourceColumn, 5);
});
