import test from "node:test";
import assert from "node:assert/strict";
import { inspectTestcaseSourceSteps } from "./testcase-source-locator.mjs";

test("selects only request-like steps that HttpRunner writes to summary records", () => {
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
    "  - name: transaction marker",
    "    transaction:",
    "      name: flow",
    "      type: start",
    "  - name: rendezvous marker",
    "    rendezvous:",
    "      number: 1",
    "",
  ].join("\n");
  const result = inspectTestcaseSourceSteps(source, ".yaml");
  assert.equal(result.valid, true);
  assert.equal(result.supported, true);
  assert.equal(result.reason, null);
  assert.deepEqual(result.steps.map(step => step.kind), ["request", "api"]);
  assert.deepEqual(result.steps.map(step => step.line), [4, 8]);
  assert.deepEqual(result.steps.map(step => step.index), [0, 1]);
  assert.deepEqual(result.steps.every(step => step.recordCandidate), true);
});

test("uses the same source-coordinate parser for strict JSON testcase files", () => {
  const source = JSON.stringify({
    config: { name: "json" },
    teststeps: [
      { name: "health", request: { method: "GET", url: "/health" } },
      { name: "wait", think_time: 0.1 },
      { name: "shared API", api: "api/health.json" },
    ],
  }, null, 2);
  const result = inspectTestcaseSourceSteps(source, ".json");
  assert.equal(result.valid, true);
  assert.equal(result.supported, true);
  assert.deepEqual(result.steps.map(step => step.kind), ["request", "api"]);
  assert.deepEqual(result.steps.map(step => step.line), [6, 17]);
});

test("ignores non-record coordination steps even when they have no display name", () => {
  const result = inspectTestcaseSourceSteps(
    "config: {}\\nteststeps:\\n  - name: health\\n    request: {}\\n  - think_time: 0.1\\n  - transaction: {name: flow, type: start}\\n  - rendezvous: {number: 1}\\n",
    ".yaml",
  );
  assert.equal(result.supported, true);
  assert.deepEqual(result.steps.map(step => step.name), ["health"]);
});

test("accepts an empty YAML mapping as an object but not as a testcase with steps", () => {
  const result = inspectTestcaseSourceSteps("{}\n", ".yaml");
  assert.equal(result.valid, true);
  assert.equal(result.supported, true);
  assert.deepEqual(result.steps, []);
});

test("fails closed for nested testcase steps because their records may be expanded", () => {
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
