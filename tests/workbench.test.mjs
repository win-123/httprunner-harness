import test from "node:test";
import assert from "node:assert/strict";
import { buildHrpArgs, validateTestcasePath } from "../apps/workbench/src/server.mjs";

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
