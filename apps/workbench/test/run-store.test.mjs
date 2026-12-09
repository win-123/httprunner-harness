import test from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadRunHistory, saveRunHistory } from "../src/run-store.mjs";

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
