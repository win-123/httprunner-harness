import test from "node:test";
import assert from "node:assert/strict";
import { mapHttpRunnerSummaryStepsToSource } from "./testcase-source-locations.mjs";

function details(steps) {
  return { cases: [{ name: "smoke", steps }] };
}

test("maps direct request steps only after exact count, order, name, and type checks", () => {
  const source = [
    "config:",
    "  name: smoke",
    "teststeps:",
    "  - name: health",
    "    request:",
    "      method: GET",
    "      url: /health",
    "  - name: profile",
    "    request:",
    "      method: GET",
    "      url: /profile",
    "",
  ].join("\n");
  const result = mapHttpRunnerSummaryStepsToSource(details([
    { name: "health", type: "request" },
    { name: "profile", type: "request" },
  ]), source, ".yaml");
  assert.equal(result.mappedCount, 2);
  assert.equal(result.reason, "ordered_exact_name_and_type_match");
  assert.deepEqual(result.details.cases[0].steps.map(step => step.sourceLine), [4, 8]);
});

test("does not map API references until their summary record semantics are verified", () => {
  const source = "config: {}\nteststeps:\n  - name: health\n    api: api/health.json\n";
  const result = mapHttpRunnerSummaryStepsToSource(details([{ name: "health", type: "request" }]), source, ".yaml");
  assert.equal(result.mappedCount, 0);
  assert.equal(result.reason, "step-record-mapping-not-verified");
  assert.equal(result.details.cases[0].steps[0].sourceLine, undefined);
});

test("fails closed for nested testcase steps even when summary count and names appear to match", () => {
  const source = "config: {}\nteststeps:\n  - name: child\n    testcase: child.yml\n";
  const result = mapHttpRunnerSummaryStepsToSource(details([{ name: "child", type: "request" }]), source, ".yaml");
  assert.equal(result.mappedCount, 0);
  assert.equal(result.reason, "nested-testcase-flattens-execution-records");
});

test("rejects summary step type, order, and count mismatches", () => {
  const source = "config: {}\nteststeps:\n  - name: first\n    request: {}\n  - name: second\n    request: {}\n";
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

test("supports JSON source coordinates and preserves native source lines", () => {
  const source = JSON.stringify({
    config: { name: "json" },
    teststeps: [{ name: "health", request: { method: "GET", url: "/" } }],
  }, null, 2);
  const result = mapHttpRunnerSummaryStepsToSource(details([
    { name: "health", type: "request", sourceLine: 99 },
  ]), source, ".json");
  assert.equal(result.mappedCount, 0);
  assert.equal(result.details.cases[0].steps[0].sourceLine, 99);
});

test("does not map multiple testcase summaries", () => {
  const source = "config: {}\nteststeps:\n  - name: health\n    request: {}\n";
  const input = { cases: [{ steps: [{ name: "health", type: "request" }] }, { steps: [] }] };
  assert.equal(mapHttpRunnerSummaryStepsToSource(input, source, ".yaml").reason, "unsupported_shape");
});
