import { DOMParser } from "@xmldom/xmldom";
import { stringify } from "yaml";

const SENSITIVE_HEADERS = new Set(["authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key", "api-key"]);
const TRANSPORT_HEADERS = new Set(["host", "content-length", "connection", "transfer-encoding"]);
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE"]);

function elements(node, tag) { return Array.from(node?.getElementsByTagName?.(tag) || []); }
function directChildren(node, tag) {
  return Array.from(node?.childNodes || []).filter(child => child.nodeType === 1 && child.tagName === tag);
}
function property(node, tag, name) {
  return elements(node, tag).find(item => item.getAttribute("name") === name)?.getAttribute("value") ?? "";
}
function directProperty(node, tag, name) {
  return directChildren(node, tag).find(item => item.getAttribute("name") === name)?.getAttribute("value") ?? "";
}
function warning(warnings, code, element, message) {
  warnings.push({ code, element: element || null, message });
}
function safeName(value, fallback) {
  return String(value || fallback).replace(/[\r\n]/g, " ").trim().slice(0, 160) || fallback;
}
function normalizeBaseUrl(protocol, domain, port) {
  if (!domain) return "";
  const host = domain.includes(":") && !domain.startsWith("[") ? "[" + domain + "]" : domain;
  const defaultPort = protocol === "https" ? "443" : "80";
  return protocol + "://" + host + (port && port !== defaultPort ? ":" + port : "");
}
function parseHeaders(hashTree, warnings, stepName) {
  const headers = {};
  for (const manager of elements(hashTree, "HeaderManager")) {
    for (const header of elements(manager, "elementProp")) {
      if (header.getAttribute("elementType") !== "Header") continue;
      const name = property(header, "stringProp", "Header.name").trim();
      const value = property(header, "stringProp", "Header.value");
      if (!name) continue;
      if (SENSITIVE_HEADERS.has(name.toLowerCase())) {
        warning(warnings, "SENSITIVE_HEADER_OMITTED", stepName, "Credential-bearing header " + name + " was omitted. Configure it through a secret/environment variable after review.");
      } else if (TRANSPORT_HEADERS.has(name.toLowerCase())) {
        warning(warnings, "TRANSPORT_HEADER_OMITTED", stepName, "Transport-managed header " + name + " was omitted.");
      } else headers[name] = value;
    }
  }
  return headers;
}
function parseArguments(sampler, method, warnings, stepName) {
  const params = {}, bodyParts = [];
  const raw = property(sampler, "boolProp", "HTTPSampler.postBodyRaw") === "true";
  const argumentsNode = elements(sampler, "elementProp").find(node => node.getAttribute("name") === "HTTPsampler.Arguments");
  for (const argument of elements(argumentsNode, "elementProp")) {
    const name = property(argument, "stringProp", "Argument.name");
    const value = property(argument, "stringProp", "Argument.value");
    const metadata = property(argument, "stringProp", "Argument.metadata") || "=";
    const alwaysEncode = property(argument, "boolProp", "HTTPArgument.always_encode") === "true";
    if (raw) { bodyParts.push(value); continue; }
    if (metadata === "=" || alwaysEncode || name) {
      if (Object.hasOwn(params, name)) warning(warnings, "DUPLICATE_QUERY_PARAMETER", stepName, "Repeated parameter " + name + " was collapsed; review the generated request.");
      params[name] = value;
    } else bodyParts.push(value);
  }
  const formBody = !raw && ["POST", "PUT", "PATCH"].includes(method) && Object.keys(params).length > 0;\n  return { params: formBody ? {} : params, form: formBody ? params : undefined, body: raw ? bodyParts.join("") : (bodyParts.length ? bodyParts.join("") : undefined) };
}
function parseAssertions(hashTree, warnings, stepName) {
  const validate = [];
  for (const assertion of elements(hashTree, "ResponseAssertion")) {
    const testType = Number(property(assertion, "intProp", "Asserion.test_type") || 1);
    const strings = elements(assertion, "stringProp").filter(node => node.getAttribute("name") === "Asserion.test_strings").map(node => node.textContent || "");
    const field = property(assertion, "stringProp", "Assertion.test_field") || "Assertion.response_data";
    const check = field.includes("code") ? "status_code" : field.includes("message") ? "headers.\"Content-Type\"" : "body";
    if (![1, 2, 4, 8, 16].includes(testType)) {
      warning(warnings, "UNSUPPORTED_RESPONSE_ASSERTION", stepName, "JMeter ResponseAssertion test type " + testType + " is not mapped.");
      continue;
    }
    for (const expected of strings) {
      if (testType === 8) validate.push({ check, assert: "equals", expect: /^\d+$/.test(expected) && check === "status_code" ? Number(expected) : expected, msg: "Imported from JMeter ResponseAssertion" });
      else if (testType === 2 || testType === 16) validate.push({ check, assert: "contains", expect: expected, msg: "Imported from JMeter ResponseAssertion" });
      else warning(warnings, "UNSUPPORTED_RESPONSE_ASSERTION", stepName, "Regex or negated JMeter ResponseAssertion requires manual review.");
    }
  }
  return validate;
}
function convertSampler(sampler, hashTree, index, warnings) {
  const method = (property(sampler, "stringProp", "HTTPSampler.method") || "GET").toUpperCase();
  if (!HTTP_METHODS.has(method)) {
    warning(warnings, "UNSUPPORTED_HTTP_METHOD", sampler.getAttribute("testname"), "Unsupported HTTP method " + method + "; sampler skipped.");
    return null;
  }
  const protocol = (property(sampler, "stringProp", "HTTPSampler.protocol") || "http").toLowerCase();
  const domain = property(sampler, "stringProp", "HTTPSampler.domain");
  const port = property(sampler, "stringProp", "HTTPSampler.port");
  const path = property(sampler, "stringProp", "HTTPSampler.path") || "/";
  const stepName = safeName(sampler.getAttribute("testname"), "HTTP Request " + index);
  const baseUrl = normalizeBaseUrl(protocol, domain, port);
  const { params, form, body } = parseArguments(sampler, method, warnings, stepName);
  const request = { method, url: path.startsWith("http://") || path.startsWith("https://") ? path : path.startsWith("/") ? path : "/" + path };
  if (Object.keys(params).length) request.params = params;\n  if (form) request.data = form;
  const headers = parseHeaders(hashTree, warnings, stepName);
  if (Object.keys(headers).length) request.headers = headers;
  if (body !== undefined && body !== "") {
    const contentType = Object.entries(headers).find(([key]) => key.toLowerCase() === "content-type")?.[1] || "";
    if (contentType.toLowerCase().includes("application/json")) {
      try { request.body = JSON.parse(body); } catch { request.body = body; warning(warnings, "INVALID_JSON_BODY", stepName, "The request body declares JSON but is not valid JSON; imported as text."); }
    } else request.body = body;
  }
  const step = { name: stepName, request };
  const validate = parseAssertions(hashTree, warnings, stepName);
  if (validate.length) step.validate = validate;
  const extractors = elements(hashTree, "JSONPostProcessor");
  if (extractors.length) {
    const extract = {};
    for (const extractor of extractors) {
      const refs = property(extractor, "stringProp", "JSONPostProcessor.referenceNames").split(";").map(x => x.trim());
      const paths = property(extractor, "stringProp", "JSONPostProcessor.jsonPathExprs").split(";").map(x => x.trim());
      refs.forEach((ref, i) => { if (ref && paths[i]) extract[ref] = "body." + paths[i].replace(/^\$\.?/, "").replace(/\[(\d+)\]/g, ".$1"); });
    }
    if (Object.keys(extract).length) step.extract = extract;
  }
  for (const element of elements(hashTree, "JSR223Sampler")) warning(warnings, "UNSUPPORTED_JSR223", element.getAttribute("testname"), "JSR223 scripts are not executed or translated; rewrite them as explicit HttpRunner steps.");
  return { baseUrl, step };
}

