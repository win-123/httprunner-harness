import { parseAllDocuments, stringify } from "yaml";

const SENSITIVE_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "api-key",
]);
const TRANSPORT_HEADERS = new Set(["host", "content-length", "connection", "transfer-encoding", "proxy-connection"]);

function asObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(label + " must be an object.");
  }
  return value;
}

function normalizeHeaders(headers, warnings, stepName) {
  if (headers == null) return undefined;
  asObject(headers, "Step headers");
  const result = {};
  for (const [name, value] of Object.entries(headers)) {
    if (TRANSPORT_HEADERS.has(name.toLowerCase())) {
      warnings.push({
        code: "TRANSPORT_HEADER_OMITTED",
        step: stepName,
        field: name,
        message: "A transport-managed header was omitted so HttpRunner can calculate it for the generated request.",
      });
      continue;
    }
    if (SENSITIVE_HEADERS.has(name.toLowerCase())) {
      warnings.push({
        code: "SENSITIVE_HEADER_OMITTED",
        step: stepName,
        field: name,
        message: "A credential-bearing header was omitted. Configure it through the HttpRunner secret/environment mechanism before execution.",
      });
      continue;
    }
    result[name] = value;
  }
  return Object.keys(result).length ? result : undefined;
}

function parseExpected(value) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  try { return JSON.parse(trimmed); } catch { return value; }
}

function responsePathToHttpRunner(path) {
  if (typeof path !== "string" || !path.trim()) return null;
  const normalized = path.trim().replace(/^\$\.?/, "");
  if (!normalized) return "body";
  return "body." + normalized.replace(/\[(\d+)\]/g, ".$1");
}

function convertAssertion(assertion, stepName, warnings) {
  asObject(assertion, "Keploy assertion");
  const type = String(assertion.type || "").toLowerCase();
  const expected = parseExpected(assertion.expected_string ?? assertion.expected);
  if (type === "status_code") {
    const value = typeof expected === "string" && /^\d+$/.test(expected) ? Number(expected) : expected;
    return makeValidator("status_code", value, "Keploy recorded status code");
  }
  if (type === "json_equal" || type === "json_path") {
    const path = responsePathToHttpRunner(assertion.key || assertion.path);
    if (!path) {
      warnings.push({ code: "UNSUPPORTED_ASSERTION", step: stepName, assertion: type, message: "JSON assertion has no supported response path." });
      return null;
    }
    return makeValidator(path, expected, "Keploy recorded response value at " + path);
  }
  if (type === "header_equal") {
    const header = assertion.key || assertion.field;
    if (!header) return null;
    const check = "headers." + JSON.stringify(String(header));
    return { check, assert: "equals", expect: expected, msg: "Keploy recorded response header " + header };
  }
  warnings.push({
    code: "UNSUPPORTED_ASSERTION",
    step: stepName,
    assertion: type || "unknown",
    message: "This Keploy assertion is not mapped yet; review and add an equivalent HttpRunner validator.",
  });
  return null;
}

function convertResponseAssertions(step, stepName, warnings) {
  const assertions = [];
  if (Array.isArray(step.assert)) {
    for (const assertion of step.assert) {
      const converted = convertAssertion(assertion, stepName, warnings);
      if (converted) assertions.push(converted);
    }
  }
  const response = step.resp || step.response;
  if (response && typeof response === "object") {
    const status = response.status ?? response.status_code;
    if (status != null && !assertions.some(item => item.check === "status_code")) {
      assertions.unshift(makeValidator("status_code", Number(status), "Keploy recorded response status"));
    }
  }
  return assertions.length ? assertions : undefined;
}

function normalizeRequestBody(step, request) {
  if (step.body === undefined || step.body === null || step.body === "") return;
  const contentType = Object.entries(request.headers || {})
    .find(([name]) => name.toLowerCase() === "content-type")?.[1] || "";
  if (String(contentType).toLowerCase().includes("application/json")) {
    if (typeof step.body === "string") {
      try { request.body = JSON.parse(step.body); return; } catch {}
    } else {
      request.body = step.body;
      return;
    }
  }
  request.body = typeof step.body === "string" ? step.body : step.body;
}

function normalizeExtract(extract, stepName, warnings) {
  if (extract == null) return undefined;
  asObject(extract, "Keploy extract");
  const normalized = {};
  for (const [name, expression] of Object.entries(extract)) {
    if (typeof expression !== "string") {
      warnings.push({ code: "UNSUPPORTED_EXTRACT", step: stepName, field: name, message: "Extraction expressions must be strings." });
      continue;
    }
    normalized[name] = expression.startsWith("$.")
      ? "body." + expression.slice(2)
      : expression;
  }
  return Object.keys(normalized).length ? normalized : undefined;
}

