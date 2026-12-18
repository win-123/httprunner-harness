import test from "node:test";
import assert from "node:assert/strict";
import { convertKeployTestSuiteYaml, convertKeployYamlToHttpRunnerYaml } from "../src/index.mjs";

const fixture = `---
name: User CRUD
description: Recorded API flow
steps:
  - name: Create user
    method: POST
    url: https://api.example.test/users
    headers:
      Content-Type: application/json
      Authorization: Bearer do-not-export-this
      X-Request-Source: keploy
    body: '{"name":"Alice","email":"alice@example.test"}'
    extract:
      user_id: $.id
    assert:
      - type: status_code
        expected_string: "201"
      - type: json_equal
        key: $.name
        expected_string: '"Alice"'
  - name: Get user
    method: GET
    url: /users/{{user_id}}
    assert:
      - type: status_code
        expected_string: "200"
`;

test("converts Keploy suite steps into HttpRunner testcase structure", () => {
  const result = convertKeployTestSuiteYaml(fixture);
  assert.equal(result.testcases.length, 1);
  const testcase = result.testcases[0];
  assert.equal(testcase.config.name, "Keploy: User CRUD");
  assert.equal(testcase.teststeps.length, 2);
  assert.deepEqual(testcase.teststeps[0].request.body, { name: "Alice", email: "alice@example.test" });
  assert.equal(testcase.teststeps[0].request.method, "POST");
  assert.equal(testcase.teststeps[0].request.headers["X-Request-Source"], "keploy");
  assert.equal("Authorization" in testcase.teststeps[0].request.headers, false);
  assert.deepEqual(testcase.teststeps[0].extract, { user_id: "body.id" });
  assert.deepEqual(testcase.teststeps[0].validate, [
    { check: "status_code", assert: "equals", expect: 201, msg: "Keploy recorded status code" },
    { check: "body.name", assert: "equals", expect: "Alice", msg: "Keploy recorded response value at body.name" },
  ]);
  assert.ok(result.warnings.some(item => item.code === "SENSITIVE_HEADER_OMITTED"));
});

test("converts multiple YAML documents to separate HttpRunner files", () => {
  const result = convertKeployYamlToHttpRunnerYaml(fixture + `---
name: Health check
steps:
  - name: Health
    method: GET
    url: /health
    assert:
      - type: status_code
        expected_string: "200"
`);
  assert.equal(result.files.length, 2);
  assert.equal(result.files[0].fileName, "keploy-001.yaml");
  assert.match(result.files[0].content, /teststeps:/);
  assert.match(result.files[1].content, /Health check/);
});

test("reports unsupported assertions instead of silently dropping them", () => {
  const result = convertKeployTestSuiteYaml(`name: unsupported
steps:
  - name: get
    method: GET
    url: /x
    assert:
      - type: status_code_class
        expected_string: "2xx"
`);
  assert.ok(result.warnings.some(item => item.code === "UNSUPPORTED_ASSERTION"));
  assert.ok(result.warnings.some(item => item.code === "NO_RESPONSE_ASSERTIONS"));
});

test("rejects malformed suites and embedded URL credentials", () => {
  assert.throws(() => convertKeployTestSuiteYaml("name: empty\nsteps: []"), /at least one step/);
  assert.throws(() => convertKeployTestSuiteYaml(`name: credentials
steps:
  - method: GET
    url: https://user:pass@example.test/private
`), /embedded credentials/);
});
