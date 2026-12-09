import test from "node:test";
import assert from "node:assert/strict";
import { normalizeHttpRunnerRecord, parseHttpRunnerOutput } from "../src/index.mjs";

test("normalizes HTTP request and response records without dropping raw fields", () => {
  const item = normalizeHttpRunnerRecord({ type: "http", request: { method: "GET", url: "https://example.test" }, response: { status_code: 200, body: "ok" } });
  assert.equal(item.kind, "http");
  assert.equal(item.request.method, "GET");
  assert.equal(item.response.statusCode, 200);
  assert.ok(item.raw);
});
test("normalizes assertion outcomes and extracted variables", () => {
  const item = normalizeHttpRunnerRecord({ type: "step", success: false, assertions: [{ name: "status", passed: false, expected: 200, actual: 500 }], extracted: { token: "abc" } });
  assert.equal(item.status, "failed");
  assert.equal(item.assertions[0].status, "failed");
  assert.equal(item.assertions[0].expected, 200);
  assert.deepEqual(item.extracted, { token: "abc" });
});
test("parses JSON-lines output and retains plain text diagnostics", () => {
  const result = parseHttpRunnerOutput('{"type":"assertion","success":true}\nnot-json diagnostic\n{"type":"summary","failures":1}');
  assert.equal(result.records.length, 2);
  assert.equal(result.unparsed[0].message, "not-json diagnostic");
  assert.equal(result.totals.records, 2);
});
test("rejects non-string output", () => {
  assert.throws(() => parseHttpRunnerOutput({}), /must be a string/);
});

import { parseHttpRunnerSummary } from "../src/index.mjs";

test("parses HttpRunner v5 summary.json testcase and step schema", () => {
  const summary = parseHttpRunnerSummary({
    success: false,
    stat: { testcases: { total: 1, success: 0, fail: 1 }, teststeps: { total: 2, successes: 1, failures: 1, actions: { request: 2 } } },
    time: { start_at: "2026-12-07T00:00:00Z", duration: 1.25 },
    platform: { httprunner_version: "5.0.0", platform: "darwin-arm64" },
    details: [{
      name: "login", success: false,
      in_out: { config_vars: { host: "https://example.test" }, export_vars: { token: "secret-value" } },
      records: [
        { name: "GET login", step_type: "request", success: true, elapsed_ms: 120, start_time: 1000, content_size: 42, export_vars: { id: 1 } },
        { name: "assert token", step_type: "request", success: false, elapsed_ms: 80, data: { req_resps: { request: { method: "GET", url: "https://example.test" }, response: { status_code: 500 } }, validators: [{ check: "status_code", assert: "equals", expect: 200, msg: "status should be 200", check_value: 500, check_result: "assertion failed" }] }, actions: [{ method: "tap_xy", params: { x: 10, y: 20 }, options: { platform: "android" }, elapsed_ms: 70, error: "HTTP 500" }], attachments: { error: "assert failed" } }
      ]
    }]
  });
  assert.equal(summary.status, "failed");
  assert.equal(summary.durationMs, 1250);
  assert.equal(summary.totals.testcases.failed, 1);
  assert.equal(summary.totals.teststeps.failed, 1);
  assert.equal(summary.cases[0].steps[0].durationMs, 120);
  assert.deepEqual(summary.cases[0].steps[0].extracted, { id: 1 });
  assert.deepEqual(summary.cases[0].exportVars, { token: "secret-value" });
  assert.equal(summary.cases[0].steps[1].response.status_code, 500);
  assert.equal(summary.cases[0].steps[1].request.method, "GET");
  assert.equal(summary.cases[0].steps[1].validations[0].checkValue, 500);
  assert.equal(summary.cases[0].steps[1].validations[0].check, "status_code");
  assert.equal(summary.cases[0].steps[1].validations[0].assertion, "equals");
  assert.equal(summary.cases[0].steps[1].validations[0].expected, 200);
  assert.equal(summary.cases[0].steps[1].validations[0].message, "status should be 200");
  assert.equal(summary.cases[0].steps[1].validations[0].status, "failed");
  assert.equal(summary.cases[0].steps[1].actions[0].name, "tap_xy");
  assert.deepEqual(summary.cases[0].steps[1].actions[0].params, { x: 10, y: 20 });
  assert.deepEqual(summary.cases[0].steps[1].actions[0].options, { platform: "android" });
  assert.equal(summary.cases[0].steps[1].actions[0].durationMs, 70);
  assert.deepEqual(summary.totals.teststeps.actions, { request: 2 });
});

test("maps passing native validators and preserves action payloads", () => {
  const summary = parseHttpRunnerSummary({
    details: [{
      name: "health check",
      success: true,
      time: { start_at: "2026-12-07T00:00:00Z", duration: 0.5 },
      records: [{
        name: "GET health",
        step_type: "request",
        success: true,
        data: { validators: [{ check: "status_code", assert: "equals", expect: 200, msg: "healthy", check_value: 200, check_result: "pass" }] },
        actions: [{ method: "tap_xy", params: { x: 0.5, y: 0.5 }, options: { platform: "browser", serial: "browser-1" } }]
      }]
    }]
  });
  const step = summary.cases[0].steps[0];
  assert.equal(summary.cases[0].startedAt, "2026-12-07T00:00:00Z");
  assert.equal(step.validations[0].status, "passed");
  assert.equal(step.validations[0].expected, 200);
  assert.equal(step.actions[0].name, "tap_xy");
  assert.deepEqual(step.actions[0].params, { x: 0.5, y: 0.5 });
  assert.deepEqual(step.actions[0].options, { platform: "browser", serial: "browser-1" });
});

test("rejects invalid HttpRunner summary shapes", () => {
  assert.throws(() => parseHttpRunnerSummary("not-json"), SyntaxError);
  assert.throws(() => parseHttpRunnerSummary([]), /JSON object/);
});
