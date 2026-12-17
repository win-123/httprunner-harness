import assert from "node:assert/strict";
import test from "node:test";
import { API_ASSERTION_OPERATORS, buildApiTestStep, parseApiExtract, parseApiValidate } from "../web/api-case-builder.mjs";

test("parses response extraction mappings and rejects invalid variable names or expressions", () => {
  assert.deepEqual(parseApiExtract('{"token":"body.token","user_id":"body.user.id"}'), {
    token: "body.token", user_id: "body.user.id",
  });
  assert.throws(() => parseApiExtract('{"bad-name":"body.id"}'), /变量名/);
  assert.throws(() => parseApiExtract('{"token":""}'), /非空响应表达式/);
  assert.throws(() => parseApiExtract("[]"), /JSON 对象/);
});

test("accepts the pinned HttpRunner v5 assertion catalog and native Validator object schema", () => {
  assert.equal(API_ASSERTION_OPERATORS.length, 37);
  const assertions = [
    { check: "status_code", assert: "eq", expect: 200 },
    { check: "body.message", assert: "contains", expect: "ok", msg: "response message" },
    { check: "body.items", assert: "len_gt", expect: 0 },
    { check: "body.id", assert: "regex_match", expect: "^[0-9]+$" },
  ];
  assert.deepEqual(parseApiValidate(JSON.stringify(assertions)), assertions);
});

test("rejects legacy tuple syntax, unknown assertions, missing fields and extra fields", () => {
  assert.throws(() => parseApiValidate('[{"eq":["status_code",200]}]'), /Validator 对象/);
  assert.throws(() => parseApiValidate('[{"check":"status_code","assert":"not-real","expect":200}]'), /有效的 check/);
  assert.throws(() => parseApiValidate('[{"check":"status_code","assert":"eq"}]'), /expect 字段/);
  assert.throws(() => parseApiValidate('[{"check":"status_code","assert":"eq","expect":200,"oops":true}]'), /未知字段/);
  assert.throws(() => parseApiValidate('{"check":"status_code","assert":"eq","expect":200}'), /JSON 数组/);
});

test("builds native HttpRunner teststeps with optional extract and validate fields", () => {
  const request = { method: "GET", url: "/health" };
  assert.deepEqual(buildApiTestStep({
    name: "health", request,
    extract: { service_status: "body.status" },
    validate: [{ check: "status_code", assert: "eq", expect: 200 }],
  }), {
    name: "health", request,
    extract: { service_status: "body.status" },
    validate: [{ check: "status_code", assert: "eq", expect: 200 }],
  });
  assert.deepEqual(buildApiTestStep({ name: "health", request }), { name: "health", request });
});
