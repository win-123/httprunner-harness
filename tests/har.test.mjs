import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { parseHarDocument, filterHarEntries, buildHarTestcase } from "../apps/workbench/src/har.mjs";

const har = { log: { entries: [
  { time: 12, _resourceType: "xhr", request: { method: "GET", url: "https://api.example.com/users?active=1", headers: [{name:"accept",value:"application/json"}] }, response: { status: 200 } },
  { time: 24, _resourceType: "document", request: { method: "POST", url: "https://app.example.com/login", headers: [{name:"content-type",value:"application/json"},{name:"authorization",value:"Bearer sample"}], postData: {mimeType:"application/json",text:'{"user":"demo"}'} }, response: { status: 201 } },
  { request: { method: "GET", url: "file:///tmp/a" }, response: { status: 0 } },
  { request: { method: "GET", url: "not a url" } }
] } };

test("parses HAR request metadata and marks unsupported URLs", () => {
  const entries = parseHarDocument(har);
  assert.equal(entries.length, 4);
  assert.equal(entries[0].domain, "api.example.com");
  assert.equal(entries[0].status, 200);
  assert.equal(entries[2].valid, false);
  assert.equal(entries[3].valid, false);
});

test("filters by domain, method and keyword", () => {
  const entries = parseHarDocument(har);
  assert.deepEqual(filterHarEntries(entries, {domain:"api.example",method:"GET"}).map(x=>x.index), [0]);
  assert.deepEqual(filterHarEntries(entries, {keyword:"login"}).map(x=>x.index), [1]);
});

test("rejects malformed HAR and oversized entry lists", () => {
  assert.throws(() => parseHarDocument({}), /log.entries/);
  assert.throws(() => parseHarDocument({log:{entries:Array(10001).fill({request:{url:"https://x.test"}})}}), /too many/);
});

test("converts only selected requests to JSON and YAML-compatible content", () => {
  const result = buildHarTestcase(har, [1, 1, 0], {format:"yaml"});
  assert.equal(result.count, 2);
  assert.equal(result.filename, "har-imported.yaml");
  const parsed = JSON.parse(result.content);
  assert.equal(parsed.teststeps.length, 2);
  assert.deepEqual(parsed.teststeps[0].request.json, {user:"demo"});
  assert.equal(parsed.teststeps[0].request.headers.authorization, "[REDACTED]");
  assert.equal(parsed.teststeps[1].request.url, har.log.entries[0].request.url);
});

test("supports JSON output and rejects empty or invalid selections", () => {
  const result = buildHarTestcase(har, [0], {format:"json"});
  assert.equal(result.filename, "har-imported.json");
  assert.throws(() => buildHarTestcase(har, []), /Select at least one/);
  assert.throws(() => buildHarTestcase(har, [99]), /index is invalid/);
});

test("Workbench HAR browser script has valid JavaScript syntax", async () => {
  const html = await readFile(new URL("../apps/workbench/web/index.html", import.meta.url), "utf8");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]);
  assert.ok(scripts.length > 0, "expected a Workbench script block");
  for (const script of scripts) new vm.Script(script);
});

test("does not silently discard multipart or binary request bodies", () => {
  const multipart = {log:{entries:[{request:{method:"POST",url:"https://api.example.com/upload",postData:{mimeType:"multipart/form-data",params:[{name:"file",value:"x"}]}}}]}};
  const binary = {log:{entries:[{request:{method:"POST",url:"https://api.example.com/blob",postData:{mimeType:"application/octet-stream",text:"AAECAw=="}}}]}};
  assert.throws(() => buildHarTestcase(multipart, [0]), /multipart\/form-data/);
  assert.throws(() => buildHarTestcase(binary, [0]), /binary body/);
});

test("preserves url-encoded form parameters", () => {
  const form = {log:{entries:[{request:{method:"POST",url:"https://api.example.com/form",postData:{mimeType:"application/x-www-form-urlencoded",params:[{name:"q",value:"hello world"},{name:"tag",value:"one"},{name:"tag",value:"two"}]}}}]}};
  const result = buildHarTestcase(form,[0]);
  assert.equal(result.testcase.teststeps[0].request.data,"q=hello+world&tag=one&tag=two");
});

test("redacts credential headers by default and supports explicit preservation", () => {
  const credentialHar = {log:{entries:[{request:{method:"GET",url:"https://api.example.com/private",headers:[
    {name:"Authorization",value:"Bearer secret"},
    {name:"Cookie",value:"session=secret"},
    {name:"X-API-Key",value:"api-secret"},
    {name:"Accept",value:"application/json"}
  ]}}]}};
  const safe = buildHarTestcase(credentialHar, [0]).testcase.teststeps[0].request.headers;
  assert.equal(safe.Authorization, "[REDACTED]");
  assert.equal(safe.Cookie, "[REDACTED]");
  assert.equal(safe["X-API-Key"], "[REDACTED]");
  assert.equal(safe.Accept, "application/json");
  const preserved = buildHarTestcase(credentialHar, [0], {redactSensitiveHeaders:false}).testcase.teststeps[0].request.headers;
  assert.equal(preserved.Authorization, "Bearer secret");
  assert.equal(preserved.Cookie, "session=secret");
  assert.equal(preserved["X-API-Key"], "api-secret");
});
