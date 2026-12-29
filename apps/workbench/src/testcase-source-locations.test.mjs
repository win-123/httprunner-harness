import test from "node:test";
import assert from "node:assert/strict";
import { mapHttpRunnerSummaryStepsToSource } from "./testcase-source-locations.mjs";
import { parseHttpRunnerSummary } from "../../../packages/result-model/src/index.mjs";

function details(steps) {
  return { cases: [{ name: "smoke", steps }] };
}

test("maps request records while ignoring think_time, transaction and rendezvous", () => {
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
    "    transaction: {name: flow, type: start}",
    "  - name: rendezvous marker",
    "    rendezvous: {number: 1}",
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
  assert.deepEqual(result.details.cases[0].steps.map(step => step.sourceLine), [4, 14]);
});

test("maps API references using their actual request StepResult type", () => {
  const source = "config: {}\nteststeps:\n  - name: shared API\n    api: api/health.json\n";
  const valid = mapHttpRunnerSummaryStepsToSource(details([{ name: "shared API", type: "request" }]), source, ".yaml");
  assert.equal(valid.mappedCount, 1);
  assert.equal(valid.details.cases[0].steps[0].sourceLine, 3);
  const mismatch = mapHttpRunnerSummaryStepsToSource(details([{ name: "shared API", type: "api" }]), source, ".yaml");
  assert.equal(mismatch.mappedCount, 0);
  assert.equal(mismatch.reason, "summary_step_type_mismatch");
});

test("fails closed when nested testcase request records are flattened into the parent summary", () => {
  const source = "config: {}\\nteststeps:\\n  - name: child\\n    testcase: child.yml\\n  - name: parent request\\n    request: {}\\n";
  const parsed = parseHttpRunnerSummary({
    details: [{
      name: "parent",
      success: false,
      records: [
        { name: "child request", step_type: "request", success: false },
        { name: "parent request", step_type: "request", success: true },
      ],
    }],
  });
  assert.equal(parsed.cases[0].steps.length, 2);
  const result = mapHttpRunnerSummaryStepsToSource(parsed, source, ".yaml");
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


test("maps coordinates from an actual HttpRunner v5 summary.json records payload", () => {
  const source = [
    "config:",
    "  name: real summary fixture",
    "teststeps:",
    "  - name: health",
    "    request: {method: GET, url: /health}",
    "  - name: shared API",
    "    api: api/health.json",
    "  - name: wait",
    "    think_time: 0.1",
    "  - name: transaction marker",
    "    transaction: {name: flow, type: start}",
    "  - name: rendezvous marker",
    "    rendezvous: {number: 1}",
    "",
  ].join("\n");
  const rawSummary = {
    success: false,
    stat: {
      testcases: { total: 1, success: 0, fail: 1 },
      teststeps: { total: 2, successes: 1, failures: 1, actions: { request: 2 } },
    },
    time: { start_at: "2026-12-29T10:00:00Z", duration: 0.25 },
    platform: { httprunner_version: "5.0.0", platform: "darwin-arm64" },
    details: [{
      name: "real summary fixture",
      success: false,
      time: { start_at: "2026-12-29T10:00:00Z", duration: 0.25 },
      stat: { total: 2, successes: 1, failures: 1 },
      records: [
        { name: "health", step_type: "request", success: false, elapsed_ms: 80, data: { req_resps: { request: { method: "GET", url: "/health" }, response: { status_code: 500 } }, validators: [{ check: "status_code", assert: "equals", expect: 200, msg: "expected 200", check_value: 500, check_result: "assertion failed" }] } },
        { name: "shared API", step_type: "request", success: true, elapsed_ms: 30 },
      ],
    }],
  };
  const parsed = parseHttpRunnerSummary(rawSummary);
  const mapped = mapHttpRunnerSummaryStepsToSource(parsed, source, ".yaml");
  assert.equal(mapped.reason, "ordered_exact_name_and_type_match");
  assert.equal(mapped.mappedCount, 2);
  assert.deepEqual(mapped.details.cases[0].steps.map(step => step.sourceLine), [4, 6]);
  assert.equal(mapped.details.cases[0].steps[0].validations[0].status, "failed");
  assert.equal(mapped.details.cases[0].steps[0].response.status_code, 500);
});

test("normalizes uppercase testcase extensions before mapping", () => {
  const source = "config: {}\nteststeps:\n  - name: health\n    request: {}\n";
  const result = mapHttpRunnerSummaryStepsToSource(details([{ name: "health", type: "request" }]), source, ".YAML");
  assert.equal(result.mappedCount, 1);
  assert.equal(result.details.cases[0].steps[0].sourceLine, 3);
});
