import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { readWorkspaceReportContent } from "../src/report-content.mjs";

test("report content returns the digest of the exact bytes read from its open file", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-content-"));
  try {
    await mkdir(path.join(root, "reports"));
    const content = JSON.stringify({ success: true, tests: 3 });
    await writeFile(path.join(root, "reports", "summary.json"), content);
    const report = await readWorkspaceReportContent(root, "reports/summary.json");
    assert.equal(report.content, content);
    assert.equal(report.size, Buffer.byteLength(content));
    assert.equal(report.sha256, crypto.createHash("sha256").update(content).digest("hex"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("report content reader rejects paths resolving outside the workspace", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-content-boundary-"));
  const outside = path.join(path.dirname(root), path.basename(root) + "-outside.json");
  try {
    await writeFile(outside, "{}");
    await assert.rejects(
      readWorkspaceReportContent(root, "../" + path.basename(outside)),
      /outside the workspace/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { force: true });
  }
});
