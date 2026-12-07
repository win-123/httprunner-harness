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
