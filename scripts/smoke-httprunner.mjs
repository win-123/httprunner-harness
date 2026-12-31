import http from "node:http";
import { spawn } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildHarTestcase } from "../apps/workbench/src/har.mjs";

const executable = process.argv[2];
if (!executable) throw new Error("Usage: node scripts/smoke-httprunner.mjs <hrp-binary>");
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workbenchEntry = path.join(repoRoot, "apps/workbench/src/server.mjs");
const workspace = await mkdtemp(path.join(os.tmpdir(), "httprunner-workbench-smoke-"));

const requestPaths = [];
let app;
let appOutput = "";
const apiServer = http.createServer((req, res) => {
  // hrp normalizes request paths with a trailing slash; compare normalized
  // paths so the smoke fixture verifies the request rather than rejecting it.
  const requestPath = (req.url || "/").replace(/\/$/, "");
  const expectedPaths = ["/health-yaml", "/health-json", "/har-get", "/har-json", "/har-form", "/variables", "/echo"];
  if (!expectedPaths.includes(requestPath)) {
    res.writeHead(404, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: "not found" }));
  }
  requestPaths.push(requestPath);
  res.writeHead(200, { "content-type": "application/json" });
  if (requestPath === "/variables") {
    return res.end(JSON.stringify({ account: "qa", token: "token-from-response", headers: req.headers }));
  }
  if (requestPath === "/echo") {
    return res.end(JSON.stringify({ headers: req.headers }));
  }
  res.end(JSON.stringify({ status: "ok" }));
});

const proxyRequests = [];
const proxyServer = http.createServer((req, res) => {
  let target;
  try {
    target = new URL(req.url);
  } catch {
    res.writeHead(400);
    return res.end("Invalid proxy request URL");
  }
  if (target.protocol !== "http:") {
    res.writeHead(400);
    return res.end("Smoke proxy supports HTTP targets only");
  }
  proxyRequests.push(`${req.method} ${target.pathname}`);
  const upstream = http.request(target, {
    method: req.method,
    headers: { ...req.headers, host: target.host }
  }, upstreamResponse => {
    res.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
    upstreamResponse.pipe(res);
  });
  upstream.on("error", error => {
    if (!res.headersSent) res.writeHead(502);
    res.end(error.message);
  });
  req.pipe(upstream);
});

