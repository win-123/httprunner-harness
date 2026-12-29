import test from "node:test";
import assert from "node:assert/strict";
import { mapHttpRunnerSummaryStepsToSource } from "./testcase-source-locations.mjs";

function details(steps) {
  return { cases: [{ name: "smoke", steps }] };
}

test("maps all supported direct HttpRunner steps, including think_time and transaction records", () => {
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
    "  - name: transaction marker",
    "    transaction:",
    "      name: flow",
    "      type: start",
    "  - name: rendezvous marker",
    "    rendezvous:",
    "      number: 1",
    "  - name: shared API",
    "    api: api/health.json",
    "",
  ].join("\n");
  const result = mapHttpRunnerSummaryStepsToSource(details([
    { name: "health", type: "request" },
    { name: "wait", type: "thinktime" },
    { name: "transaction marker", type: "transaction" },
    { name: "rendezvous marker", type: "rendezvous" },
    { name: "shared API", type: "api" },
  ]), source, ".yaml");
  assert.equal(result.mappedCount, 5);
  assert.equal(result.reason, "ordered_exact_name_and_type_match");
  assert.deepEqual(result.details.cases[0].steps.map(step => step.sourceLine), [4, 8, 10, 14, 17]);
});

test("supports API references reported as API records, not guessed request records", () => {
  const source = "config: {}\nteststeps:\n  - name: shared API\n    api: api/health.json\n";
  const valid = mapHttpRunnerSummaryStepsToSource(details([{ name: "shared API", type: "api" }]), source, ".yaml");
  assert.equal(valid.mappedCount, 1);
  assert.equal(valid.details.cases[0].steps[0].sourceLine, 3);
  const mismatch = mapHttpRunnerSummaryStepsToSource(details([{ name: "shared API", type: "request" }]), source, ".yaml");
  assert.equal(mismatch.mappedCount, 0);
  assert.equal(mismatch.reason, "summary_step_type_mismatch");
});

test("fails closed for nested testcase steps", () => {
  const source = "config: {}\nteststeps:\n  - name: child\n    testcase: child.yml\n";
  const result = mapHttpRunnerSummaryStepsToSource(details([{ name: "child", type: "testcase" }]), source, ".yaml");
  assert.equal(result.mappedCount, 0);
  assert.equal(result.reason, "nested-testcase-flattens-execution-records");
});

test("rejects summary step type, order, and count mismatches", () => {
  const source = "config: {}\nteststeps:\n  - name: first\n    request: {}\n  - name: second\n    api: api/second.json\n";
  assert.equal(mapHttpRunnerSummaryStepsToSource(details([
    { name: "first", type: "transaction" }, { name: "second", type: "api" },
  ]), source, ".yaml").reason, "summary_step_type_mismatch");
  assert.equal(mapHttpRunnerSummaryStepsToSource(details([
    { name: "second", type: "api" }, { name: "first", type: "request" },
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
