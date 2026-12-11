import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, utimes } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { listWorkspaceReports } from "../src/report-inventory.mjs";
import { associateRunReports } from "../src/report-association.mjs";

test("report inventory detects same-size rewrites even when modification time is restored", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-inventory-"));
  const reportDir = path.join(root, "reports");
  const reportPath = path.join(reportDir, "summary.json");
  try {
    await mkdir(reportDir);
    const original = JSON.stringify({ status: "passed", count: 10 });
    const replacement = JSON.stringify({ status: "failed", count: 10 });
    assert.equal(Buffer.byteLength(original), Buffer.byteLength(replacement));
    await writeFile(reportPath, original);
    const fixedTime = new Date("2026-12-11T07:00:00.000Z");
    await utimes(reportPath, fixedTime, fixedTime);
    const before = await listWorkspaceReports(root);
    assert.equal(before.length, 1);
    assert.equal(before[0].sha256, crypto.createHash("sha256").update(original).digest("hex"));

    await writeFile(reportPath, replacement);
    await utimes(reportPath, fixedTime, fixedTime);
    const after = await listWorkspaceReports(root);
    assert.equal(after.length, 1);
    assert.equal(after[0].size, before[0].size);
    assert.equal(after[0].modifiedAt, before[0].modifiedAt);
    assert.equal(after[0].sha256, crypto.createHash("sha256").update(replacement).digest("hex"));
    assert.deepEqual(associateRunReports(before, after), after);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("report inventory ignores hidden, unsupported, oversized and missing report directories", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-inventory-filter-"));
  try {
    await mkdir(path.join(root, "reports"));
    await writeFile(path.join(root, "reports", ".hidden.json"), "{}");
    await writeFile(path.join(root, "reports", "notes.txt"), "not a report");
    await writeFile(path.join(root, "reports", "large.json"), Buffer.alloc(5 * 1024 * 1024 + 1));
    await writeFile(path.join(root, "reports", "visible.log"), "ok");
    const reports = await listWorkspaceReports(root);
    assert.deepEqual(reports.map(report => report.path), ["reports/visible.log"]);
    const emptyWorkspace = path.join(root, "empty-workspace");
    await mkdir(emptyWorkspace);
    assert.deepEqual(await listWorkspaceReports(emptyWorkspace), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