async function reservePort() {
  const probe = http.createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function waitForWorkbench(url) {
  const deadline = Date.now() + 30000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return await response.json();
      lastError = new Error(`Workbench returned HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Workbench did not become ready: ${lastError?.message || "timeout"}\n${appOutput}`);
}

async function runThroughWorkbench(baseURL, testcase, environmentProfile, runOptions = {}) {
  const started = await fetch(`${baseURL}/api/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      testcase,
      environmentProfile: environmentProfile ?? "default",
      genHtmlReport: true,
      saveTests: true,
      continueOnFailure: false,
      httpStat: false,
      ...runOptions
    })
  });
  const payload = await started.json();
  if (!started.ok) throw new Error(`Workbench rejected ${testcase}: ${payload.error || started.status}`);

  const stream = await fetch(`${baseURL}/api/runs/${payload.id}/events`);
  if (!stream.ok || !stream.body) throw new Error(`Cannot subscribe to ${testcase} run events`);
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events = [];
  let completed = false;
  const timeout = setTimeout(() => reader.cancel("timeout").catch(() => {}), 45000);
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
    buffer += decoder.decode(next.value, { stream: true });
    let boundary;
    while ((boundary = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const line = frame.split("\n").find(value => value.startsWith("data: "));
      if (!line) continue;
      const event = JSON.parse(line.slice(6));
      events.push(event);
      if (event.type === "complete") {
        await reader.cancel();
        if (event.status !== "succeeded" || event.exitCode !== 0) {
          const logs = events.filter(item => item.type === "log").map(item => item.text).join("");
          throw new Error(`Workbench run failed for ${testcase}: ${event.status} / ${event.exitCode}\n${logs}\n${appOutput}`);
        }
        const logs = events.filter(item => item.type === "log").map(item => item.text).join("");
        if (logs.includes("save JSON case failed") || logs.includes("unsupported type: map[interface {}]interface {}")) {
          throw new Error(`YAML/JSON result serialization warning for ${testcase}:\\n${logs}`);
        }
        if (!logs.includes("summary saved successfully") || !logs.includes("HTML report generated successfully")) {
          throw new Error(`Expected JSON summary and HTML report generation for ${testcase}:\\n${logs}`);
        }
        console.log(`PASS Workbench executed ${testcase}; JSON summary and HTML report generated`);
        completed = true;
        break;
      }
    }
    }
  } finally {
    clearTimeout(timeout);
    await reader.cancel().catch(() => {});
  }
  if (completed) return;
  const logs = events.filter(item => item.type === "log").map(item => item.text).join("");
  throw new Error(`Workbench stream ended before completion for ${testcase}\n${logs}\n${appOutput}`);
}

try {
  await new Promise((resolve, reject) => {
    apiServer.once("error", reject);
    apiServer.listen(0, "127.0.0.1", resolve);
  });
  const apiPort = apiServer.address().port;
  const baseURL = `http://127.0.0.1:${apiPort}`;
  await new Promise((resolve, reject) => {
    proxyServer.once("error", reject);
    proxyServer.listen(0, "127.0.0.1", resolve);
  });
  const proxyURL = `http://127.0.0.1:${proxyServer.address().port}`;
  const yaml = `config:
  name: local API YAML smoke
  base_url: ${baseURL}
  variables:
    nested_payload:
      nested:
        value: yaml-v3
teststeps:
  - name: health endpoint
    request:
      method: GET
      url: ${baseURL}/health-yaml
    validate:
      - check: status_code
        assert: equals
        expect: 200
      - check: body.status
        assert: equals
        expect: ok
`;
  const json = {
    config: { name: "local API JSON smoke", base_url: baseURL },
    teststeps: [{
      name: "health endpoint",
      request: { method: "GET", url: "/health-json" },
      validate: [
        { check: "status_code", assert: "equals", expect: 200 },
        { check: "body.status", assert: "equals", expect: "ok" }
      ]
    }]
  };
  const variablesYaml = `config:
  name: variables and extraction acceptance
  base_url: ${baseURL}
  variables:
    env_token: configured-token
    env_label: qa
teststeps:
  - name: read API token and verify step variable
    variables:
      step_only: step-value
    request:
      method: GET
      url: /variables
      headers:
        XStepValue: $step_only
    extract:
      session_token: body.token
    validate:
      - check: body.account
        assert: equals
        expect: qa
      - check: body.headers.xstepvalue
        assert: equals
        expect: step-value
  - name: reuse config and extracted variables in next step
    request:
      method: GET
      url: /echo
      headers:
        XConfigToken: $env_token
        XConfigEnv: $env_label
        XSessionToken: $session_token
    validate:
      - check: body.headers.xconfigtoken
        assert: equals
        expect: configured-token
      - check: body.headers.xconfigenv
        assert: equals
        expect: qa
      - check: body.headers.xsessiontoken
        assert: equals
        expect: token-from-response
`;
  await writeFile(path.join(workspace, "smoke.yaml"), yaml);
  await writeFile(path.join(workspace, "smoke.json"), JSON.stringify(json, null, 2));
  await writeFile(path.join(workspace, "variables.yaml"), variablesYaml);
  await writeFile(path.join(workspace, "parameters.yaml"), `config:
  name: runtime parameter smoke
  base_url: ${baseURL}
teststeps:
  - name: request with runtime flags
    request:
      method: GET
      url: /health-yaml
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  await writeFile(path.join(workspace, ".env.test"), `base_url=${baseURL}
env_token=profile-token
env_label=profile-test
`);
  const environmentYaml = `config:
  name: environment profile and precedence acceptance
  base_url: http://127.0.0.1:1
  environs:
    base_url: http://127.0.0.1:2
    env_token: environs-token
    env_label: environs-label
  variables:
    env_token: config-token
    env_label: config-label
teststeps:
  - name: verify selected profile overrides config and environs
    request:
      method: GET
      url: /echo
      headers:
        XProfileToken: $env_token
        XProfileLabel: $env_label
    validate:
      - check: body.headers.xprofiletoken
        assert: equals
        expect: profile-token
      - check: body.headers.xprofilelabel
        assert: equals
        expect: profile-test
`;
  await writeFile(path.join(workspace, "environment.yaml"), environmentYaml);

  const appResources = path.join(workspace, "app-resources");
  const runtimeDir = path.join(appResources, "runtime", `${process.platform}-${process.arch}`);
  await mkdir(runtimeDir, { recursive: true });
  const sourceRuntimeDir = path.dirname(executable);
  const runtimeFiles = await readdir(sourceRuntimeDir);
  await Promise.all(runtimeFiles.map(name => copyFile(path.join(sourceRuntimeDir, name), path.join(runtimeDir, name))));
  const runtimeBinary = path.join(runtimeDir, process.platform === "win32" ? "hrp.exe" : "hrp");
  await chmod(runtimeBinary, 0o755);

  const port = await reservePort();
  const workbenchURL = `http://127.0.0.1:${port}`;
  app = spawn(process.execPath, [workbenchEntry], {
    cwd: repoRoot,
    env: {
      ...process.env,
      HTTPRUNNER_HARNESS_PORT: String(port),
      HTTPRUNNER_HARNESS_WORKSPACE: workspace,
      APP_RESOURCES_DIR: appResources,
      NO_COLOR: "1"
    },
    shell: false,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"]
  });
  app.stdout.on("data", chunk => appOutput += chunk.toString());
  app.stderr.on("data", chunk => appOutput += chunk.toString());

  const status = await waitForWorkbench(`${workbenchURL}/api/status`);
  if (!status.hrp?.available) throw new Error(`Workbench reports hrp unavailable: ${status.hrp?.message || "unknown"}\n${appOutput}`);
  if (!status.files.includes("smoke.yaml") || !status.files.includes("smoke.json") || !status.files.includes("variables.yaml") || !status.files.includes("environment.yaml")) {
    throw new Error("Workbench did not discover native YAML/JSON and variables acceptance cases");
  }

  if (!status.environmentProfiles?.some(profile => profile.id === "test" && profile.label === "test")) {
    throw new Error(`Workbench did not expose the discovered .env.test profile: ${JSON.stringify(status.environmentProfiles)}`);
  }
  const scaffoldResponse = await fetch(`${workbenchURL}/api/scaffold/empty`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "scaffold-smoke" })
  });
  const scaffoldResult = await scaffoldResponse.json();
  if (!scaffoldResponse.ok || scaffoldResult.path !== "scaffold-smoke" || !scaffoldResult.files?.length) {
    throw new Error(`Workbench empty scaffold failed: ${JSON.stringify(scaffoldResult)}`);
  }
  const duplicateScaffold = await fetch(`${workbenchURL}/api/scaffold/empty`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "scaffold-smoke" })
  });
  if (duplicateScaffold.ok) throw new Error("Empty scaffold unexpectedly overwrote an existing project.");
  const unsafeScaffold = await fetch(`${workbenchURL}/api/scaffold/empty`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "../outside" })
  });
  if (unsafeScaffold.ok) throw new Error("Empty scaffold unexpectedly accepted a path traversal.");
  const scaffoldCase = `config:
  name: scaffold-generated project execution smoke
  base_url: ${baseURL}
teststeps:
  - name: execute a testcase inside the generated project
    request:
      method: GET
      url: ${baseURL}/health-yaml
    validate:
      - check: status_code
        assert: equals
        expect: 200
`;
  const scaffoldDirectory = path.join(workspace, "scaffold-smoke");
  const scaffoldTestcase = path.join(scaffoldDirectory, "scaffold-smoke.yaml");
  await writeFile(scaffoldTestcase, scaffoldCase);
  // HttpRunner's scaffold template may include a sample testcase that targets
  // postman-echo.com. Keep this E2E deterministic: execute only the local
  // acceptance case we just wrote, without unrelated generated examples.
  async function removeOtherGeneratedCases(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await removeOtherGeneratedCases(entryPath);
      } else if (entryPath !== scaffoldTestcase && /\\.(?:ya?ml|json)$/i.test(entry.name)) {
        await rm(entryPath, { force: true });
      }
    }
  }
  await removeOtherGeneratedCases(scaffoldDirectory);
  await runThroughWorkbench(workbenchURL, "scaffold-smoke/scaffold-smoke.yaml");
  console.log("PASS hrp scaffold --empty created a workspace project; duplicate/path traversal rejected; bundled hrp executed a testcase from the generated project.");
  await runThroughWorkbench(workbenchURL, "smoke.yaml");
  await runThroughWorkbench(workbenchURL, "smoke.json");

  const yamlRoundTrip = await fetch(`${workbenchURL}/api/convert`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sourceType: "yaml", format: "json", testcase: "smoke.yaml" })
  });
  const yamlRoundTripResult = await yamlRoundTrip.json();
  if (!yamlRoundTrip.ok || yamlRoundTripResult.filename !== "smoke_test.json" || !yamlRoundTripResult.content.includes("teststeps")) {
    throw new Error(`HttpRunner YAML-to-JSON conversion failed: ${JSON.stringify(yamlRoundTripResult)}`);
  }
  await writeFile(path.join(workspace, yamlRoundTripResult.filename), yamlRoundTripResult.content);
  await runThroughWorkbench(workbenchURL, yamlRoundTripResult.filename);
  console.log("PASS native hrp convert transformed an existing YAML testcase to executable JSON.");

  const jsonRoundTrip = await fetch(`${workbenchURL}/api/convert`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sourceType: "json", format: "yaml", testcase: "smoke.json" })
  });
  const jsonRoundTripResult = await jsonRoundTrip.json();
  if (!jsonRoundTrip.ok || jsonRoundTripResult.filename !== "smoke_test.yaml" || !jsonRoundTripResult.content.includes("teststeps")) {
    throw new Error(`HttpRunner JSON-to-YAML conversion failed: ${JSON.stringify(jsonRoundTripResult)}`);
  }
  if (!/expect:\s*200(?:\s|$)/m.test(jsonRoundTripResult.content) || /expect:\s*["']200["']/.test(jsonRoundTripResult.content)) {
    throw new Error(`JSON-to-YAML conversion did not preserve numeric status_code expectation:\n${jsonRoundTripResult.content}`);
  }
  await writeFile(path.join(workspace, jsonRoundTripResult.filename), jsonRoundTripResult.content);
  try {
    await runThroughWorkbench(workbenchURL, jsonRoundTripResult.filename);
  } catch (error) {
    throw new Error(`${error.message}\nJSON-to-YAML converter output:\n${jsonRoundTripResult.content}`);
  }
  console.log("PASS native hrp convert transformed an existing JSON testcase to executable YAML.");

  const traversalAttempt = await fetch(`${workbenchURL}/api/convert`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sourceType: "yaml", format: "json", testcase: "../outside.yaml" })
  });
  if (traversalAttempt.ok) throw new Error("HttpRunner testcase conversion unexpectedly accepted a path traversal.");
  console.log("PASS testcase format conversion rejects workspace path traversal.");

  const postmanCollection = {
    info: { name: "Workbench Postman conversion smoke", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
    item: [{
      name: "Postman health check",
      request: { method: "GET", header: [], url: { raw: `${baseURL}/health-json` } }
    }]
  };
  const postmanConversion = await fetch(`${workbenchURL}/api/convert`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sourceType: "postman", format: "yaml", name: "postman_smoke", content: JSON.stringify(postmanCollection) })
  });
  const postmanResult = await postmanConversion.json();
  if (!postmanConversion.ok || postmanResult.filename !== "postman_smoke_test.yaml" || !postmanResult.content.includes("/health-json")) {
    throw new Error(`Postman conversion failed: ${JSON.stringify(postmanResult)}`);
  }
  await writeFile(path.join(workspace, "postman-converted.yaml"), postmanResult.content);
  await runThroughWorkbench(workbenchURL, "postman-converted.yaml");
  console.log("PASS native hrp convert imported Postman Collection JSON to executable YAML.");

  const curlConversion = await fetch(`${workbenchURL}/api/convert`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sourceType: "curl", format: "json", name: "curl_smoke", content: `curl -X GET "${baseURL}/health-json"` })
  });
  const curlResult = await curlConversion.json();
  if (!curlConversion.ok || curlResult.filename !== "curl_smoke_test.json" || !curlResult.content.includes("/health-json")) {
    throw new Error(`cURL conversion failed: ${JSON.stringify(curlResult)}`);
  }
  await writeFile(path.join(workspace, "curl-converted.json"), curlResult.content);
  await runThroughWorkbench(workbenchURL, "curl-converted.json");
  console.log("PASS native hrp convert imported cURL command to executable JSON.");

  await runThroughWorkbench(workbenchURL, "parameters.yaml", undefined, { logRequestsOff: true, logPlugin: true, enableAutoPopupHandler: true, caseTimeout: 30, proxyUrl: proxyURL });
  if (!proxyRequests.some(value => value.includes("/health-yaml"))) {
    throw new Error(`Expected HttpRunner request to pass through configured proxy ${proxyURL}; observed: ${proxyRequests.join(", ")}`);
  }
  console.log("PASS HttpRunner run flags: request logging off, plugin logging, auto popup handler, case timeout, and HTTP proxy forwarding.");
  await runThroughWorkbench(workbenchURL, "variables.yaml");
  await runThroughWorkbench(workbenchURL, "environment.yaml", "test");
  console.log("PASS selected .env.test profile overrides config.environs, config.variables, and config.base_url.");
  console.log("PASS config variables, step variables, JMESPath extraction, and cross-step variable reuse.");

  const har = { log: { entries: [
    { request: { method: "GET", url: `${baseURL}/har-get`, headers: [{ name: "accept", value: "application/json" }] } },
    { request: { method: "POST", url: `${baseURL}/har-json`, headers: [{ name: "content-type", value: "application/json" }], postData: { mimeType: "application/json", text: JSON.stringify({ source: "har" }) } } },
    { request: { method: "POST", url: `${baseURL}/har-form`, headers: [{ name: "content-type", value: "application/x-www-form-urlencoded" }], postData: { mimeType: "application/x-www-form-urlencoded", params: [{ name: "tag", value: "one" }, { name: "tag", value: "two" }] } } }
  ] } };
  for (const format of ["yaml", "json"]) {
    const converted = buildHarTestcase(har, [0, 1, 2], { format });
    await writeFile(path.join(workspace, converted.filename), converted.content);
    await runThroughWorkbench(workbenchURL, converted.filename);
  }

  const normalizedPaths = requestPaths.map(value => value.replace(/\/$/, ""));
  const expectedPaths = ["/health-yaml", "/health-json", "/har-get", "/har-json", "/har-form", "/variables", "/echo"];
  const missingPaths = expectedPaths.filter(value => !normalizedPaths.includes(value));
  if (missingPaths.length) {
    throw new Error(`Expected generated HAR YAML and JSON cases to call every API endpoint; missing: ${missingPaths.join(", ")}; received: ${requestPaths.join(", ")}`);
  }
  console.log("PASS end-to-end Workbench -> bundled Go hrp -> local API -> streamed completion for native YAML/JSON and HAR-generated YAML/JSON.");
} finally {
  if (app && app.exitCode === null) {
    app.kill("SIGTERM");
    await new Promise(resolve => {
      const timer = setTimeout(() => { app.kill("SIGKILL"); resolve(); }, 3000);
      app.once("exit", () => { clearTimeout(timer); resolve(); });
    });
  }
  await new Promise(resolve => apiServer.close(resolve));
  if (proxyServer.listening) await new Promise(resolve => proxyServer.close(resolve));
  // Windows runners may briefly retain files after child-process shutdown (for
  // example antivirus/indexing handles under the staged runtime directory).
  // Retry transient directory-not-empty / sharing violations, but still fail
  // the smoke job if cleanup cannot complete.
  let cleanupError;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rm(workspace, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      cleanupError = undefined;
      break;
    } catch (error) {
      cleanupError = error;
      if (!["ENOTEMPTY", "EPERM", "EACCES", "EBUSY"].includes(error.code) || attempt === 4) break;
      await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  if (cleanupError) throw cleanupError;
}
