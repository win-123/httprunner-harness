import test from "node:test";
import assert from "node:assert/strict";
import { convertJMeterJmx, convertJMeterJmxToFiles, serializeJMeterConversion } from "../src/index.mjs";

const fixture = `<?xml version="1.0" encoding="UTF-8"?>
<jmeterTestPlan version="1.2"><hashTree><TestPlan testname="API regression plan"/><hashTree>
<ThreadGroup testname="Users"><hashTree>
<HTTPSamplerProxy testname="Create user"><stringProp name="HTTPSampler.domain">api.example.test</stringProp><stringProp name="HTTPSampler.protocol">https</stringProp><stringProp name="HTTPSampler.path">/users</stringProp><stringProp name="HTTPSampler.method">POST</stringProp><boolProp name="HTTPSampler.postBodyRaw">true</boolProp><elementProp name="HTTPsampler.Arguments"><collectionProp name="Arguments.arguments"><elementProp name=""><stringProp name="Argument.value">{&quot;name&quot;:&quot;Alice&quot;}</stringProp></elementProp></collectionProp></elementProp></HTTPSamplerProxy><hashTree>
<HeaderManager><collectionProp name="HeaderManager.headers"><elementProp name="Authorization" elementType="Header"><stringProp name="Header.name">Authorization</stringProp><stringProp name="Header.value">Bearer secret</stringProp></elementProp><elementProp name="Content-Type" elementType="Header"><stringProp name="Header.name">Content-Type</stringProp><stringProp name="Header.value">application/json</stringProp></elementProp></collectionProp></HeaderManager>
<ResponseAssertion><intProp name="Asserion.test_type">8</intProp><stringProp name="Assertion.test_field">Assertion.response_code</stringProp><collectionProp name="Asserion.test_strings"><stringProp name="">201</stringProp></collectionProp></ResponseAssertion>
</hashTree></hashTree></hashTree></hashTree></jmeterTestPlan>`;

test("converts JMeter HTTP sampler and reports credentials and load semantics", () => {
  const result = convertJMeterJmx(fixture);
  assert.equal(result.testcases.length, 1);
  assert.equal(result.testcases[0].config.base_url, "https://api.example.test");
  const step = result.testcases[0].teststeps[0];
  assert.equal(step.request.method, "POST");
  assert.deepEqual(step.request.body, { name: "Alice" });
  assert.equal(step.request.headers["Content-Type"], "application/json");
  assert.equal("Authorization" in step.request.headers, false);
  assert.deepEqual(step.validate, [{ check: "status_code", assert: "equals", expect: 201, msg: "Imported from JMeter ResponseAssertion" }]);
  assert.ok(result.warnings.some(item => item.code === "SENSITIVE_HEADER_OMITTED"));
  assert.ok(result.warnings.some(item => item.code === "LOAD_OR_CONTROL_SEMANTICS_NOT_IMPORTED"));
});

test("exports both HttpRunner YAML and JSON and reports unsupported JMX", () => {
  const result = convertJMeterJmxToFiles(fixture);
  assert.equal(result.files.length, 2);
  assert.match(result.files[0].content, /teststeps:/);
  assert.match(result.files[1].content, /"teststeps"/);
  assert.throws(() => convertJMeterJmx("<broken"), /Invalid JMeter JMX XML/);
  assert.throws(() => convertJMeterJmx("<jmeterTestPlan/>"), /No HTTP Request samplers/);
  assert.throws(() => serializeJMeterConversion(result, "xml"), /yaml or json/);
});
