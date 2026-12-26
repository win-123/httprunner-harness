import test from "node:test";
import assert from "node:assert/strict";
import { getWorkspace, setWorkspace, listTestcases, createRuntimeInitializationController, buildHrpArgs, validateTestcasePath, summarizeRun, summarizeExecutionResult, summarizeHttpRunnerDetails, summarizeFailedSteps, compareRunHistory, summarizeHistoryQuality, summarizeRetryOutcomes, renderQualityReportHtml, renderQualityReportCsv, validateCommandRequest, buildRetryRunInput, validateReportPath, summarizeReport, associateRunReports, reportContentType, normalizeMcpDeviceList, validateDeviceSelection, summarizeDeviceConnection, sanitizeUixtData } from "../apps/workbench/src/server.mjs";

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
  assert.deepEqual(summarizeRun(run), { id: "run-1", command: "run", status: "succeeded", args: ["run", "case.yaml"], startedAt: "2026-12-07T00:00:00.000Z", finishedAt: "2026-12-07T00:00:01.000Z", exitCode: 0, signal: null, reports: [], reportDiscovery: "not_applicable", durationMs: null, error: null, hasOutput: false, resultSummary: null, resultDetails: null, failedSteps: [], retryOf: null, retryAttempt: 0 });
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

import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadRunHistory, saveRunHistory, serializeRunHistory } from "../apps/workbench/src/run-store.mjs";

