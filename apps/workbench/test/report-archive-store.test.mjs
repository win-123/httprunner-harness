import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createReportArchiveStore } from "../src/report-archive-store.mjs";

test("report archives survive store recreation and verify content-addressed identity", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-"));
  const content = JSON.stringify({ success: false, detail: "historical revision" });
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");
  try {
    const first = createReportArchiveStore({ root });
    await first.initialize();
    assert.deepEqual(await first.save(content, sha256), { sha256, size: Buffer.byteLength(content) });

    const restarted = createReportArchiveStore({ root });
    await restarted.initialize();
    assert.deepEqual(await restarted.read(sha256), { content, size: Buffer.byteLength(content), sha256 });
    await assert.rejects(restarted.save(content + "!", sha256), /digest does not match/);
    await assert.rejects(restarted.read("../invalid"), /Invalid report archive digest/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("report archive reader rejects tampered stored bytes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-tamper-"));
  const content = "original";
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");
  const target = path.join(root, sha256.slice(0, 2), sha256 + ".report");
  try {
    const store = createReportArchiveStore({ root });
    await store.initialize();
    await store.save(content, sha256);
    await writeFile(target, "tampered");
    await assert.rejects(store.read(sha256), /integrity verification/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
