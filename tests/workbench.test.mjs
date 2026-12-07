import test from "node:test";
import assert from "node:assert/strict";
import { buildHrpArgs, validateTestcasePath, summarizeRun, validateCommandRequest } from "../apps/workbench/src/server.mjs";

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
  assert.deepEqual(summarizeRun(run), { id: "run-1", status: "succeeded", args: ["run", "case.yaml"], startedAt: "2026-12-07T00:00:00.000Z", finishedAt: "2026-12-07T00:00:01.000Z", exitCode: 0, signal: null });
});

test("validates managed one-shot command requests", () => {
  assert.deepEqual(validateCommandRequest("convert", ["case.json"]), ["convert", "case.json"]);
  assert.throws(() => validateCommandRequest("mcp-server", []), /not yet available/);
  assert.throws(() => validateCommandRequest("unknown", []), /Unknown HttpRunner/);
  assert.throws(() => validateCommandRequest("run", ["bad\\0arg"]), /safe strings/);
  assert.throws(() => validateCommandRequest("run", Array(129).fill("x")), /128/);
});