function convertStep(step, index, warnings) {
  asObject(step, "Keploy step " + (index + 1));
  const method = String(step.method || "GET").toUpperCase();
  if (!/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE)$/.test(method)) {
    throw new TypeError("Unsupported HTTP method in Keploy step " + (index + 1) + ": " + method);
  }
  const url = step.url || step.endpoint;
  if (typeof url !== "string" || !url.trim()) {
    throw new TypeError("Keploy step " + (index + 1) + " is missing url.");
  }
  if (/^https?:\/\//i.test(url)) {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) throw new TypeError("URLs containing embedded credentials cannot be imported.");
  }
  const name = String(step.name || ("Step " + (index + 1)));
  const request = { method, url };
  const headers = normalizeHeaders(step.headers, warnings, name);
  if (headers) request.headers = headers;
  normalizeRequestBody(step, request);
  const converted = { name, request };
  const extract = normalizeExtract(step.extract, name, warnings);
  if (extract) converted.extract = extract;
  if (step.params != null) {
    asObject(step.params, "Keploy query params");
    request.params = step.params;
  }
  if (step.cookies && Object.keys(step.cookies).length) {
    warnings.push({ code: "SENSITIVE_COOKIES_OMITTED", step: name, fields: Object.keys(step.cookies), message: "Recorded cookies were omitted because they may contain session credentials. Configure required cookies through the secret mechanism after review." });
  }
  const validate = convertResponseAssertions(step, name, warnings);
  if (validate) converted.validate = validate;
  if (!validate) {
    warnings.push({
      code: "NO_RESPONSE_ASSERTIONS",
      step: name,
      message: "No supported response assertion was available. Add validators before relying on this testcase for regression detection.",
    });
  }
  return converted;
}

function makeValidator(check, expect, message) {
  return { check, assert: "equals", expect, msg: message };
}

function noisePathToHttpRunner(path) {
  if (path.startsWith("header.")) return "headers." + JSON.stringify(path.slice(7));
  return path;
}

function addRecordedBodyValidators(value, path, noisePaths, validators, stepName) {
  if (noisePaths.some(noise => path === noise || path.startsWith(noise + "."))) return;
  if (Array.isArray(value)) {
    if (!noisePaths.some(noise => noise.startsWith(path + "."))) {
      validators.push(makeValidator(path, value, "Keploy recorded response body " + path));
      return;
    }
    value.forEach((item, index) => addRecordedBodyValidators(item, path + "." + index, noisePaths, validators, stepName));
    return;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    if (!entries.length) {
      validators.push(makeValidator(path, value, "Keploy recorded response body " + path));
      return;
    }
    for (const [key, child] of entries) {
      addRecordedBodyValidators(child, path + "." + key, noisePaths, validators, stepName);
    }
    return;
  }
  validators.push(makeValidator(path, value, "Keploy recorded response body " + path));
}

