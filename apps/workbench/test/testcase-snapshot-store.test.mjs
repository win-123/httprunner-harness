import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createTestcaseSnapshotStore, MAX_TESTCASE_SNAPSHOT_BYTES } from "../src/testcase-snapshot-store.mjs";

const digest = value => createHash("sha256").update(value, "utf8").digest("hex");

test("stores and reads an immutable testcase snapshot by content hash", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-snapshots-"));
  try {
    const store = createTestcaseSnapshotStore({ root });
    await store.initialize();
    const original = "config:\n  name: original\nteststeps: []\n";
    const revision = await store.save({ content: original, extension: ".yaml", expectedSha256: digest(original) });
    assert.equal(revision.sha256, digest(original));
    assert.equal((await store.read(revision)).content, original);
    await store.save({ content: "config: {name: changed}\nteststeps: []\n", extension: ".yaml" });
    assert.equal((await store.read(revision)).content, original);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects snapshot revision mismatch, unsafe extension and oversized source", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-snapshots-invalid-"));
  try {
    const store = createTestcaseSnapshotStore({ root });
    await store.initialize();
    await assert.rejects(() => store.save({ content: "teststeps: []", extension: ".yaml", expectedSha256: "0".repeat(64) }), /does not match/);
    await assert.rejects(() => store.save({ content: "teststeps: []", extension: "../escape" }), /extension/);
    await assert.rejects(() => store.save({ content: "x".repeat(MAX_TESTCASE_SNAPSHOT_BYTES + 1), extension: ".yaml" }), /1 MB/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("detects tampered snapshot content on read", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-snapshots-tamper-"));
  try {
    const store = createTestcaseSnapshotStore({ root });
    await store.initialize();
    const source = "config: {}\nteststeps: []\n";
    const revision = await store.save({ content: source, extension: ".yaml" });
    await writeFile(path.join(root, revision.sha256 + revision.extension), "tampered", "utf8");
    await assert.rejects(() => store.read(revision), /integrity/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("quota pruning removes only unreferenced snapshots and reports pinned overage", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-snapshots-quota-"));
  try {
    const store = createTestcaseSnapshotStore({ root });
    await store.initialize();
    const pinned = await store.save({ content: "config: {name: pinned}\\nteststeps: []\\n", extension: ".yaml" });
    const disposable = await store.save({ content: "config: {name: disposable}\\nteststeps: []\\n", extension: ".json" });
    const result = await store.prune({ referenced: [pinned], maxBytes: 0 });
    assert.equal(result.removed, 1);
    assert.equal(result.overQuota, true);
    assert.equal(result.retainedReferenced, 1);
    assert.equal((await store.read(pinned)).sha256, pinned.sha256);
    await assert.rejects(() => store.read(disposable), { code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects invalid quota configuration and references", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-snapshots-quota-invalid-"));
  try {
    const store = createTestcaseSnapshotStore({ root });
    await store.initialize();
    await assert.rejects(() => store.prune({ maxBytes: -1 }), /quota/);
    await assert.rejects(() => store.prune({ referenced: [{ sha256: "../bad", extension: ".yaml" }] }), /Invalid testcase/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
