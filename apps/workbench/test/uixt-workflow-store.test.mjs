import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createUixtWorkflowStore } from "../src/uixt-workflow-store.mjs";

test("persists workflow snapshots atomically and reloads them", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    await store.save({ id: "wf-1", status: "running", steps: [{ id: "a", status: "pending" }] });
    const loaded = await store.load();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].steps[0].id, "a");
    assert.equal((await stat(filePath)).mode & 0o777, 0o600);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("serializes concurrent workflow history updates without losing records", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  try {
    const store = createUixtWorkflowStore({ filePath: path.join(root, "history.json") });
    await Promise.all(Array.from({ length: 12 }, (_, i) => store.save({ id: "wf-" + i, status: "succeeded", steps: [] })));
    assert.equal((await store.load()).length, 12);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects corrupt and unsupported workflow history", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    await writeFile(filePath, "{broken", "utf8");
    await assert.rejects(store.load(), SyntaxError);
    await writeFile(filePath, JSON.stringify({ version: 99, workflows: [] }), "utf8");
    await assert.rejects(store.load(), /Unsupported UIXT workflow history format/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("recovers corrupt workflow history from the last valid atomic backup", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    await store.save({ id: "wf-1", status: "succeeded", steps: [] });
    await store.save({ id: "wf-2", status: "succeeded", steps: [] });
    await writeFile(filePath, "{corrupt", "utf8");
    const recovered = await store.load();
    assert.deepEqual(recovered.map(item => item.id), ["wf-1", "wf-2"]);
    await store.save({ id: "wf-3", status: "succeeded", steps: [] });
    assert.deepEqual((await store.load()).map(item => item.id), ["wf-1", "wf-2", "wf-3"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("repairs a corrupt primary history file from the validated backup during load", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    await store.save({ id: "wf-1", status: "succeeded", steps: [] });
    await store.save({ id: "wf-2", status: "succeeded", steps: [] });
    await writeFile(filePath, "{broken", "utf8");
    assert.deepEqual((await store.load()).map(item => item.id), ["wf-1", "wf-2"]);
    const repaired = JSON.parse(await readFile(filePath, "utf8"));
    assert.deepEqual(repaired.workflows.map(item => item.id), ["wf-1", "wf-2"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("repairs a missing primary history file from the validated backup during load", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    await store.save({ id: "wf-1", status: "succeeded", steps: [] });
    await rm(filePath);
    assert.deepEqual((await store.load()).map(item => item.id), ["wf-1"]);
    const repaired = JSON.parse(await readFile(filePath, "utf8"));
    assert.deepEqual(repaired.workflows.map(item => item.id), ["wf-1"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("evicts the oldest terminal workflow before dropping newer history", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    for (let i = 0; i < 201; i++) {
      await store.save({ id: "wf-" + i, status: "succeeded", steps: [] });
    }
    const ids = (await store.load()).map(item => item.id);
    assert.equal(ids.length, 200);
    assert.equal(ids.includes("wf-0"), false);
    assert.equal(ids.includes("wf-200"), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("preserves non-terminal verification records when trimming terminal history", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    for (let i = 0; i < 199; i++) {
      await store.save({ id: "wf-" + i, status: "succeeded", steps: [] });
    }
    await store.save({ id: "wf-needs-review", status: "verification_required", steps: [{ id: "step-1", status: "verification_required" }] });
    await store.save({ id: "wf-newest", status: "succeeded", steps: [] });
    const history = await store.load();
    assert.equal(history.length, 200);
    assert.equal(history.some(item => item.id === "wf-needs-review"), true);
    assert.equal(history.some(item => item.id === "wf-0"), false);
    assert.equal(history.some(item => item.id === "wf-newest"), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("refuses to discard non-terminal workflow records when protected history exceeds the limit", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    const workflows = Array.from({ length: 200 }, (_, i) => ({
      id: "wf-" + i, status: "verification_required", steps: [{ id: "step-1", status: "verification_required" }],
    }));
    await writeFile(filePath, JSON.stringify({ version: 1, workflows }), "utf8");
    await assert.rejects(
      store.save({ id: "wf-overflow", status: "interrupted", steps: [] }),
      /refusing to discard recoverable records/
    );
    const unchanged = JSON.parse(await readFile(filePath, "utf8"));
    assert.equal(unchanged.workflows.length, 200);
    assert.equal(unchanged.workflows[0].id, "wf-0");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("keeps the full supported workflow history instead of truncating reloads to twelve", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  try {
    const store = createUixtWorkflowStore({ filePath: path.join(root, "history.json") });
    for (let i = 0; i < 24; i++) await store.save({ id: "wf-" + i, status: "succeeded", steps: [] });
    assert.equal((await store.load()).length, 24);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects an oversized workflow without changing the durable primary or backup", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  const backupPath = filePath + ".bak";
  try {
    const store = createUixtWorkflowStore({ filePath });
    await store.save({ id: "wf-stable", status: "succeeded", steps: [] });
    const primaryBefore = await readFile(filePath, "utf8");
    const backupBefore = await readFile(backupPath, "utf8");
    await assert.rejects(
      store.save({ id: "wf-too-large", status: "running", steps: [], payload: "x".repeat(8 * 1024 * 1024) }),
      /exceeds the storage limit/
    );
    assert.equal(await readFile(filePath, "utf8"), primaryBefore);
    assert.equal(await readFile(backupPath, "utf8"), backupBefore);
    assert.deepEqual((await store.load()).map(item => item.id), ["wf-stable"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("recovers an oversized primary snapshot from the last valid backup", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    await store.save({ id: "wf-1", status: "succeeded", steps: [] });
    await store.save({ id: "wf-2", status: "succeeded", steps: [] });
    await writeFile(filePath, JSON.stringify({ version: 1, workflows: [], padding: "x".repeat(8 * 1024 * 1024) }), "utf8");
    assert.deepEqual((await store.load()).map(item => item.id), ["wf-1", "wf-2"]);
    const repaired = JSON.parse(await readFile(filePath, "utf8"));
    assert.deepEqual(repaired.workflows.map(item => item.id), ["wf-1", "wf-2"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("treats a durable primary snapshot as saved when backup refresh fails and retries backup later", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  const backupPath = filePath + ".bak";
  let failBackupOnce = true;
  const backupErrors = [];
  try {
    const store = createUixtWorkflowStore({
      filePath,
      renameImpl: async (temporary, target) => {
        if (target === backupPath && failBackupOnce) {
          failBackupOnce = false;
          throw new Error("simulated backup rename failure");
        }
        return rename(temporary, target);
      },
      onBackupError: error => backupErrors.push(error.message),
    });
    const first = await store.save({ id: "wf-1", status: "running", steps: [] });
    assert.equal(first.status, "running");
    assert.deepEqual((await store.load()).map(item => item.id), ["wf-1"]);
    assert.deepEqual(backupErrors, ["simulated backup rename failure"]);
    await assert.rejects(readFile(backupPath, "utf8"), { code: "ENOENT" });

    await store.save({ id: "wf-2", status: "succeeded", steps: [] });
    const primary = JSON.parse(await readFile(filePath, "utf8"));
    const backup = JSON.parse(await readFile(backupPath, "utf8"));
    assert.deepEqual(primary.workflows.map(item => item.id), ["wf-1", "wf-2"]);
    assert.deepEqual(backup.workflows.map(item => item.id), ["wf-1", "wf-2"]);
    assert.equal(backupErrors.length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("rejects malformed workflow history records instead of silently filtering them", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    await writeFile(filePath, JSON.stringify({ version: 1, workflows: [
      { status: "succeeded", steps: [] },
    ] }), "utf8");
    await assert.rejects(store.load(), /missing workflow id/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects duplicate workflow and step identifiers in persisted history", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    const duplicateWorkflows = [
      { id: "wf-duplicate", status: "succeeded", steps: [] },
      { id: "wf-duplicate", status: "failed", steps: [] },
    ];
    await writeFile(filePath, JSON.stringify({ version: 1, workflows: duplicateWorkflows }), "utf8");
    await assert.rejects(store.load(), /duplicate workflow id/);

    const duplicateSteps = [{
      id: "wf-steps", status: "running",
      steps: [
        { id: "step-duplicate", status: "pending" },
        { id: "step-duplicate", status: "succeeded" },
      ],
    }];
    await writeFile(filePath, JSON.stringify({ version: 1, workflows: duplicateSteps }), "utf8");
    await assert.rejects(store.load(), /duplicate step id/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects unknown workflow and step statuses instead of treating them as terminal", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    await writeFile(filePath, JSON.stringify({ version: 1, workflows: [
      { id: "wf-unknown", status: "archived", steps: [] },
    ] }), "utf8");
    await assert.rejects(store.load(), /unknown workflow status/);

    await writeFile(filePath, JSON.stringify({ version: 1, workflows: [
      { id: "wf-step-unknown", status: "running", steps: [{ id: "step-1", status: "skipped" }] },
    ] }), "utf8");
    await assert.rejects(store.load(), /unknown step status/);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("rejects invalid workflow snapshots before changing durable history", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    await store.save({ id: "wf-stable", status: "succeeded", steps: [] });
    const primaryBefore = await readFile(filePath, "utf8");
    const backupBefore = await readFile(filePath + ".bak", "utf8");
    await assert.rejects(
      store.save({ id: "wf-invalid", status: "mystery", steps: [] }),
      /unknown workflow status/
    );
    await assert.rejects(
      store.save({ id: "wf-invalid-step", status: "running", steps: [{ id: "step-1" }] }),
      /unknown step status/
    );
    assert.equal(await readFile(filePath, "utf8"), primaryBefore);
    assert.equal(await readFile(filePath + ".bak", "utf8"), backupBefore);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("loads version-one lifecycle snapshots including cancelling and verified-not-applied states", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    const legacySnapshot = {
      version: 1,
      workflows: [
        { id: "wf-cancelling", status: "cancelling", steps: [
          { id: "step-in-flight", status: "running" },
        ] },
        { id: "wf-verified", status: "paused", steps: [
          { id: "step-verified", status: "verified_not_applied" },
          { id: "step-pending", status: "pending" },
        ] },
      ],
    };
    await writeFile(filePath, JSON.stringify(legacySnapshot), "utf8");
    const loaded = await store.load();
    assert.deepEqual(loaded, legacySnapshot.workflows);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("retains terminal workflows with step verification evidence for audit traceability", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-audit-retention-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    for (let i = 0; i < 199; i++) {
      await store.save({ id: "wf-" + i, status: "succeeded", steps: [] });
    }
    await store.save({
      id: "wf-verified-audit",
      status: "succeeded",
      steps: [{
        id: "step-verified",
        status: "succeeded",
        verification: { decision: "confirmed_succeeded", verifiedAt: "2026-12-29T10:00:00.000Z" },
      }],
    });
    await store.save({ id: "wf-newest", status: "succeeded", steps: [] });

    const history = await store.load();
    assert.equal(history.length, 200);
    assert.equal(history.some(item => item.id === "wf-0"), false);
    const retained = history.find(item => item.id === "wf-verified-audit");
    assert.ok(retained, "verified workflow must not be pruned while audit records may reference it");
    assert.deepEqual(retained.steps[0].verification, {
      decision: "confirmed_succeeded",
      verifiedAt: "2026-12-29T10:00:00.000Z",
    });
    assert.equal(history.some(item => item.id === "wf-newest"), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("preserves verified workflow audit evidence through backup recovery and a subsequent save", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-verified-backup-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    for (let i = 0; i < 199; i++) {
      await store.save({ id: "wf-" + i, status: "succeeded", steps: [] });
    }
    await store.save({
      id: "wf-verified-audit",
      status: "succeeded",
      steps: [{
        id: "step-verified",
        status: "succeeded",
        verification: { decision: "confirmed_not_applied", verifiedAt: "2026-12-29T11:00:00.000Z" },
      }],
    });
    await store.save({ id: "wf-newest", status: "succeeded", steps: [] });

    await writeFile(filePath, "{corrupt", "utf8");
    const recovered = await store.load();
    const recoveredWorkflow = recovered.find(item => item.id === "wf-verified-audit");
    assert.ok(recoveredWorkflow, "backup recovery must retain the workflow referenced by audit records");
    assert.equal(recoveredWorkflow.steps[0].verification.decision, "confirmed_not_applied");

    await store.save({ id: "wf-after-recovery", status: "succeeded", steps: [] });
    const reloaded = await store.load();
    const persistedWorkflow = reloaded.find(item => item.id === "wf-verified-audit");
    assert.ok(persistedWorkflow, "subsequent save must not prune verified audit evidence");
    assert.equal(persistedWorkflow.steps[0].verification.verifiedAt, "2026-12-29T11:00:00.000Z");
    assert.equal(reloaded.some(item => item.id === "wf-0"), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("refuses a stale backup after primary corruption when backup refresh failed", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-stale-backup-"));
  const filePath = path.join(root, "history.json");
  const backupPath = filePath + ".bak";
  let failBackupOnce = false;
  try {
    const store = createUixtWorkflowStore({
      filePath,
      renameImpl: async (temporary, target) => {
        if (target === backupPath && failBackupOnce) {
          failBackupOnce = false;
          throw new Error("simulated backup refresh failure");
        }
        return rename(temporary, target);
      },
    });
    await store.save({ id: "wf-old", status: "succeeded", steps: [] });
    failBackupOnce = true;
    await store.save({
      id: "wf-latest-verified",
      status: "succeeded",
      steps: [{ id: "step-1", status: "succeeded", verification: { decision: "confirmed_succeeded" } }],
    });
    assert.ok(JSON.parse(await readFile(filePath + ".bak.stale", "utf8")).sha256);
    await writeFile(filePath, "{corrupt", "utf8");
    await assert.rejects(store.load(), /backup is known to be stale/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("allows recovery from a backup matching the freshness marker after marker cleanup failure", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-matching-backup-"));
  const filePath = path.join(root, "history.json");
  const backupPath = filePath + ".bak";
  const markerPath = backupPath + ".stale";
  let failMarkerCleanup = false;
  try {
    const store = createUixtWorkflowStore({
      filePath,
      unlinkImpl: async target => {
        if (target === markerPath && failMarkerCleanup) throw new Error("simulated marker cleanup failure");
        const { unlink } = await import("node:fs/promises");
        return unlink(target);
      },
    });
    failMarkerCleanup = true;
    await store.save({
      id: "wf-latest-verified",
      status: "succeeded",
      steps: [{ id: "step-1", status: "succeeded", verification: { decision: "confirmed_succeeded" } }],
    });
    await writeFile(filePath, "{corrupt", "utf8");
    const recovered = await store.load();
    assert.equal(recovered[0].id, "wf-latest-verified");
    assert.equal(recovered[0].steps[0].verification.decision, "confirmed_succeeded");
  } finally { await rm(root, { recursive: true, force: true }); }
});
