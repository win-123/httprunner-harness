import test from "node:test";
import assert from "node:assert/strict";
import { mapHttpRunnerSummaryStepsToSource } from "../src/testcase-source-locations.mjs";

function details(names) {
  return { cases: [{ name: "sample", steps: names.map(name => ({ name, status: "failed" })) }] };
}

test("maps YAML testcase steps to exact summary order and source coordinates", () => {
  const source = [
    "config:",
    "  name: sample",
    "teststeps:",
    "  - name: login",
    "    request:",
    "      url: /login",
    "  - name: fetch profile",
    "    request:",
    "      url: /profile",
  ].join("\n");
  const result = mapHttpRunnerSummaryStepsToSource(details(["login", "fetch profile"]), source, ".yaml");
  assert.equal(result.mappedCount, 2);
  assert.equal(result.reason, "ordered_exact_name_match");
  assert.deepEqual(result.details.cases[0].steps.map(step => [step.sourceLine, step.sourceColumn]), [[4, 3], [7, 3]]);
});

test("maps JSON testcase steps using YAML parser source marks after strict JSON validation", () => {
  const source = JSON.stringify({
    config: { name: "sample" },
    teststeps: [
      { name: "login", request: { url: "/login" } },
      { name: "fetch profile", request: { url: "/profile" } },
    ],
  }, null, 2);
  const result = mapHttpRunnerSummaryStepsToSource(details(["login", "fetch profile"]), source, ".json");
  assert.equal(result.mappedCount, 2);
  assert.ok(result.details.cases[0].steps[0].sourceLine > 1);
  assert.ok(result.details.cases[0].steps[1].sourceLine > result.details.cases[0].steps[0].sourceLine);
});

test("does not map when summary names or ordering do not exactly match", () => {
  const source = "config: {}\nteststeps:\n  - name: first\n  - name: second\n";
  const original = details(["second", "first"]);
  const result = mapHttpRunnerSummaryStepsToSource(original, source, ".yaml");
  assert.equal(result.mappedCount, 0);
  assert.equal(result.reason, "step_order_or_name_mismatch");
  assert.equal(result.details, original);
});

test("does not map partial summaries, multiple cases, malformed JSON, or mismatched step counts", () => {
  const source = '{"config":{},"teststeps":[{"name":"first"},{"name":"second"}]}';
  assert.equal(mapHttpRunnerSummaryStepsToSource(details(["first"]), source, ".json").reason, "step_count_mismatch");
  assert.equal(mapHttpRunnerSummaryStepsToSource({ cases: [{ steps: [] }, { steps: [] }] }, source, ".json").reason, "unsupported_shape");
  assert.equal(mapHttpRunnerSummaryStepsToSource(details(["first", "second"]), '{"teststeps":[}', ".json").reason, "source_parse_failed");
});

test("preserves native source locations already supplied by HttpRunner", () => {
  const source = "config: {}\nteststeps:\n  - name: first\n";
  const input = details(["first"]);
  input.cases[0].steps[0].sourceLine = 99;
  const result = mapHttpRunnerSummaryStepsToSource(input, source, ".yaml");
  assert.equal(result.mappedCount, 0);
  assert.equal(result.details.cases[0].steps[0].sourceLine, 99);
});
