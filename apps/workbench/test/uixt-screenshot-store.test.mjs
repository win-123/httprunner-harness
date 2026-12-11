import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createUixtScreenshotStore } from "../src/uixt-screenshot-store.mjs";

const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from("test-image")]).toString("base64");

async function fixture(options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-screenshots-"));
  const store = createUixtScreenshotStore({ root, ...options });
  await store.initialize();
  return { root, store };
}

test("stores screenshot bytes privately and preserves workflow, operation, device and session links", async () => {
  const { root, store } = await fixture();
  try {
    const item = await store.save({
      data: png, mimeType: "image/png", runId: "run-1", operationId: "op-1",
      requestId: "request-1", workflowId: "workflow-1", workflowStepId: "step-2",
      sessionId: "android:device-1:generation-4", toolName: "screenshot",
      device: { platform: "android", serial: "device-1", deviceUUID: "must-not-persist" },
      capturedAt: "2026-12-09T10:00:00.000Z",
    });
    assert.equal(item.operationId, "op-1");
    assert.equal(item.workflowStepId, "step-2");
    assert.deepEqual(item.device, { platform: "android", serial: "device-1" });
    assert.equal((await stat(path.join(root, "images", item.id + ".png"))).mode & 0o777, 0o600);
    assert.deepEqual((await store.read(item.id)).bytes, Buffer.from(png, "base64"));
    assert.equal((await store.list({ workflowId: "workflow-1" })).total, 1);
    assert.equal((await store.list({ sessionId: "android:device-1:generation-4" })).total, 1);
    const index = await readFile(path.join(root, "index.json"), "utf8");
    assert.equal(index.includes("must-not-persist"), false);
    assert.equal(index.includes(png), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects invalid media, mismatched image signatures and oversized payloads", async () => {
  const { root, store } = await fixture({ maxImageBytes: 1024 });
  try {
    await assert.rejects(store.save({ data: "not-base64!", mimeType: "image/png" }), /base64/);
    await assert.rejects(store.save({ data: png, mimeType: "image/jpeg" }), /media type/);
    await assert.rejects(store.save({ data: Buffer.alloc(2048, 1).toString("base64"), mimeType: "image/png" }), /base64|size/);
    await assert.rejects(store.save({ data: png, mimeType: "image/svg+xml" }), /PNG, JPEG and WebP/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("limits history and deletes image bytes and metadata", async () => {
  const { root, store } = await fixture({ maxRecords: 2 });
  try {
    const first = await store.save({ data: png, mimeType: "image/png", runId: "r1" });
    const second = await store.save({ data: png, mimeType: "image/png", runId: "r2" });
    const third = await store.save({ data: png, mimeType: "image/png", runId: "r3" });
    assert.equal((await store.list()).total, 2);
    assert.equal(await store.read(first.id), null);
    assert.ok(await store.read(second.id));
    assert.ok(await store.read(third.id));
    assert.equal(await store.delete(second.id), true);
    assert.equal(await store.delete(second.id), false);
    assert.equal((await store.list()).total, 1);
    assert.equal(await store.read(second.id), null);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("validates ids and bounded pagination", async () => {
  const { root, store } = await fixture();
  try {
    assert.equal(await store.read("../index.json"), null);
    await assert.rejects(store.list({ limit: 501 }), /pagination/);
    await assert.rejects(store.list({ offset: -1 }), /pagination/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("recovers screenshot metadata index from backup while retaining valid image bytes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-screenshots-"));
  try {
    const first = createUixtScreenshotStore({ root });
    await first.initialize();
    const saved = await first.save({ data: png, mimeType: "image/png", operationId: "op-recovery" });
    await writeFile(path.join(root, "index.json"), "{corrupt", "utf8");
    const recovered = createUixtScreenshotStore({ root });
    await recovered.initialize();
    const listed = await recovered.list({ operationId: "op-recovery" });
    assert.equal(listed.total, 1);
    assert.equal(listed.items[0].id, saved.id);
    assert.deepEqual((await recovered.read(saved.id)).bytes, Buffer.from(png, "base64"));
    const repaired = await readFile(path.join(root, "index.json"), "utf8");
    assert.doesNotThrow(() => JSON.parse(repaired));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("detects same-size screenshot corruption by validating image signatures on startup and read", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-screenshots-"));
  try {
    const first = createUixtScreenshotStore({ root });
    await first.initialize();
    const saved = await first.save({ data: png, mimeType: "image/png", operationId: "op-corrupt-image" });
    const file = path.join(root, "images", saved.id + ".png");
    const original = Buffer.from(png, "base64");
    const corrupted = Buffer.from(original);
    corrupted[0] = 0;
    await writeFile(file, corrupted);
    await assert.rejects(first.read(saved.id), /integrity check failed/);

    const restarted = createUixtScreenshotStore({ root });
    const result = await restarted.initialize();
    assert.equal(result.count, 0);
    assert.deepEqual(result.diagnostics.invalidFiles, [
      { id: saved.id, reason: "image-signature-mismatch" },
    ]);
    assert.equal(await restarted.read(saved.id), null);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("reports missing, orphaned and incomplete screenshot artifacts at startup", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-screenshots-"));
  try {
    const first = createUixtScreenshotStore({ root });
    await first.initialize();
    const saved = await first.save({ data: png, mimeType: "image/png", operationId: "op-diagnostic" });
    await rm(path.join(root, "images", saved.id + ".png"));
    await writeFile(path.join(root, "images", "orphaned.png"), Buffer.from(png, "base64"));
    await writeFile(path.join(root, "images", "interrupted.tmp"), "partial");
    const restarted = createUixtScreenshotStore({ root });
    const result = await restarted.initialize();
    assert.equal(result.count, 0);
    assert.deepEqual(result.diagnostics.missingFiles.map(item => item.id), [saved.id]);
    assert.deepEqual(result.diagnostics.orphanFiles.map(item => item.file), ["orphaned.png"]);
    assert.deepEqual(result.diagnostics.staleTemporaryFiles.map(item => item.file), ["interrupted.tmp"]);
    await assert.rejects(readFile(path.join(root, "images", "orphaned.png")), { code: "ENOENT" });
    await assert.rejects(readFile(path.join(root, "images", "interrupted.tmp")), { code: "ENOENT" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects invalid capture timestamps and drops duplicate or malformed index records", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-screenshots-"));
  try {
    const first = createUixtScreenshotStore({ root });
    await first.initialize();
    await assert.rejects(first.save({ data: png, mimeType: "image/png", capturedAt: "2026-02-30T10:00:00.000Z" }), /capturedAt/);
    const saved = await first.save({ data: png, mimeType: "image/png", operationId: "op-valid-index" });
    const indexPath = path.join(root, "index.json");
    const backupPath = indexPath + ".bak";
    const validIndex = JSON.parse(await readFile(indexPath, "utf8"));
    const valid = validIndex.items[0];
    const malformed = [
      { ...valid, id: "not-a-uuid" },
      { ...valid, id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", bytes: -1 },
      { ...valid, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", capturedAt: "not-a-date" },
      { ...valid, device: { platform: "unknown", serial: "bad-device" } },
      { ...valid, id: saved.id, operationId: "duplicate-must-not-shadow" },
    ];
    const tampered = JSON.stringify({ version: 1, items: [valid, ...malformed] });
    await writeFile(indexPath, tampered, "utf8");
    await writeFile(backupPath, tampered, "utf8");
    const recovered = createUixtScreenshotStore({ root });
    const result = await recovered.initialize();
    assert.equal(result.count, 1);
    const listed = await recovered.list();
    assert.equal(listed.total, 1);
    assert.equal(listed.items[0].id, saved.id);
    assert.equal(listed.items[0].operationId, "op-valid-index");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("preserves indexed screenshot bytes when the backup index cannot be committed", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-screenshots-"));
  try {
    const store = createUixtScreenshotStore({ root, maxRecords: 1 });
    await store.initialize();
    const first = await store.save({ data: png, mimeType: "image/png", operationId: "op-before-failure" });
    const backupPath = path.join(root, "index.json.bak");
    await rm(backupPath);
    await mkdir(backupPath);
    await assert.rejects(
      store.save({ data: png, mimeType: "image/png", operationId: "op-after-failure" }),
    );
    assert.ok(await store.read(first.id));
    assert.equal((await store.list()).total, 1);
    assert.equal((await store.list()).items[0].id, first.id);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("does not remove screenshot bytes before a delete index update succeeds", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-screenshots-"));
  try {
    const store = createUixtScreenshotStore({ root });
    await store.initialize();
    const saved = await store.save({ data: png, mimeType: "image/png", operationId: "op-delete-atomic" });
    const backupPath = path.join(root, "index.json.bak");
    await rm(backupPath);
    await mkdir(backupPath);
    await assert.rejects(store.delete(saved.id));
    assert.ok(await store.read(saved.id));
    assert.equal((await store.list()).total, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
