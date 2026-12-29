import test from "node:test";
import assert from "node:assert/strict";
import { mapHttpRunnerSummaryStepsToSource } from "./testcase-source-locations.mjs";

function details(steps) {
  return { cases: [{ name: "smoke", steps }] };
}

test("maps request and API steps while skipping non-record timing steps", () => {
  const source = [
    "config:",
    "  name: smoke",
    "teststeps:",
    "  - name: health",
    "    request:",
    "      method: GET",
    "      url: /health",
    "  - name: wait",
    "    think_time: 0.1",
    "  - name: shared API",
    "    api: api/health.json",
    "",
  ].join("\n");
  const result = mapHttpRunnerSummaryStepsToSource(details([
    { name: "health", type: "request" },
    { name: "shared API", type: "request" },
  ]), source, ".yaml");
  assert.equal(result.mappedCount, 2);
  assert.equal(result.reason, "ordered_exact_name_and_type_match");
  assert.deepEqual(result.details.cases[0].steps.map(step => step.sourceLine), [4, 10]);
});

test("fails closed for nested testcase steps even when summary count and names appear to match", () => {
  const source = "config: {}\nteststeps:\n  - name: child\n    testcase: child.yml\n";
  const result = mapHttpRunnerSummaryStepsToSource(details([{ name: "child", type: "request" }]), source, ".yaml");
  assert.equal(result.mappedCount, 0);
  assert.equal(result.reason, "nested-testcase-flattens-execution-records");
});

test("rejects summary step type, order, and count mismatches", () => {
  const source = "config: {}\nteststeps:\n  - name: first\n    request: {}\n  - name: second\n    api: api/second.json\n";
  assert.equal(mapHttpRunnerSummaryStepsToSource(details([
    { name: "first", type: "transaction" }, { name: "second", type: "request" },
  ]), source, ".yaml").reason, "summary_step_type_mismatch");
  assert.equal(mapHttpRunnerSummaryStepsToSource(details([
    { name: "second", type: "request" }, { name: "first", type: "request" },
  ]), source, ".yaml").reason, "step_order_or_name_mismatch");
  assert.equal(mapHttpRunnerSummaryStepsToSource(details([
    { name: "first", type: "request" },
  ]), source, ".yaml").reason, "step_count_mismatch");
});

test("preserves native source lines rather than overwriting them", () => {
  const source = "config: {}\nteststeps:\n  - name: health\n    request: {}\n";
  const result = mapHttpRunnerSummaryStepsToSource(details([
    { name: "health", type: "request", sourceLine: 99 },
  ]), source, ".yaml");
  assert.equal(result.mappedCount, 0);
  assert.equal(result.details.cases[0].steps[0].sourceLine, 99);
});

test("does not map multiple testcase summaries", () => {
  const source = "config: {}\nteststeps:\n  - name: health\n    request: {}\n";
  const input = { cases: [{ steps: [{ name: "health", type: "request" }] }, { steps: [] }] };
  assert.equal(mapHttpRunnerSummaryStepsToSource(input, source, ".yaml").reason, "unsupported_shape");
});