/** Convert JMeter .jmx XML into HttpRunner v5 testcase objects. */
export function convertJMeterJmx(source, { namePrefix = "JMeter" } = {}) {
  if (typeof source !== "string" || !source.trim()) throw new TypeError("JMeter JMX source must be a non-empty XML string.");
  const errors = [];
  const doc = new DOMParser({ errorHandler: { warning: message => errors.push(message), error: message => errors.push(message), fatalError: message => errors.push(message) } }).parseFromString(source, "application/xml");
  if (errors.length || !doc.documentElement || doc.documentElement.tagName !== "jmeterTestPlan") throw new Error("Invalid JMeter JMX XML: " + (errors.join("; ") || "missing jmeterTestPlan root element."));
  const warnings = [];
  const samplers = elements(doc, "HTTPSamplerProxy");
  if (!samplers.length) throw new TypeError("No HTTP Request samplers were found in this JMX file.");
  const steps = [];
  let baseUrl = "";
  samplers.forEach((sampler, index) => {
    let hashTree = sampler.nextSibling;\n  while (hashTree && hashTree.nodeType !== 1) hashTree = hashTree.nextSibling;
    const converted = convertSampler(sampler, hashTree, index + 1, warnings);
    if (!converted) return;
    if (converted.baseUrl) {
      if (!baseUrl) baseUrl = converted.baseUrl;
      else if (baseUrl !== converted.baseUrl) {
        converted.step.request.url = converted.baseUrl + converted.step.request.url;
        warning(warnings, "MULTIPLE_BASE_URLS", converted.step.name, "Multiple JMeter hosts were found; this request was converted to an absolute URL.");
      }
    }
    steps.push(converted.step);
  });
  for (const tag of ["ThreadGroup", "LoopController", "ConstantTimer", "UniformRandomTimer", "CSVDataSet", "IfController", "WhileController", "TransactionController", "OnceOnlyController", "ThroughputController"]) {
    const count = elements(doc, tag).length;
    if (count) warning(warnings, "LOAD_OR_CONTROL_SEMANTICS_NOT_IMPORTED", tag, count + " " + tag + " element(s) were not mapped to HttpRunner execution semantics. Thread count, loops, timers, controllers and CSV data require manual redesign.");
  }
  if (!steps.length) throw new TypeError("No supported HTTP Request samplers could be converted.");
  const testcase = { config: { name: safeName(namePrefix + ": " + (doc.getElementsByTagName("TestPlan")[0]?.getAttribute("testname") || "Imported plan")) }, teststeps: steps };
  if (baseUrl) testcase.config.base_url = baseUrl;
  return { testcases: [testcase], warnings, sourceFormat: "jmeter-jmx", coverage: { httpSamplers: steps.length, totalHttpSamplers: samplers.length } };
}
export function serializeJMeterConversion(result, format = "yaml") {
  if (!result || !Array.isArray(result.testcases) || !result.testcases.length) throw new TypeError("A JMeter conversion result with testcases is required.");
  if (format === "json") return JSON.stringify(result.testcases.length === 1 ? result.testcases[0] : result.testcases, null, 2) + "\n";
  if (format !== "yaml") throw new TypeError("Output format must be yaml or json.");
  return result.testcases.map(testcase => stringify(testcase, { lineWidth: 0 })).join("\n---\n");
}
export function convertJMeterJmxToFiles(source, options) {
  const result = convertJMeterJmx(source, options);
  return { ...result, files: [{ fileName: "jmeter-import.yaml", content: serializeJMeterConversion(result, "yaml") }, { fileName: "jmeter-import.json", content: serializeJMeterConversion(result, "json") }] };
}