test("persists run summaries atomically and restores report associations", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "hrh-run-store-"));
  const file = path.join(directory, "state", "run-history.json");
  try {
    await saveRunHistory(file, [{
      id: "persisted-1", command: "run", status: "succeeded", args: ["run", "case.yaml"],
      startedAt: "2026-12-07T00:00:00.000Z", finishedAt: "2026-12-07T00:00:02.000Z",
      exitCode: 0, signal: null, reports: [{ path: "reports/result.html", size: 200, modifiedAt: "2026-12-07T00:00:02.000Z" }],
      reportDiscovery: "completed", durationMs: 2000, error: "runtime failed", output: "password=supersecret\nfailed assertion", resultSummary: { status: "failed", totals: { records: 1, passed: 0, failed: 1, assertions: 1 }, records: [{ id: "1", kind: "assertion", status: "failed", name: "structured failure", message: "token=hidden" }], failures: [{ id: "1", kind: "assertion", status: "failed", name: "structured failure", message: "token=hidden" }], diagnostics: [] }, events: [{ secret: "not persisted" }], controller: { secret: true },
    }]);
    const raw = await readFile(file, "utf8");
    assert.equal(raw.includes("not persisted"), false);
    assert.equal(raw.includes("controller"), false);
    assert.equal(raw.includes("supersecret"), false);
    const restored = await loadRunHistory(file);
    assert.equal(restored.length, 1);
    assert.equal(restored[0].reports[0].path, "reports/result.html");
    assert.equal(restored[0].reportDiscovery, "completed");
    assert.equal(restored[0].durationMs, 2000);
    assert.equal(restored[0].error, "runtime failed");
    assert.match(restored[0].output, /failed assertion/);
    assert.match(restored[0].output, /REDACTED/);
    assert.equal(restored[0].resultSummary.totals.failed, 1);
    assert.equal(restored[0].resultSummary.failures[0].message, "token=[REDACTED]");
    assert.deepEqual(restored[0].events, []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("marks unfinished persisted runs interrupted after restart", async () => {
  const result = serializeRunHistory([{
    id: "running-1", status: "running", args: ["run", "case.yaml"],
    startedAt: "2026-12-07T00:00:00.000Z", finishedAt: null,
  }]);
  assert.equal(result[0].status, "interrupted");
  assert.equal(result[0].finishedAt, null);
});

test("recovers the last valid backup when the primary history file is corrupted", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "hrh-run-recovery-"));
  const file = path.join(directory, "run-history.json");
  try {
    await saveRunHistory(file, [{ id: "backup-1", status: "succeeded", args: [], startedAt: "2026-12-07T00:00:00.000Z", finishedAt: "2026-12-07T00:00:01.000Z" }]);
    await saveRunHistory(file, [{ id: "backup-2", status: "failed", args: [], startedAt: "2026-12-07T00:01:00.000Z", finishedAt: "2026-12-07T00:01:01.000Z" }]);
    await (await import("node:fs/promises")).writeFile(file, "{broken", "utf8");
    const restored = await loadRunHistory(file);
    assert.equal(restored[0].id, "backup-1");
    const entries = await (await import("node:fs/promises")).readdir(directory);
    assert.ok(entries.some(name => name.startsWith("run-history.json.corrupt-")));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("normalizes UIXT Android and iOS device discovery payloads", () => {
  assert.deepEqual(normalizeMcpDeviceList({ androidDevices: ["emulator-5554", "emulator-5554", ""], iosDevices: ["00008110-ABC"] }), {
    androidDevices: ["emulator-5554"], iosDevices: ["00008110-ABC"], totalCount: 2
  });
  assert.deepEqual(normalizeMcpDeviceList({}), { androidDevices: [], iosDevices: [], totalCount: 0 });
  assert.throws(() => normalizeMcpDeviceList(null), /invalid device list/);
});

test("only permits selecting a device from the latest discovered platform list", () => {
  const devices = { androidDevices: ["emulator-5554"], iosDevices: ["ios-udid"] };
  assert.deepEqual(validateDeviceSelection(devices, "android", "emulator-5554"), { platform: "android", serial: "emulator-5554" });
  assert.deepEqual(validateDeviceSelection(devices, "ios", "ios-udid"), { platform: "ios", serial: "ios-udid" });
  assert.throws(() => validateDeviceSelection(devices, "windows", "x"), /platform/);
  assert.throws(() => validateDeviceSelection(devices, "android", "not-connected"), /latest discovered/);
});

test("summarizes device connectivity only from the latest successful discovery", () => {
  const devices = { androidDevices: ["emulator-5554"], iosDevices: [], refreshedAt: "2026-12-07T00:00:00.000Z", mcpProcessGeneration: 1 };
  const selected = { platform: "android", serial: "emulator-5554" };
  assert.equal(summarizeDeviceConnection(devices, selected, "ready", 1).state, "connected");
  assert.equal(summarizeDeviceConnection(devices, { ...selected, serial: "gone" }, "ready", 1).state, "disconnected");
  assert.equal(summarizeDeviceConnection({ ...devices, refreshedAt: null }, selected, "ready", 1).state, "unknown");
  assert.equal(summarizeDeviceConnection(devices, selected, "failed", 1).state, "mcp_unavailable");
  assert.equal(summarizeDeviceConnection(devices, null, "ready", 1).state, "no_selection");
  assert.equal(summarizeDeviceConnection(devices, selected, "ready", 2).state, "refresh_required");
});




test("redacts sensitive UIXT arguments and bounds persisted tool output", () => {
  const value = sanitizeUixtData({ username: "tester", password: "private", nested: { access_token: "secret", ok: true }, list: Array(55).fill("x") });
  assert.equal(value.username, "tester");
  assert.equal(value.password, "[REDACTED]");
  assert.equal(value.nested.access_token, "[REDACTED]");
  assert.equal(value.nested.ok, true);
  assert.equal(value.list.length, 50);
});


test("persists UIXT tool run metadata while preserving sanitized result details", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "hrh-uixt-history-"));
  const file = path.join(directory, "run-history.json");
  try {
    await saveRunHistory(file, [{ id: "uixt-1", kind: "uixt", command: "uixt:tap", toolName: "tap", device: { platform: "android", serial: "emulator-5554" }, uixt: { arguments: { x: 10 }, result: { success: true } }, durationMs: 42, status: "succeeded", args: [], startedAt: "2026-12-07T00:00:00.000Z", finishedAt: "2026-12-07T00:00:00.042Z" }]);
    const restored = await loadRunHistory(file);
    assert.equal(restored[0].kind, "uixt");
    assert.equal(restored[0].toolName, "tap");
    assert.equal(restored[0].device.serial, "emulator-5554");
    assert.equal(restored[0].uixt.result.success, true);
    assert.equal(restored[0].durationMs, 42);
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test("run summary includes duration, failure details, and output availability without exposing output", () => {
  const summary = summarizeRun({ id: "r", status: "failed", args: [], startedAt: "2026-12-07T00:00:00.000Z", durationMs: 17, error: "spawn failed", output: "stderr details" });
  assert.equal(summary.durationMs, 17);
  assert.equal(summary.error, "spawn failed");
  assert.equal(summary.hasOutput, true);
  assert.equal("output" in summary, false);
});


test("summarizes structured HttpRunner output and isolates failed records", () => {
  const summary = summarizeExecutionResult([
    JSON.stringify({ type: "step", id: "1", name: "login", success: true, duration_ms: 12 }),
    JSON.stringify({ type: "assertion", id: "2", name: "status code", success: false, message: "token=private", duration_ms: 3 }),
    "plain diagnostic",
  ].join("\n"));
  assert.equal(summary.status, "failed");
  assert.equal(summary.totals.records, 2);
  assert.equal(summary.failures.length, 1);
  assert.equal(summary.failures[0].name, "status code");
  assert.match(summary.failures[0].message, /REDACTED/);
  assert.equal(summary.diagnostics.length, 1);
});

test("exposes structured result summary in run history", () => {
  const summary = summarizeRun({ id: "r2", status: "failed", args: [], startedAt: "2026-12-07T00:00:00.000Z",
    resultSummary: { status: "failed", totals: { records: 2, passed: 1, failed: 1, assertions: 1 }, failures: [{ name: "assertion" }] } });
  assert.equal(summary.resultSummary.totals.failed, 1);
});


test("projects HttpRunner summary into safe testcase, step, HTTP and assertion details", () => {
  const detail = summarizeHttpRunnerDetails({
    success: false,
    stat: { testcases: { total: 1, success: 0, fail: 1 }, teststeps: { total: 1, successes: 0, failures: 1 } },
    details: [{ name: "login", success: false, records: [{
      name: "GET /login", step_type: "request", success: false, elapsed_ms: 30,
      data: { req_resps: { request: { method: "GET", url: "https://example.test/login" }, response: { status_code: 401, body: "private" } },
        validators: [{ check: "status_code", assert: "equals", expect: 200, check_value: 401, check_result: "assertion failed", msg: "token=private" }] },
      actions: [{ method: "tap", elapsed_ms: 5, error: "password=private" }]
    }]}]
  });
  assert.equal(detail.cases[0].steps[0].response.statusCode, 401);
  assert.equal(detail.cases[0].steps[0].validations[0].status, "failed");
  assert.equal(detail.cases[0].steps[0].validations[0].message, "token=[REDACTED]");
  assert.equal(detail.cases[0].steps[0].actions[0].error, "password=[REDACTED]");
  assert.equal("body" in detail.cases[0].steps[0].response, false);
});

test("compares a run against its previous matching execution", () => {
  const previous = { id: "old", startedAt: "2026-12-06T00:00:00.000Z", status: "succeeded", durationMs: 1000,
    resultDetails: { cases: [{ name: "login", status: "passed", durationMs: 300 }, { name: "logout", status: "passed", durationMs: 100 }] } };
  const current = { id: "new", startedAt: "2026-12-07T00:00:00.000Z", status: "failed", durationMs: 1400,
    resultDetails: { cases: [{ name: "login", status: "failed", durationMs: 450 }, { name: "profile", status: "passed", durationMs: 80 }] } };
  const result = compareRunHistory(current, previous);
  assert.equal(result.previousRunId, "old");
  assert.equal(result.durationDeltaMs, 400);
  assert.equal(result.statusChanged, true);
  assert.deepEqual(result.cases.map(item => item.change), ["status_changed", "added", "removed"]);
  assert.equal(result.cases[0].durationDeltaMs, 150);
});


test("summarizes success trends and identifies regressions, recurring and flaky cases", () => {
  const history = [
    { id: "r3", finishedAt: "2026-12-03", status: "failed", resultDetails: { cases: [{ name: "login", status: "failed" }, { name: "search", status: "passed" }, { name: "checkout", status: "failed" }] } },
    { id: "r2", finishedAt: "2026-12-02", status: "succeeded", resultDetails: { cases: [{ name: "login", status: "passed" }, { name: "search", status: "failed" }, { name: "checkout", status: "failed" }] } },
    { id: "r1", finishedAt: "2026-12-01", status: "succeeded", resultDetails: { cases: [{ name: "login", status: "passed" }, { name: "search", status: "passed" }, { name: "checkout", status: "passed" }] } },
    { id: "active", status: "running", resultDetails: { cases: [{ name: "ignored", status: "failed" }] } }
  ];
  const result = summarizeHistoryQuality(history);
  assert.equal(result.window, 3);
  assert.equal(result.successful, 2);
  assert.equal(result.failed, 1);
  assert.equal(result.successRate, 66.7);
  assert.deepEqual(result.regressions.map(item => item.name), ["login"]);
  assert.deepEqual(result.recurringFailures.map(item => item.name), ["checkout"]);
  assert.deepEqual(result.flakyCases.map(item => item.name).sort(), ["checkout", "login", "search"]);
});

test("rebuilds retry options from a completed failed testcase run", () => {
  const input = buildRetryRunInput({ finishedAt: "2026-12-07T00:00:00Z", status: "failed",
    args: ["run", "tests/login.yaml", "--log-json", "--gen-html-report", "--http-stat"] });
  assert.deepEqual(input, { testcase: "tests/login.yaml", genHtmlReport: true, saveTests: false, continueOnFailure: false, httpStat: true });
});
test("limits retries to three attempts in the original run lineage", () => {
  const failed = { finishedAt: "2026-12-07T00:00:00Z", status: "failed", retryAttempt: 0, args: ["run", "tests/login.yaml"] };
  assert.equal(buildRetryRunInput(failed).testcase, "tests/login.yaml");
  assert.throws(() => buildRetryRunInput({ ...failed, retryAttempt: 3 }), /Retry limit reached/);
});
test("rejects retrying successful, active, or non-testcase history", () => {
  assert.throws(() => buildRetryRunInput({ status: "succeeded", finishedAt: "x", args: ["run", "case.yaml"] }), /failed runs/);
  assert.throws(() => buildRetryRunInput({ status: "failed", args: ["run", "case.yaml"] }), /failed runs/);
  assert.throws(() => buildRetryRunInput({ status: "failed", finishedAt: "x", args: ["lint", "case.yaml"] }), /retryable testcase/);
});

test("locates failed steps and validator/action diagnostics", () => {
  const failures = summarizeFailedSteps({ cases: [{ id: "case-1", name: "login", steps: [
    { id: "step-1", name: "GET login", type: "request", status: "passed", validations: [], actions: [] },
    { id: "step-2", name: "assert status", type: "request", status: "failed", durationMs: 80,
      validations: [{ check: "status_code", assertion: "equals", expected: 200, checkValue: 500, message: "HTTP status mismatch", status: "failed" }],
      actions: [{ name: "request", error: "HTTP 500" }], request: { method: "GET", url: "https://example.test/login" }, response: { statusCode: 500 } }
  ] }] });
  assert.equal(failures.length, 1);
  assert.equal(failures[0].testcaseName, "login");
  assert.equal(failures[0].stepName, "assert status");
  assert.equal(failures[0].validations[0].checkValue, 500);
  assert.equal(failures[0].actionErrors[0].error, "HTTP 500");
});

test("redacts credentials in report request and response metadata", () => {
  const result = summarizeHttpRunnerDetails(JSON.stringify({ details: [{ name: "login", success: false, records: [{
    name: "login request", step_type: "request", success: false,
    data: { req_resps: { request: { method: "GET", url: "https://example.test?token=abc", headers: { Authorization: "Bearer abc", Cookie: "sid=secret" }, body: { password: "secret" } },
      response: { status_code: 401, headers: { "x-api-key": "secret" }, body: { access_token: "secret" } } },
      validators: [{ check: "status_code", check_result: "assertion failed", msg: "token=abc rejected" }] }
  }] }] }));
  const textValue = JSON.stringify(result);
  assert.doesNotMatch(textValue, /Bearer abc|sid=secret|token=abc|password.*secret|access_token.*secret/);
  assert.match(textValue, /REDACTED/);
});

test("groups retry chains and identifies recovered versus unresolved failures", () => {
  const history = [
    { id: "root-a", status: "failed", finishedAt: "1", args: ["run", "tests/a.yaml"] },
    { id: "retry-a1", status: "failed", finishedAt: "2", retryOf: "root-a", retryAttempt: 1, args: ["run", "tests/a.yaml"] },
    { id: "retry-a2", status: "succeeded", finishedAt: "3", retryOf: "retry-a1", retryAttempt: 2, args: ["run", "tests/a.yaml"] },
    { id: "root-b", status: "failed", finishedAt: "1", args: ["run", "tests/b.yaml"] },
    { id: "retry-b1", status: "failed", finishedAt: "2", retryOf: "root-b", retryAttempt: 1, args: ["run", "tests/b.yaml"] }
  ];
  const outcomes = summarizeRetryOutcomes(history);
  assert.deepEqual(outcomes.map(item => item.status), ["recovered", "still_failing"]);
  assert.equal(outcomes[0].attempts, 2);
  assert.equal(outcomes[0].latestRetryRunId, "retry-a2");
});
test("exports a standalone escaped HTML quality report", () => {
  const html = renderQualityReportHtml([{ id: "run-1", command: "run", args: ["run", "<script>alert(1)</script>.yaml"],
    status: "failed", finishedAt: "2026-12-07", startedAt: "2026-12-07", durationMs: 42 }], "2026-12-07T00:00:00Z");
  assert.match(html, /HttpRunner Harness 测试质量报告/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
});

test("exports quality history as Excel-compatible CSV and neutralizes formula injection", () => {
  const csv = renderQualityReportCsv([{
    id: "run-1", command: "run", args: ["run", "=HYPERLINK(\"https://bad.test\")"],
    status: "failed", startedAt: "2026-12-07T00:00:00Z", finishedAt: "2026-12-07T00:00:01Z",
    durationMs: 100, retryAttempt: 1, retryOf: "root-1",
    resultDetails: { cases: [] }, failedSteps: [{ stepName: "assertion" }]
  }]);
  assert.ok(csv.startsWith("\uFEFF"));
  assert.match(csv, /"started_at","finished_at","testcase"/);
  assert.match(csv, /"'=HYPERLINK\(""https:\/\/bad\.test""\)"/);
  assert.match(csv, /"failed","100","run-1","1","root-1","1"/);
});

test("renders the managed runtime download phase emitted before and during transfer", async () => {
  const runtimeModule = await readFile(new URL("../apps/workbench/web/workbench.mjs", import.meta.url), "utf8");
  assert.match(runtimeModule, /download:\s*"下载 HttpRunner"/);
  assert.match(runtimeModule, /downloading:\s*"下载 HttpRunner"/);
});


function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test("starts managed runtime initialization once and rejects duplicate retries while active", async () => {
  const gate = deferred();
  let calls = 0;
  let phase = "idle";
  const manager = {
    getSnapshot: () => ({ phase, message: phase }),
    initialize() { calls += 1; phase = "checking"; return gate.promise.then(() => { phase = "ready"; }); },
  };
  const controller = createRuntimeInitializationController(manager, { onError() {} });

  assert.equal(controller.start(), true);
  assert.equal(controller.start(), false);
  assert.equal(calls, 1);
  const duplicate = controller.retry();
  assert.equal(duplicate.statusCode, 409);
  assert.equal(duplicate.accepted, false);
  assert.equal(calls, 1);

  gate.resolve();
  await controller.promise;
  assert.equal(controller.getSnapshot().phase, "ready");
  assert.equal(controller.retry().statusCode, 200);
  assert.equal(calls, 1);
});

test("allows retry after initialization failure and clears the previous error", async () => {
  const retryGate = deferred();
  let calls = 0;
  let phase = "idle";
  const manager = {
    getSnapshot: () => ({ phase, message: phase }),
    initialize() {
      calls += 1;
      if (calls === 1) {
        phase = "checking";
        return Promise.reject(new Error("temporary network failure")).catch(error => { phase = "error"; throw error; });
      }
      phase = "checking";
      return retryGate.promise.then(() => { phase = "ready"; });
    },
  };
  const errors = [];
  const controller = createRuntimeInitializationController(manager, { onError: error => errors.push(error.message) });

  assert.equal(controller.start(), true);
  await controller.promise;
  assert.equal(controller.getSnapshot().message, "temporary network failure");
  assert.equal(errors.length, 1);

  const retry = controller.retry();
  assert.equal(retry.statusCode, 202);
  assert.equal(retry.accepted, true);
  assert.equal(retry.status.phase, "checking");
  assert.equal(calls, 2);
  assert.equal(controller.getSnapshot().message, "checking");

  retryGate.resolve();
  await controller.promise;
  assert.equal(controller.getSnapshot().phase, "ready");
  assert.equal(controller.error, null);
});


test("project workspace can be switched to an existing directory and restored", async () => {
  const original = getWorkspace();
  const project = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-switch-"));
  try {
    assert.deepEqual(await setWorkspace(project), { workspace: project });
    assert.equal(getWorkspace(), project);
  } finally {
    await setWorkspace(original);
    await rm(project, { recursive: true, force: true });
  }
});

test("project workspace rejects relative and missing directories", async () => {
  await assert.rejects(setWorkspace("relative/project"), /绝对路径/);
  await assert.rejects(setWorkspace(path.join(os.tmpdir(), "httprunner-missing-project-" + process.pid)), error => error.code === "ENOENT");
});


test("testcase scan stays bound to its starting project and respects limits", async () => {
  const original = getWorkspace();
  const project = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-scan-"));
  const nextProject = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-scan-next-"));
  try {
    await writeFile(path.join(project, "first.yaml"), "config: {}\\n", "utf8");
    await writeFile(path.join(project, "second.json"), '{"config":{}}', "utf8");
    await mkdir(path.join(project, ".git"));
    await writeFile(path.join(project, ".git", "ignored.yaml"), "config: {}\\n", "utf8");
    await setWorkspace(project);
    const pendingScan = listTestcases({ maxFiles: 1, maxEntries: 100, budgetMs: 3000 });
    await setWorkspace(nextProject);
    const scan = await pendingScan;
    assert.equal(scan.workspace, project);
    assert.equal(scan.files.length, 1);
    assert.equal(scan.truncated, true);
    assert.equal(scan.files[0].endsWith(".yaml") || scan.files[0].endsWith(".json"), true);
    assert.equal(scan.files.some(file => file.includes(".git")), false);
  } finally {
    await setWorkspace(original);
    await rm(project, { recursive: true, force: true });
    await rm(nextProject, { recursive: true, force: true });
  }
});
