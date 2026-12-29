import test from "node:test";
import assert from "node:assert/strict";
import { inspectTestcaseSourceSteps } from "./testcase-source-locator.mjs";

test("extracts YAML source coordinates and marks non-request records as unsupported for mapping", () => {
  const source = [
    "config:",
    "  name: smoke",
    "teststeps:",
    "  - name: health",
    "    request:",
    "      method: GET",
    "      url: /health",
    "  - name: shared API",
    "    api: api/health.json",
    "  - name: wait",
    "    think_time: 0.1",
    "",
  ].join("\n");
  const result = inspectTestcaseSourceSteps(source, ".yaml");
  assert.equal(result.valid, true);
  assert.equal(result.supported, false);
  assert.equal(result.reason, "step-record-mapping-not-verified");
  assert.deepEqual(result.steps.map(step => step.kind), ["request", "api", "think_time"]);
  assert.deepEqual(result.steps.map(step => step.line), [4, 8, 10]);
  assert.deepEqual(result.steps.map(step => step.recordCandidate), [true, false, false]);
});

test("uses the same source-coordinate parser for strict JSON testcase files", () => {
  const source = JSON.stringify({
    config: { name: "json" },
    teststeps: [
      { name: "health", request: { method: "GET", url: "/health" } },
    ],
  }, null, 2);
  const result = inspectTestcaseSourceSteps(source, ".json");
  assert.equal(result.valid, true);
  assert.equal(result.supported, true);
  assert.deepEqual(result.steps.map(step => step.line), [6]);
});

test("accepts an empty YAML mapping as an object but not as a testcase with steps", () => {
  const result = inspectTestcaseSourceSteps("{}\n", ".yaml");
  assert.equal(result.valid, true);
  assert.equal(result.supported, true);
  assert.deepEqual(result.steps, []);
});

test("fails closed for nested testcase steps because HttpRunner flattens their records", () => {
  const result = inspectTestcaseSourceSteps(
    "config: {}\nteststeps:\n  - name: nested\n    testcase: cases/child.yml\n  - name: direct\n    request: {method: GET, url: /}\n",
    ".yaml",
  );
  assert.equal(result.valid, true);
  assert.equal(result.supported, false);
  assert.equal(result.reason, "nested-testcase-flattens-execution-records");
});

test("fails closed for ambiguous, unsupported, and malformed source", () => {
  const ambiguous = inspectTestcaseSourceSteps(
    "config: {}\nteststeps:\n  - name: ambiguous\n    request: {}\n    testcase: child.yml\n",
    ".yaml",
  );
  assert.equal(ambiguous.supported, false);
  assert.equal(ambiguous.reason, "ambiguous-step-type");
  assert.equal(inspectTestcaseSourceSteps('{"config":{},"teststeps":[', ".json").valid, false);
  assert.equal(inspectTestcaseSourceSteps("config: {}\nteststeps: []\n", ".txt").valid, false);
});
