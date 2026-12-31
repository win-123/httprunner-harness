import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { listReportRuns, resolveReportArtifact } from "../apps/workbench/src/reports.mjs";

test("discovers HttpRunner timestamped results and summary metadata", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "hrp-reports-"));
  try {
    const run = path.join(workspace, "results", "20261231112233");
    await mkdir(path.join(run, "screenshots"), { recursive: true });
    await writeFile(path.join(run, ".hidden"), "skip this without ending directory scan");
    await writeFile(path.join(run, "hrp_summary.json"), JSON.stringify({
      success: false,
      stat: { testcases: { total: 2, success: 1, fail: 1 }, teststeps: { total: 4, successes: 3, failures: 1 } },
      details: [{ name: "login" }, { name: "checkout" }]
    }));
    await writeFile(path.join(run, "report.html"), "<h1>report</h1>");
    await writeFile(path.join(run, "hrp.log"), "{}\n");
    await writeFile(path.join(run, "screenshots", "step-1.png"), "png");
    await writeFile(path.join(run, "ignored.bin"), "not an exposed root artifact");
    const runs = await listReportRuns(workspace);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].id, "20261231112233");
    assert.equal(runs[0].success, false);
    assert.equal(runs[0].caseCount, 2);
    assert.deepEqual(runs[0].artifacts.map(item => item.path).sort(), [
      "hrp.log", "hrp_summary.json", "report.html", "screenshots/step-1.png"
    ]);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("returns no report runs when the results directory does not exist", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "hrp-reports-"));
  try { assert.deepEqual(await listReportRuns(workspace), []); }
  finally { await rm(workspace, { recursive: true, force: true }); }
});

test("resolves only allowlisted artifacts inside a report run", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "hrp-reports-"));
  try {
    const run = path.join(workspace, "results", "20261231112233");
    await mkdir(path.join(run, "downloads"), { recursive: true });
    await writeFile(path.join(run, "report.html"), "<h1>report</h1>");
    await writeFile(path.join(run, "downloads", "payload.pdf"), "pdf");
    const report = await resolveReportArtifact(workspace, "20261231112233", "report.html");
    assert.equal(report.contentType, "text/html; charset=utf-8");
    const download = await resolveReportArtifact(workspace, "20261231112233", "downloads/payload.pdf");
    assert.equal(download.contentType, "application/pdf");
    await assert.rejects(() => resolveReportArtifact(workspace, "20261231112233", "../outside.txt"), /Invalid report artifact path/);
    await assert.rejects(() => resolveReportArtifact(workspace, "20261231112233", "other.txt"), /not available/);
    await assert.rejects(() => resolveReportArtifact(workspace, "../escape", "report.html"), /Invalid report run id/);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("rejects symlinked artifacts that resolve outside a report run", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "hrp-reports-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "hrp-reports-outside-"));
  try {
    const run = path.join(workspace, "results", "20261231112233");
    await mkdir(run, { recursive: true });
    await writeFile(path.join(outside, "secret.txt"), "secret");
    await symlink(path.join(outside, "secret.txt"), path.join(run, "hrp.log"));
    await assert.rejects(() => resolveReportArtifact(workspace, "20261231112233", "hrp.log"), /outside the run directory/);
    const runs = await listReportRuns(workspace);
    assert.equal(runs[0].artifacts.some(item => item.path === "hrp.log"), false);
  } finally {
    await rm(workspace, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("rejects a results directory symlink that points outside the workspace", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "hrp-reports-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "hrp-reports-outside-"));
  try {
    const run = path.join(outside, "20261231112233");
    await mkdir(run, { recursive: true });
    await writeFile(path.join(run, "report.html"), "external");
    await symlink(outside, path.join(workspace, "results"), "junction");
    assert.deepEqual(await listReportRuns(workspace), []);
    await assert.rejects(() => resolveReportArtifact(workspace, "20261231112233", "report.html"), /outside the workspace/);
  } finally {
    await rm(workspace, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("does not read a summary JSON symlink outside its run directory", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "hrp-reports-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "hrp-reports-outside-"));
  try {
    const run = path.join(workspace, "results", "20261231112233");
    await mkdir(run, { recursive: true });
    await writeFile(path.join(outside, "summary.json"), JSON.stringify({ success: true, stat: { testcases: { total: 99 } } }));
    await symlink(path.join(outside, "summary.json"), path.join(run, "hrp_summary.json"));
    const runs = await listReportRuns(workspace);
    assert.equal(runs[0].success, null);
    assert.equal(runs[0].stats, null);
    assert.equal(runs[0].artifacts.some(item => item.path === "hrp_summary.json"), false);
  } finally {
    await rm(workspace, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
