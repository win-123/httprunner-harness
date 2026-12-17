import assert from "node:assert/strict";
import test from "node:test";
import { buildApiTestStep, parseApiExtract, parseApiValidate } from "../web/api-case-builder.mjs";

test("parses response extraction mappings and rejects invalid variable names or expressions", () => {
  assert.deepEqual(parseApiExtract('{"token":"body.token","user_id":"body.user.id"}'), {
    token: "body.token", user_id: "body.user.id",
  });
  assert.throws(() => parseApiExtract('{"bad-name":"body.id"}'), /变量名/);
  assert.throws(() => parseApiExtract('{"token":""}'), /非空响应表达式/);
  assert.throws(() => parseApiExtract("[]"), /JSON 对象/);
});

test("accepts supported native HttpRunner assertions and rejects unknown or malformed operators", () => {
  const assertions = [{ eq: ["status_code", 200] }, { contains: ["body.message", "ok"] }];
  assert.deepEqual(parseApiValidate(JSON.stringify(assertions)), assertions);
  assert.throws(() => parseApiValidate('[{"equals":["status_code",200]}]'), /不支持的断言操作符/);
  assert.throws(() => parseApiValidate('[{"eq":["status_code"]}]'), /检查表达式, 期望值/);
  assert.throws(() => parseApiValidate('{"eq":["status_code",200]}'), /JSON 数组/);
});

test("builds a native HttpRunner request step with optional extract and validate fields", () => {
  const request = { method: "GET", url: "/health" };
  assert.deepEqual(buildApiTestStep({
    name: "health",
    request,
    extract: { service_status: "body.status" },
    validate: [{ eq: ["status_code", 200] }],
  }), {
    name: "health",
    request,
    extract: { service_status: "body.status" },
    validate: [{ eq: ["status_code", 200] }],
  });
  assert.deepEqual(buildApiTestStep({ name: "health", request }), { name: "health", request });
});