function convertRecordedHttpDocument(document, warnings) {
  const spec = asObject(document.spec, "Keploy HTTP recording spec");
  const recordedRequest = asObject(spec.req, "Keploy recorded request");
  const recordedResponse = asObject(spec.resp, "Keploy recorded response");
  const name = String(document.name || "Recorded HTTP request");
  const request = {
    method: String(recordedRequest.method || "GET").toUpperCase(),
    url: recordedRequest.url,
  };
  if (!/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE)$/.test(request.method)) {
    throw new TypeError("Unsupported HTTP method in Keploy recording: " + request.method);
  }
  if (typeof request.url !== "string" || !request.url.trim()) {
    throw new TypeError("Keploy HTTP recording " + name + " has no request URL.");
  }
  if (/^https?:\/\//i.test(request.url)) {
    const parsed = new URL(request.url);
    if (parsed.username || parsed.password) throw new TypeError("URLs containing embedded credentials cannot be imported.");
  }
  const headers = normalizeHeaders(recordedRequest.header, warnings, name);
  if (headers) request.headers = headers;
  normalizeRequestBody({ body: recordedRequest.body }, request);

  const noise = spec.assertions?.noise && typeof spec.assertions.noise === "object"
    ? spec.assertions.noise
    : {};
  const noisePaths = Object.keys(noise).map(noisePathToHttpRunner);
  const validators = [];
  if (recordedResponse.status_code != null) {
    validators.push(makeValidator("status_code", Number(recordedResponse.status_code), "Keploy recorded response status"));
  }
  for (const [header, value] of Object.entries(recordedResponse.header || {})) {
    const check = "headers." + JSON.stringify(header);
    if (noisePaths.includes(check) || SENSITIVE_HEADERS.has(header.toLowerCase())) continue;
    if (["content-length", "connection", "transfer-encoding", "date", "server"].includes(header.toLowerCase())) continue;
    validators.push(makeValidator(check, value, "Keploy recorded response header " + header));
  }
  if (recordedResponse.body !== undefined && recordedResponse.body !== null && recordedResponse.body !== "") {
    if (typeof recordedResponse.body === "string") {
      try {
        const parsed = JSON.parse(recordedResponse.body);
        addRecordedBodyValidators(parsed, "body", noisePaths, validators, name);
      } catch {
        if (!noisePaths.includes("body")) validators.push(makeValidator("body", recordedResponse.body, "Keploy recorded response body"));
      }
    } else {
      addRecordedBodyValidators(recordedResponse.body, "body", noisePaths, validators, name);
    }
  }
  if (!validators.length) {
    warnings.push({
      code: "NO_RESPONSE_ASSERTIONS",
      step: name,
      message: "The Keploy recording produced no stable response validators after noise and sensitive-field filtering.",
    });
  }
  if (Array.isArray(spec.objects) && spec.objects.length) {
    warnings.push({
      code: "DEPENDENCY_MOCKS_NOT_IMPORTED",
      step: name,
      count: spec.objects.length,
      message: "Keploy dependency objects/mocks are not translated into HttpRunner fixtures and were not imported.",
    });
  }
  return {
    config: { name: "Keploy: " + name },
    teststeps: [{ name, request, validate: validators.length ? validators : undefined }],
  };
}

/**
 * Convert Keploy API test-suite YAML documents into HttpRunner v5 testcase objects.
 * This intentionally targets Keploy's documented test-suite format (name/steps/
 * method/url/headers/body/assert), not its internal mocks or secret files.
 */
export function convertKeployTestSuiteYaml(source, { namePrefix = "Keploy" } = {}) {
  if (typeof source !== "string" || !source.trim()) throw new TypeError("Keploy YAML source must be a non-empty string.");
  const documents = parseAllDocuments(source, { prettyErrors: false });
  const testcases = [];
  const warnings = [];
  for (let documentIndex = 0; documentIndex < documents.length; documentIndex++) {
    const document = documents[documentIndex];
    if (document.errors.length) throw new Error("Invalid Keploy YAML: " + document.errors.map(error => error.message).join("; "));
    if (document.contents == null) continue;
    const suite = asObject(document.toJSON(), "Keploy document");
    if (String(suite.kind || "").toLowerCase() === "http") {
      testcases.push(convertRecordedHttpDocument(suite, warnings));
      continue;
    }
    if (suite.kind && String(suite.kind).toLowerCase() !== "http") {
      warnings.push({
        code: "UNSUPPORTED_KEPLOY_KIND",
        kind: suite.kind,
        name: suite.name || null,
        message: "Only Keploy HTTP recordings are converted. gRPC and other protocol recordings are not imported.",
      });
      continue;
    }
    if (!Array.isArray(suite.steps) || suite.steps.length === 0) {
      throw new TypeError("Keploy suite " + (suite.name || documentIndex + 1) + " must contain at least one step.");
    }
    const suiteName = String(suite.name || (namePrefix + " " + (documentIndex + 1)));
    const testcase = {
      config: { name: namePrefix + ": " + suiteName },
      teststeps: suite.steps.map((step, index) => convertStep(step, index, warnings)),
    };
    if (suite.base_url) testcase.config.base_url = suite.base_url;
    testcases.push(testcase);
  }
  if (!testcases.length) throw new TypeError("No supported Keploy HTTP recordings or API test suites were found in the YAML input.");
  return { testcases, warnings, sourceFormat: "keploy-http-recording-and-test-suite-yaml" };
}

export function serializeHttpRunnerTestcase(testcase) {
  asObject(testcase, "HttpRunner testcase");
  if (!testcase.config || !Array.isArray(testcase.teststeps)) throw new TypeError("A converted HttpRunner testcase is required.");
  return stringify(testcase, { lineWidth: 0 });
}

export function convertKeployYamlToHttpRunnerYaml(source, options) {
  const result = convertKeployTestSuiteYaml(source, options);
  return {
    ...result,
    files: result.testcases.map((testcase, index) => ({
      fileName: "keploy-" + String(index + 1).padStart(3, "0") + ".yaml",
      content: serializeHttpRunnerTestcase(testcase),
    })),
  };
}
