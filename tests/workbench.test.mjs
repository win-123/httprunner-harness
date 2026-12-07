import test from "node:test";
import assert from "node:assert/strict";
import { buildHrpArgs, validateTestcasePath, summarizeRun, validateCommandRequest, validateReportPath, summarizeReport, associateRunReports, reportContentType } from "../apps/workbench/src/server.mjs";

test("accepts supported testcase extensions", () => {
  assert.equal(validateTestcasePath("tests/smoke.yaml"), "tests/smoke.yaml");
  assert.equal(validateTestcasePath("case.JSON"), "case.JSON");
});

test("rejects absolute paths and traversal", () => {
  assert.throws(() => validateTestcasePath("../secret.yaml"), /escapes/);
  assert.throws(() => validateTestcasePath("/tmp/case.yaml"), /relative/);
});

test("rejects unsupported file extensions", () => {
  assert.throws(() => validateTestcasePath("script.sh"), /Only YAML and JSON/);
});

test("builds an argv array without shell interpolation", () => {
  assert.deepEqual(buildHrpArgs({
    testcase: "cases/login.yaml",
    genHtmlReport: true,
    saveTests: true,
    continueOnFailure: false,
    httpStat: true
  }), ["run", "cases/login.yaml", "--log-json", "--gen-html-report", "--save-tests", "--http-stat"]);
});

test("ignores unrecognized input flags", () => {
  assert.deepEqual(buildHrpArgs({ testcase: "case.json", arbitraryShell: "touch /tmp/pwned" }),
    ["run", "case.json", "--log-json"]);
});

test("summarizes run history without exposing internal process objects", () => {
  const run = { id: "run-1", status: "succeeded", args: ["run", "case.yaml"], startedAt: "2026-12-07T00:00:00.000Z", finishedAt: "2026-12-07T00:00:01.000Z", exitCode: 0, signal: null, process: { pid: 42 } };
  assert.deepEqual(summarizeRun(run), { id: "run-1", command: "run", status: "succeeded", args: ["run", "case.yaml"], startedAt: "2026-12-07T00:00:00.000Z", finishedAt: "2026-12-07T00:00:01.000Z", exitCode: 0, signal: null });
});

test("validates managed one-shot command requests", () => {
  assert.deepEqual(validateCommandRequest("convert", ["case.json"]), ["convert", "case.json"]);
  assert.throws(() => validateCommandRequest("mcp-server", []), /not yet available/);
  assert.throws(() => validateCommandRequest("unknown", []), /Unknown HttpRunner/);
  assert.throws(() => validateCommandRequest("run", ["bad\0arg"]), /safe strings/);
  assert.throws(() => validateCommandRequest("run", Array(129).fill("x")), /128/);
});

test("validates report paths and rejects traversal, absolute paths, and unsupported types", () => {
  assert.equal(validateReportPath("reports/index.html"), "reports/index.html");
  assert.equal(validateReportPath("reports/result.JSON"), "reports/result.JSON");
  assert.throws(() => validateReportPath("../secret.html"), /escapes/);
  assert.throws(() => validateReportPath("/tmp/report.html"), /relative/);
  assert.throws(() => validateReportPath("reports/script.js"), /Unsupported report/);
  assert.throws(() => validateReportPath("other/index.html"), /inside the reports directory/);
  assert.throws(() => validateReportPath("reports/bad\0name.html"), /relative report path/);
});
test("summarizes report metadata without reading report contents", () => {
  const result = summarizeReport("reports/index.html", { size: 1024, mtime: new Date("2026-12-07T00:00:00.000Z") });
  assert.deepEqual(result, { path: "reports/index.html", size: 1024, modifiedAt: "2026-12-07T00:00:00.000Z" });
});

test("associates only reports created or modified during a run", () => {
  const before = [
    { path: "reports/old.html", size: 100, modifiedAt: "2026-12-06T23:00:00.000Z" },
    { path: "reports/updated.json", size: 20, modifiedAt: "2026-12-06T23:00:00.000Z" },
  ];
  const after = [
    before[0],
    { path: "reports/updated.json", size: 30, modifiedAt: "2026-12-07T00:00:01.000Z" },
    { path: "reports/new.html", size: 200, modifiedAt: "2026-12-07T00:00:02.000Z" },
  ];
  assert.deepEqual(associateRunReports(before, after), [after[2], after[1]]);
});

test("run summaries expose report association state without internal snapshots", () => {
  const run = {
    id: "run-2", status: "succeeded", args: ["run", "case.yaml"],
    startedAt: "2026-12-07T00:00:00.000Z", finishedAt: "2026-12-07T00:00:01.000Z",
    exitCode: 0, signal: null, reportSnapshot: [{ path: "internal" }],
    reportDiscovery: "completed", reports: [{ path: "reports/run.html", size: 10, modifiedAt: "2026-12-07T00:00:01.000Z" }],
  };
  const result = summarizeRun(run);
  assert.equal(result.reportDiscovery, "completed");
  assert.equal(result.reports[0].path, "reports/run.html");
  assert.equal("reportSnapshot" in result, false);
});

test("serves report files with safe content types", () => {
  assert.equal(reportContentType("reports/index.html"), "text/html; charset=utf-8");
  assert.equal(reportContentType("reports/result.json"), "application/json; charset=utf-8");
  assert.equal(reportContentType("reports/hrp.log"), "text/plain; charset=utf-8");
});
