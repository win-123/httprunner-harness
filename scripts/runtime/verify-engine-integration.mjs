import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile, access, readdir, stat, realpath, symlink } from "node:fs/promises";
import { Readable } from "node:stream";
import { HttpRunnerRuntimeManager, ProjectPythonEnvironmentManager } from "../../packages/httprunner-runtime/src/index.mjs";
import { HttpRunnerEngineService, HttpRunnerMcpService, HttpRunnerServerService } from "../../packages/engine-service/src/index.mjs";
import { createWorkflowTestcaseOverlay } from "../../apps/workbench/src/workflow-testcase-overlay.mjs";
import { executeWorkflowSequence } from "../../apps/workbench/src/workflow-runner.mjs";
import { selectHarEntries } from "../../apps/workbench/src/workspace-files.mjs";
import { prepareHarMultipartAdapter } from "../../apps/workbench/src/har-multipart-adapter.mjs";
import { parseHttpRunnerSummary } from "@httprunner-harness/results";
import { convertKeployTestSuiteYaml, serializeHttpRunnerTestcase } from "../../plugins/keploy/src/index.mjs";

const binaryPath = process.env.HTTPRUNNER_HRP_BINARY;
const version = process.env.HTTPRUNNER_RUNTIME_VERSION;
const sourceCommit = process.env.HTTPRUNNER_SOURCE_COMMIT || "47996ed22fb19dd911e382002cceb898a2897f06";
const runtimePlatform = process.env.HTTPRUNNER_TEST_PLATFORM || "darwin";
const runtimeArch = process.env.HTTPRUNNER_TEST_ARCH || "x64";
const runtimeTarget = `${runtimePlatform}-${runtimeArch}`;
const runtimeFileName = runtimePlatform === "win32" ? "hrp.exe" : "hrp";
if (!binaryPath || !version) throw new Error("HTTPRUNNER_HRP_BINARY and HTTPRUNNER_RUNTIME_VERSION are required.");
const binary = await readFile(binaryPath);
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const manifest = {
  schemaVersion: 1,
  product: "httprunner-harness",
  engine: "HttpRunner",
  version,
  sourceCommit,
  artifacts: {
    [runtimeTarget]: {
      url: "https://runtime-test.invalid/hrp",
      sha256: crypto.createHash("sha256").update(binary).digest("hex"),
      size: binary.length,
      fileName: runtimeFileName,
    },
  },
};
const payload = Buffer.from(JSON.stringify(manifest));
const envelope = {
  payload: payload.toString("base64"),
  signature: crypto.sign(null, payload, privateKey).toString("base64"),
};
const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
const fetchImpl = async url => {
  if (url.includes("manifest")) return { ok: true, url, status: 200, json: async () => envelope };
  return {
    ok: true, url, status: 200,
    headers: { get: name => name.toLowerCase() === "content-length" ? String(binary.length) : null },
    body: Readable.toWeb(Readable.from([binary])),
  };
};

const workspace = await realpath(await mkdtemp(path.join(os.tmpdir(), "httprunner-harness-e2e-")));
const appDataDir = path.join(workspace, "app-data");
const receivedTokens = [];
const boomerRequests = [];
const resourceRequests = [];
const parameterRequests = [];
const environmentRequests = [];
const hookRequests = [];
const requestShapeCaptures = [];
const proxyCaptures = [];
const authenticationCaptures = [];
const formCaptures = [];
const uploadCaptures = [];
const responseMetadataRequests = [];
const slowRequestCaptures = [];
const downloadPayload = Buffer.from("%PDF-1.4\nhttprunner-harness-download-fixture\n%%EOF", "utf8");
const downloadSha256 = crypto.createHash("sha256").update(downloadPayload).digest("hex");
let lastEngineOutput = "";
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, "http://127.0.0.1").pathname.replace(/\/+$/, "") || "/";
  const token = pathname === "/login" ? "real-login-token" : req.headers["x-workflow-token"] || null;
  if (pathname === "/protected") receivedTokens.push(token);
  if (pathname === "/boomer-smoke") boomerRequests.push({ method: req.method });
  if (pathname.startsWith("/dataset/") || pathname === "/priority" || pathname.startsWith("/random/") || pathname.startsWith("/mixed/")) parameterRequests.push({ pathname, tenant: req.headers["x-tenant"] || null });
  if (pathname === "/environment") environmentRequests.push({ tenant: req.headers["x-tenant"] || null });
  if (pathname === "/hook-check") hookRequests.push({ value: new URL(req.url, baseUrl).searchParams.get("value") });
  if (pathname.startsWith("/resources/")) resourceRequests.push(pathname);
  const statusCode = pathname === "/missing" ? 404 : 200;
  if (pathname === "/form-check" || pathname === "/upload-check") {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      const contentType = req.headers["content-type"] || "";
      if (pathname === "/form-check") {
        const fields = Object.fromEntries(new URLSearchParams(raw.toString("utf8")).entries());
        formCaptures.push({ contentType, fields });
        const body = JSON.stringify({ fields });
        res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
        res.end(body);
        return;
      }
      const boundary = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
      const marker = boundary?.[1] || boundary?.[2];
      const rawText = raw.toString("latin1");
      const disposition = rawText.match(/Content-Disposition: form-data; name="([^"]+)"; filename="([^"]+)"/i);
      const separator = rawText.indexOf("\r\n\r\n");
      const closing = rawText.lastIndexOf("\r\n--");
      const fileBytes = separator >= 0 && closing > separator
        ? Buffer.from(rawText.slice(separator + 4, closing), "latin1")
        : Buffer.alloc(0);
      const capture = {
        contentType,
        boundaryPresent: Boolean(marker),
        fieldName: disposition?.[1] || null,
        fileName: disposition?.[2] || null,
        fileContent: fileBytes.toString("utf8"),
      };
      uploadCaptures.push(capture);
      const body = JSON.stringify(capture);
      res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
      res.end(body);
    });
    return;
  }
  if (pathname === "/download-fixture") {
    res.writeHead(200, {
      "content-type": "application/pdf",
      "content-disposition": 'attachment; filename="harness-report.pdf"',
      "content-length": String(downloadPayload.length),
      "x-content-sha256": downloadSha256,
    });
    res.end(downloadPayload);
    return;
  }
  if (pathname === "/response-metadata") {
    res.writeHead(200, {
      "content-type": "application/json",
      "x-response-token": "response-token-42",
      "set-cookie": ["harness_session=session-42; Path=/; HttpOnly"],
    });
    res.end(JSON.stringify({ id: 42 }));
    return;
  }
  if (pathname === "/response-metadata-protected") {
    responseMetadataRequests.push({
      token: req.headers["x-response-token"] || null,
      cookie: req.headers.cookie || null,
    });
    const body = JSON.stringify({ ok: true });
    res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
    res.end(body);
    return;
  }
  if (pathname === "/auth-check") {
    const authorization = req.headers.authorization || null;
    authenticationCaptures.push(authorization);
    const body = JSON.stringify({ authorization });
    res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
    res.end(body);
    return;
  }
  if (pathname === "/har-fidelity") {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      const capture = {
        method: req.method,
        pathname: new URL(req.url, baseUrl).pathname,
        queryPairs: [...new URL(req.url, baseUrl).searchParams.entries()],
        rawHeaders: req.rawHeaders,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      requestShapeCaptures.push(capture);
      const body = JSON.stringify({ ok: true });
      res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
      res.end(body);
    });
    return;
  }
  if (pathname === "/request-shapes") {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      let requestBody = {};
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const contentType = req.headers["content-type"] || "";
      try {
        requestBody = contentType.includes("application/x-www-form-urlencoded")
          ? Object.fromEntries(new URLSearchParams(rawBody).entries())
          : JSON.parse(rawBody || "{}");
      } catch {}
      const capture = {
        method: req.method,
        query: Object.fromEntries(new URL(req.url, baseUrl).searchParams.entries()),
        header: req.headers["x-harness-test"] || null,
        cookie: req.headers.cookie || null,
        contentType: req.headers["content-type"] || null,
        body: requestBody,
      };
      requestShapeCaptures.push(capture);
      const body = JSON.stringify(capture);
      res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
      res.end(body);
    });
    return;
  }
  if (pathname === "/slow") {
    const startedAt = Date.now();
    const capture = { startedAt, closedAfterMs: null };
    slowRequestCaptures.push(capture);
    const timer = setTimeout(() => {
      if (res.destroyed) return;
      const body = JSON.stringify({ token: req.headers["x-workflow-token"] || null });
      res.writeHead(statusCode, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
      res.end(body);
    }, 2500);
    res.once("close", () => {
      capture.closedAfterMs = Date.now() - startedAt;
      clearTimeout(timer);
    });
    return;
  }
  const resourceMatch = pathname.match(/^\/resources\/(\d+)$/);
  const datasetMatch = pathname.match(/^\/dataset\/(\d+)$/);
  const body = JSON.stringify(resourceMatch ? { id: resourceMatch[1] } : datasetMatch ? { id: Number(datasetMatch[1]), tenant: req.headers["x-tenant"] || null } : pathname === "/missing" ? { error: "not_found" } : { token, tenant: req.headers["x-tenant"] || null });
  res.writeHead(statusCode, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const address = server.address();
const baseUrl = `http://127.0.0.1:${address.port}`;

const proxyServer = http.createServer((req, res) => {
  let target;
  try {
    target = new URL(req.url);
  } catch {
    res.writeHead(400).end("proxy expected an absolute request URL");
    return;
  }
  proxyCaptures.push({ method: req.method, host: target.host, pathname: target.pathname, query: target.searchParams.toString() });
  const forwarded = http.request({
    hostname: target.hostname,
    port: Number(target.port),
    path: target.pathname + target.search,
    method: req.method,
    headers: { ...req.headers, host: target.host },
  }, upstream => {
    res.writeHead(upstream.statusCode || 502, upstream.headers);
    upstream.pipe(res);
  });
  forwarded.on("error", error => {
    res.writeHead(502).end(error.message);
  });
  req.pipe(forwarded);
});
await new Promise((resolve, reject) => {
  proxyServer.once("error", reject);
  proxyServer.listen(0, "127.0.0.1", resolve);
});
const proxyUrl = `http://127.0.0.1:${proxyServer.address().port}`;
const runtimeManager = new HttpRunnerRuntimeManager({
  appDataDir,
  manifestUrl: "https://runtime-test.invalid/manifest",
  publicKeyPem,
  fetchImpl,
  spawnImpl: spawn,
  platform: runtimePlatform,
  arch: runtimeArch,
});
const testPythonExecutable = process.env.HTTPRUNNER_TEST_PYTHON;
if (!testPythonExecutable || !path.isAbsolute(testPythonExecutable)) {
  throw new Error("HTTPRUNNER_TEST_PYTHON must point to the CI-provided Python 3.11 executable.");
}
const projectPythonEnvironmentManager = new ProjectPythonEnvironmentManager({
  appDataDir, pythonExecutable: testPythonExecutable, platform: runtimePlatform,
});
const engine = new HttpRunnerEngineService({
  runtimeManager, defaultTimeoutMs: 120000,
  pythonRuntimeManager: {
    initialize: async () => ({
      executable: testPythonExecutable, binDir: path.dirname(testPythonExecutable),
      venvDir: runtimeManager.pythonVenvPath,
    }),
  },
  resolveProjectPythonEnvironment: async projectRoot =>
    (await projectPythonEnvironmentManager.resolve(projectRoot))?.venvDir ?? null,
});

async function findHtmlReports(directory, found = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory() && !entry.isSymbolicLink()) await findHtmlReports(absolute, found);
    else if (entry.isFile() && entry.name.toLowerCase() === "report.html") found.push(absolute);
  }
  return found;
}

async function findSummaryFiles(directory, found = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory() && !entry.isSymbolicLink()) await findSummaryFiles(absolute, found);
    else if (entry.isFile() && entry.name === "hrp_summary.json") found.push(absolute);
  }
  return found;
}

async function executeOverlay(testcasePath, variables, expectedSuccess, expectedTestcases = 1, options = {}) {
  const caseName = path.basename(testcasePath);
  console.log(JSON.stringify({ integrationStage: "testcase-start", testcase: caseName, expectedSuccess, expectedTestcases }));
  const original = await readFile(testcasePath, "utf8");
  const executionCwd = options.cwd ?? workspace;
  const overlay = await createWorkflowTestcaseOverlay({ testcasePath, workspaceRoot: workspace, variables });
  // macOS exposes temporary directories through both /var and /private/var.
  // Resolve both sides before making a relative path so hrp does not prepend
  // /private twice when its own path resolver canonicalizes the workspace.
  const canonicalCwd = await realpath(executionCwd);
  const canonicalTestcase = await realpath(overlay?.absolute ?? testcasePath);
  const executionPath = path.relative(canonicalCwd, canonicalTestcase).split(path.sep).join("/");
  // Validate the exact temporary artifact passed to hrp, not just the source
  // fixture. This distinguishes overlay serialization defects from upstream
  // testcase decoding defects (which can otherwise yield a green zero-step run).
  let overlayShape = null;
  if (overlay && path.extname(testcasePath).toLowerCase() === ".json") {
    const serializedOverlay = JSON.parse(await readFile(overlay.absolute, "utf8"));
    assert.ok(Array.isArray(serializedOverlay.teststeps),
      "JSON workflow overlay must retain the teststeps array");
    assert.ok(serializedOverlay.teststeps.length > 0,
      "JSON workflow overlay must retain at least one testcase step");
    assert.ok(serializedOverlay.teststeps.every(step =>
      step && step.request && typeof step.request === "object" && !Array.isArray(step.request)),
    "JSON workflow overlay must retain every request action");
    overlayShape = {
      format: "json",
      teststeps: serializedOverlay.teststeps.length,
      requestSteps: serializedOverlay.teststeps.filter(step => step?.request && typeof step.request === "object").length,
      topLevelKeys: Object.keys(serializedOverlay).sort(),
    };
  }
  let output = "";
  try {
    // Empty workflow context is a valid no-op: execute the original testcase
    // instead of requiring an overlay that the overlay service correctly omits.
    // Each invocation gets an isolated summary selection; stale reports from
    // earlier testcase runs must never determine this testcase's outcome.
    for (const staleSummary of await findSummaryFiles(workspace)) await rm(staleSummary, { force: true });
    const result = await engine.executeCommand("run", [executionPath, "--log-json", "--save-tests", ...(options.runArgs ?? [])], {
      cwd: executionCwd, env: options.env, timeoutMs: 120000,
      onOutput: event => {
        output = (output + event.text).slice(-1024 * 1024);
        lastEngineOutput = output;
      },
      onState: options.onState,
    });
    if (options.forbiddenOutput) {
      assert.ok(!output.includes(options.forbiddenOutput),
        `HttpRunner request-log suppression must hide ${options.forbiddenOutput} from process output; captured output: ${output.slice(-12000)}`);
    }
    for (const expectedOutput of options.requiredOutput ?? []) {
      assert.ok(output.includes(expectedOutput),
        `HttpRunner output must include ${expectedOutput}; captured output: ${output.slice(-16000)}`);
    }
    // A deliberately failing testcase may make HttpRunner return exit 1
    // under failfast. Accept that process result only for negative fixtures;
    // the structured summary below remains authoritative and must prove that
    // the expected validation failure actually occurred.
    assert.ok(result.status === "succeeded" || (!expectedSuccess && result.status === "failed") || (options.allowFailedProcess === true && result.status === "failed"),
      `HttpRunner process did not complete for ${path.basename(testcasePath)}: ${result.status} (exit ${result.exitCode}); output: ${output.slice(-8000)}`);
    if (Number.isInteger(options.expectedExitCode)) {
      assert.equal(result.exitCode, options.expectedExitCode,
        `HttpRunner must return exit code ${options.expectedExitCode} for ${path.basename(testcasePath)}; output: ${output.slice(-8000)}`);
    }
    if (options.expectedNonZeroExitCode === true) {
      assert.ok(Number.isInteger(result.exitCode) && result.exitCode !== 0,
        `HttpRunner must return a non-zero exit code for ${path.basename(testcasePath)}; result: ${JSON.stringify(result)}`);
    }
    const summaries = await findSummaryFiles(workspace);
    assert.ok(summaries.length, `HttpRunner did not create hrp_summary.json for ${path.basename(testcasePath)}. Output: ${output.slice(-4000)}`);
    const newest = await Promise.all(summaries.map(async file => ({ file, modified: (await stat(file)).mtimeMs })));
    const summaryPath = newest.sort((left, right) => right.modified - left.modified)[0].file;
    assert.ok(summaryPath.startsWith(workspace + path.sep), "HttpRunner summary must remain inside the isolated workspace");
    const summary = parseHttpRunnerSummary(await readFile(summaryPath, "utf8"));
    assert.equal(summary.totals.testcases.total, expectedTestcases, `HttpRunner must execute ${expectedTestcases} testcase(s) for ${path.basename(testcasePath)}; raw summary: ${JSON.stringify(summary.raw)}; output: ${output.slice(-6000)}`);
    assert.ok(summary.totals.teststeps.total > 0,
      `HttpRunner reported a testcase without executing any steps for ${path.basename(testcasePath)}; overlay shape: ${JSON.stringify(overlayShape)}; raw summary: ${JSON.stringify(summary.raw)}; output: ${output.slice(-12000)}`);
    if (Number.isInteger(options.expectedTeststeps)) {
      assert.equal(summary.totals.teststeps.total, options.expectedTeststeps,
        `HttpRunner report must record ${options.expectedTeststeps} executed step(s) for ${path.basename(testcasePath)}; raw summary: ${JSON.stringify(summary.raw)}`);
    }
    if (options.expectedHttpStat === true) {
      const records = summary.raw?.details?.flatMap(detail => detail.records ?? []) ?? [];
      assert.equal(records.length, summary.totals.teststeps.total,
        `HttpRunner summary must retain one record per executed step when --http-stat is enabled; raw summary: ${JSON.stringify(summary.raw)}`);
      const httpStat = records[0]?.httpstat;
      assert.ok(httpStat && typeof httpStat === "object" && !Array.isArray(httpStat),
        `HttpRunner --http-stat must persist per-step httpstat data in hrp_summary.json; raw summary: ${JSON.stringify(summary.raw)}`);
      const expectedKeys = [
        "DNSLookup", "TCPConnection", "TLSHandshake", "ServerProcessing", "ContentTransfer",
        "NameLookup", "Connect", "Pretransfer", "StartTransfer", "Total",
      ];
      for (const key of expectedKeys) {
        assert.ok(Number.isInteger(httpStat[key]) && httpStat[key] >= 0,
          `HttpRunner --http-stat summary field ${key} must be a non-negative integer; httpstat: ${JSON.stringify(httpStat)}`);
      }
      assert.ok(httpStat.Total > 0,
        `HttpRunner --http-stat must record positive total request latency; httpstat: ${JSON.stringify(httpStat)}`);
    }
    assert.equal(summary.success, expectedSuccess,
      `Unexpected HttpRunner testcase result for ${path.basename(testcasePath)}: ${summary.status}; failed steps: ${summary.totals.teststeps.failed}; raw summary: ${JSON.stringify(summary.raw)}; output: ${output.slice(-12000)}`);
    if (!expectedSuccess) assert.ok(summary.totals.teststeps.failed > 0, "the negative testcase must contain a real failed validation");
    if (options.verifyReport) {
      const resultFolder = path.dirname(summaryPath);
      const reportPath = path.join(resultFolder, "report.html");
      const reportResult = await engine.executeCommand("report", [resultFolder], {
        cwd: executionCwd, timeoutMs: 30000,
        onOutput: event => { output = (output + event.text).slice(-1024 * 1024); },
      });
      assert.equal(reportResult.status, "succeeded",
        "HttpRunner report command must generate HTML from the real execution summary; output: " + output.slice(-8000));
      assert.equal(reportResult.exitCode, 0,
        "HttpRunner report command must return exit code 0 when HTML generation succeeds");
      const reportInfo = await stat(reportPath);
      assert.ok(reportInfo.isFile() && reportInfo.size > 0,
        "HttpRunner report command must create a non-empty report.html beside hrp_summary.json");
      const reportHtml = await readFile(reportPath, "utf8");
      assert.match(reportHtml, /<html[\s>]/i, "HttpRunner report output must be an HTML document");
      const emptyResultFolder = path.join(workspace, "empty-report-result");
      await mkdir(emptyResultFolder, { recursive: true });
      const missingSummaryResult = await engine.executeCommand("report", [emptyResultFolder], {
        cwd: executionCwd, timeoutMs: 30000,
      });
      assert.equal(missingSummaryResult.status, "failed",
        "HttpRunner report must fail when the result folder has no summary file");
      assert.ok(Number.isInteger(missingSummaryResult.exitCode) && missingSummaryResult.exitCode !== 0,
        "HttpRunner report must return a non-zero exit code when the result summary is missing");
      await assert.rejects(access(path.join(emptyResultFolder, "report.html")), { code: "ENOENT" },
        "a failed report generation must not leave a misleading HTML artifact");

      // A present but malformed summary is different from a missing file:
      // the upstream report loader must reject invalid JSON before creating HTML.
      const malformedSummaryFolder = path.join(workspace, "malformed-report-summary");
      await mkdir(malformedSummaryFolder, { recursive: true });
      await writeFile(path.join(malformedSummaryFolder, "hrp_summary.json"),
        "{ malformed summary json", "utf8");
      let malformedReportOutput = "";
      const malformedSummaryResult = await engine.executeCommand("report", [malformedSummaryFolder], {
        cwd: executionCwd,
        timeoutMs: 30000,
        onOutput: event => {
          malformedReportOutput = (malformedReportOutput + event.text).slice(-32768);
        },
      });
      assert.equal(malformedSummaryResult.status, "failed",
        "HttpRunner report must fail when hrp_summary.json contains malformed JSON: " +
          JSON.stringify(malformedSummaryResult) + "; output: " + malformedReportOutput.slice(-8000));
      assert.ok(Number.isInteger(malformedSummaryResult.exitCode) && malformedSummaryResult.exitCode !== 0,
        "HttpRunner report with malformed summary JSON must return a non-zero exit code");
      await assert.rejects(access(path.join(malformedSummaryFolder, "report.html")), { code: "ENOENT" },
        "malformed summary JSON must not leave a misleading report.html artifact");

      await rm(reportPath, { force: true });
      await rm(emptyResultFolder, { recursive: true, force: true });
      await rm(malformedSummaryFolder, { recursive: true, force: true });
    }
    await rm(summaryPath, { force: true });
  } finally {
    await overlay?.cleanup();
  }
  assert.equal(await readFile(testcasePath, "utf8"), original, "the source testcase must remain unchanged");
  if (overlay) await assert.rejects(access(overlay.absolute), { code: "ENOENT" }, "the temporary overlay must be removed");
  console.log(JSON.stringify({ integrationStage: "testcase-passed", testcase: caseName }));
}


async function startHttp2FixtureServer() {
  const sourcePath = path.join(workspace, "http2-fixture-server.go");
  await writeFile(sourcePath, "package main\nimport (\n  \"crypto/rand\"\n  \"crypto/rsa\"\n  \"crypto/tls\"\n  \"crypto/x509\"\n  \"crypto/x509/pkix\"\n  \"encoding/json\"\n  \"encoding/pem\"\n  \"fmt\"\n  \"math/big\"\n  \"net\"\n  \"net/http\"\n  \"time\"\n  \"golang.org/x/net/http2\"\n)\nfunc main() {\n  key, err := rsa.GenerateKey(rand.Reader, 2048); if err != nil { panic(err) }\n  template := x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: \"127.0.0.1\"}, NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(time.Hour), KeyUsage: x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, IPAddresses: []net.IP{net.ParseIP(\"127.0.0.1\")}}\n  der, err := x509.CreateCertificate(rand.Reader, &template, &template, &key.PublicKey, key); if err != nil { panic(err) }\n  certPEM := pem.EncodeToMemory(&pem.Block{Type: \"CERTIFICATE\", Bytes: der})\n  keyPEM := pem.EncodeToMemory(&pem.Block{Type: \"RSA PRIVATE KEY\", Bytes: x509.MarshalPKCS1PrivateKey(key)})\n  certificate, err := tls.X509KeyPair(certPEM, keyPEM); if err != nil { panic(err) }\n  mux := http.NewServeMux()\n  mux.HandleFunc(\"/h2\", func(w http.ResponseWriter, r *http.Request) {\n    var body map[string]interface{}; if r.Body != nil { _ = json.NewDecoder(r.Body).Decode(&body) }\n    w.Header().Set(\"Content-Type\", \"application/json\")\n    _ = json.NewEncoder(w).Encode(map[string]interface{}{\"proto\": r.Proto, \"method\": r.Method, \"query\": r.URL.Query().Get(\"source\"), \"header\": r.Header.Get(\"X-Harness-Test\"), \"name\": body[\"name\"]})\n  })\n  server := &http.Server{Handler: mux, TLSConfig: &tls.Config{Certificates: []tls.Certificate{certificate}, NextProtos: []string{\"h2\"}}}\n  if err := http2.ConfigureServer(server, &http2.Server{}); err != nil { panic(err) }\n  listener, err := net.Listen(\"tcp\", \"127.0.0.1:0\"); if err != nil { panic(err) }\n  fmt.Printf(\"HTTP2_FIXTURE_READY=https://%s/h2\\n\", listener.Addr().String())\n  if err := server.Serve(tls.NewListener(listener, server.TLSConfig)); err != nil && err != http.ErrServerClosed { panic(err) }\n}\n", "utf8");
  const fixtureExecutable = path.join(workspace, runtimePlatform === "win32" ? "http2-fixture-server.exe" : "http2-fixture-server");
  execFileSync("go", ["build", "-o", fixtureExecutable, sourcePath], { cwd: path.resolve("upstream/httprunner"), stdio: "pipe" });
  const child = spawn(fixtureExecutable, [], { cwd: path.resolve("upstream/httprunner"), stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error("Timed out starting local HTTP/2 fixture server: " + stderr.slice(-4000))); }, 120000);
    child.stdout.on("data", chunk => { stdout += chunk.toString("utf8"); const match = stdout.match(/HTTP2_FIXTURE_READY=(https:\/\/[^\s]+)/); if (match) { clearTimeout(timer); resolve({ child, url: match[1] }); } });
    child.stderr.on("data", chunk => { stderr = (stderr + chunk.toString("utf8")).slice(-12000); });
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("exit", (code, signal) => { if (stdout.includes("HTTP2_FIXTURE_READY=")) return; clearTimeout(timer); reject(new Error("HTTP/2 fixture server exited before readiness (code=" + code + ", signal=" + signal + "): " + stderr)); });
  });
}
async function startWebSocketFixtureServer() {
  const sourcePath = path.join(workspace, "websocket-fixture-server.go");
  await writeFile(sourcePath, `package main

import (
  "fmt"
  "net"
  "net/http"

  "github.com/gorilla/websocket"
)

func main() {
  upgrader := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return true }}
  mux := http.NewServeMux()
  websocketHandler := func(w http.ResponseWriter, r *http.Request) {
    conn, err := upgrader.Upgrade(w, r, nil)
    if err != nil { return }
    defer conn.Close()
    for {
      messageType, payload, readErr := conn.ReadMessage()
      if readErr != nil { return }
      if messageType == websocket.TextMessage || messageType == websocket.BinaryMessage {
        if writeErr := conn.WriteMessage(messageType, payload); writeErr != nil { return }
      }
    }
  }
  // HttpRunner normalizes the WebSocket URL path with a trailing slash.
  // Register both forms so the local peer accepts either representation.
  mux.HandleFunc("/ws", websocketHandler)
  mux.HandleFunc("/ws/", websocketHandler)
  listener, err := net.Listen("tcp", "127.0.0.1:0")
  if err != nil { panic(err) }
  fmt.Printf("WS_FIXTURE_READY=ws://%s/ws\\n", listener.Addr().String())
  if err := http.Serve(listener, mux); err != nil { panic(err) }
}
`);
  // Build a standalone fixture executable instead of using "go run".
  // go run starts a wrapper process plus a compiled child; killing only the
  // wrapper can orphan the WebSocket server and keep the CI job alive.
  const fixtureExecutable = path.join(
    workspace,
    runtimePlatform === "win32" ? "websocket-fixture-server.exe" : "websocket-fixture-server",
  );
  execFileSync("go", ["build", "-o", fixtureExecutable, sourcePath], {
    cwd: path.resolve("upstream/httprunner"),
    stdio: "pipe",
  });
  const child = spawn(fixtureExecutable, [], {
    cwd: path.resolve("upstream/httprunner"),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Timed out starting the local WebSocket fixture server: " + stderr.slice(-4000)));
    }, 120000);
    child.stdout.on("data", chunk => {
      stdout += chunk.toString("utf8");
      const match = stdout.match(/WS_FIXTURE_READY=(ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve({ child, url: match[1] });
      }
    });
    child.stderr.on("data", chunk => { stderr = (stderr + chunk.toString("utf8")).slice(-12000); });
    child.once("error", error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code, signal) => {
      if (stdout.includes("WS_FIXTURE_READY=")) return;
      clearTimeout(timer);
      reject(new Error(`WebSocket fixture server exited before readiness (code=${code}, signal=${signal}): ${stderr}`));
    });
  });
}

let websocketFixture = null;
let http2Fixture = null;

try {
  const runtime = await runtimeManager.initialize();
  assert.equal(runtime.version, version);
  assert.equal(runtimeManager.getSnapshot().phase, "ready");

  // Smoke-test the real upstream Cobra command surface and representative
  // flags. This is deliberately a discovery check, not a claim of full CLI
  // flag/exit-code parity; the full golden CLI matrix remains a release gate.
  async function verifyCliHelp(args, expected, label) {
    let output = "";
    const executionOptions = {
      cwd: workspace,
      // The first Windows pytest invocation may bootstrap the bundled
      // HttpRunner Python plugin environment. The observed cold start took
      // about 18 seconds, so keep a bounded 60-second allowance for this
      // one-time initialization without weakening other CLI help timeouts.
      timeoutMs: args[0] === "pytest" ? 60000 : 15000,
      onOutput: event => { output = (output + event.text).slice(-128 * 1024); },
    };
    // pytest is a Python-plugin command. Route its help invocation through
    // executeCommand so the app-managed Python venv is injected; calling the
    // low-level process API here makes upstream hrp create/install its own
    // per-user Python environment during a supposedly embedded-runtime check.
    const result = args[0] === "pytest"
      ? await engine.executeCommand("pytest", args.slice(1), executionOptions)
      : await engine.execute(args, executionOptions);
    assert.equal(result.status, "succeeded",
      "upstream " + label + " help must exit successfully: " + JSON.stringify(result) + "; output: " + output.slice(-8000));
    for (const fragment of expected) {
      assert.ok(output.includes(fragment),
        "upstream " + label + " help must expose " + fragment + "; output: " + output.slice(-8000));
    }
  }
  console.log(JSON.stringify({ integrationStage: "cli-surface" }));
  await verifyCliHelp(["--help"], [
    "adb", "build", "completion", "convert", "help", "ios",
    "mcp-server", "mcphost", "pytest", "report", "run", "server", "startproject", "wiki",
  ], "root");
  await verifyCliHelp(["convert", "--help"], [
    "--from-json", "--from-yaml", "--from-har", "--from-postman", "--from-curl",
    "--to-json", "--to-yaml", "--to-pytest", "--output-dir", "--profile",
  ], "convert");
  await verifyCliHelp(["run", "--help"], [
    "--continue-on-failure", "--log-requests-off", "--http-stat",
    "--log-plugin", "--proxy-url", "--save-tests", "--gen-html-report",
    "--case-timeout", "--mcp-config", "--enable-auto-popup-handler",
  ], "run");

  // Exercise the real upstream project scaffold command, not just its help.
  // The default project creates a Python function plugin and prepares its venv.
  const scaffoldRoot = path.join(workspace, "scaffold-acceptance");
  const scaffoldProjectName = "native-python-project";
  const scaffoldProjectPath = path.join(scaffoldRoot, scaffoldProjectName);
  const scaffoldVenv = path.join(workspace, "scaffold-python-venv");
  await mkdir(scaffoldRoot, { recursive: true });
  const scaffoldResult = await engine.executeCommand("startproject", [
    scaffoldProjectName, "--venv", scaffoldVenv,
  ], { cwd: scaffoldRoot, timeoutMs: 180000 });
  assert.equal(scaffoldResult.status, "succeeded",
    "pinned hrp startproject default Python mode must create a project and prepare its venv: " + JSON.stringify(scaffoldResult));
  const scaffoldMetadata = JSON.parse(await readFile(path.join(scaffoldProjectPath, "proj.json"), "utf8"));
  assert.equal(scaffoldMetadata.project_name, scaffoldProjectName,
    "scaffold metadata must preserve the requested project name");
  assert.ok(typeof scaffoldMetadata.hrp_version === "string" && scaffoldMetadata.hrp_version.length > 0,
    "scaffold metadata must include the pinned HttpRunner version");
  const scaffoldPythonPlugin = await readFile(path.join(scaffoldProjectPath, "debugtalk.py"), "utf8");
  assert.match(scaffoldPythonPlugin, /def sum\(/,
    "default Python scaffold must generate the debugtalk.py function plugin");
  for (const generated of [
    ".env", ".gitignore", "har/.keep", "results/.keep",
    "testcases/demo.json", "testcases/requests.json", "testcases/requests.yml",
    "testcases/ref_testcase.yml",
  ]) await access(path.join(scaffoldProjectPath, generated));

  // Execute a generated Python plugin function through the pinned hrp binary.
  const scaffoldPluginCase = path.join(scaffoldProjectPath, "testcases", "harness-python-plugin.json");
  await writeFile(scaffoldPluginCase, JSON.stringify({
    config: { name: "default scaffold Python plugin execution", base_url: baseUrl, plugin: {} },
    teststeps: [{
      name: "invoke generated sum function",
      request: { method: "GET", url: `${baseUrl}/hook-check`, params: { value: "${sum(19, 23)}" } },
      validate: [{ check: "status_code", assert: "equals", expect: 200 }],
    }],
  }, null, 2));
  hookRequests.length = 0;
  let scaffoldPluginOutput = "";
  const scaffoldPluginRun = await engine.executeCommand("run", [
    "testcases/harness-python-plugin.json", "--venv", scaffoldVenv, "--log-json", "--log-plugin",
  ], {
    cwd: scaffoldProjectPath,
    timeoutMs: 120000,
    onOutput: ({ stream, text }) => {
      scaffoldPluginOutput += "[" + stream + "] " + text;
    },
  });
  const generatedPythonPluginPath = path.join(scaffoldProjectPath, ".debugtalk_gen.py");
  let generatedPythonPlugin = "";
  try {
    generatedPythonPlugin = await readFile(generatedPythonPluginPath, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  assert.match(generatedPythonPlugin, /funppy\.register\("sum",\s*sum\)/,
    "hrp run must generate a Python plugin launcher that registers the scaffold sum() function; generated file: " +
    generatedPythonPlugin + "; output: " + scaffoldPluginOutput.slice(-12000));
  assert.equal(scaffoldPluginRun.status, "succeeded",
    "generated default Python plugin must load and execute through hrp run: " +
    JSON.stringify(scaffoldPluginRun) + "; generated launcher: " + generatedPythonPlugin +
    "; output: " + scaffoldPluginOutput.slice(-16000));
  assert.deepEqual(hookRequests, [{ value: "42" }],
    "generated Python plugin function must be evaluated by the real HttpRunner engine");

  // A pre-existing project must be protected unless --force is explicitly used.
  const conflictProjectName = "native-conflict-project";
  const conflictProjectPath = path.join(scaffoldRoot, conflictProjectName);
  await mkdir(conflictProjectPath, { recursive: true });
  const conflictSentinel = path.join(conflictProjectPath, "keep-me.txt");
  await writeFile(conflictSentinel, "preserve existing project");
  const conflictResult = await engine.executeCommand("startproject", [
    conflictProjectName, "--empty",
  ], { cwd: scaffoldRoot, timeoutMs: 30000 });
  assert.equal(conflictResult.status, "failed",
    "startproject without --force must reject an existing project directory");
  assert.equal(await readFile(conflictSentinel, "utf8"), "preserve existing project",
    "startproject conflict rejection must preserve existing project files");

  // --force is destructive upstream behavior; verify it only inside this
  // isolated temporary workspace and prove the old contents are removed.
  const forceProjectName = "native-force-project";
  const forceProjectPath = path.join(scaffoldRoot, forceProjectName);
  await mkdir(forceProjectPath, { recursive: true });
  const forceSentinel = path.join(forceProjectPath, "remove-me.txt");
  await writeFile(forceSentinel, "must be removed by force");
  const forceResult = await engine.executeCommand("startproject", [
    forceProjectName, "--empty", "--force",
  ], { cwd: scaffoldRoot, timeoutMs: 30000 });
  assert.equal(forceResult.status, "succeeded",
    "startproject --force must replace an existing project in the isolated fixture");
  await assert.rejects(access(forceSentinel), { code: "ENOENT" },
    "--force must remove prior project contents before recreating the scaffold");
  await access(path.join(forceProjectPath, "proj.json"));
  await access(path.join(forceProjectPath, "testcases", "requests.json"));

  // --ignore-plugin must create the standard project structure without
  // creating a Python/Go function plugin or preparing a Python environment.
  // Then execute a local testcase from that project through the managed engine.
  const ignorePluginProjectName = "native-ignore-plugin-project";
  const ignorePluginProjectPath = path.join(scaffoldRoot, ignorePluginProjectName);
  const ignorePluginResult = await engine.executeCommand("startproject", [
    ignorePluginProjectName, "--ignore-plugin",
  ], { cwd: scaffoldRoot, timeoutMs: 30000 });
  assert.equal(ignorePluginResult.status, "succeeded",
    "startproject --ignore-plugin must create a project without initializing a function plugin: " +
    JSON.stringify(ignorePluginResult));
  for (const generated of [
    "proj.json", ".gitignore", ".env", "har/.keep", "results/.keep",
    "testcases/requests.json",
  ]) await access(path.join(ignorePluginProjectPath, generated));
  const ignorePluginMetadata = JSON.parse(await readFile(path.join(ignorePluginProjectPath, "proj.json"), "utf8"));
  assert.equal(ignorePluginMetadata.project_name, ignorePluginProjectName,
    "--ignore-plugin scaffold metadata must preserve the project name");
  const ignoredPluginDefaultCase = JSON.parse(await readFile(
    path.join(ignorePluginProjectPath, "testcases", "requests.json"), "utf8"));
  assert.equal(ignoredPluginDefaultCase.config.name, "demo without custom function plugin",
    "--ignore-plugin must select the upstream no-function-plugin testcase template");
  assert.ok(Array.isArray(ignoredPluginDefaultCase.teststeps) && ignoredPluginDefaultCase.teststeps.length > 0,
    "--ignore-plugin must still generate a non-empty testcase");
  for (const absent of [
    "debugtalk.py", "debugtalk.go", "debugtalk.bin", "plugin", ".venv", ".debugtalk_gen.py",
  ]) {
    await assert.rejects(access(path.join(ignorePluginProjectPath, absent)), { code: "ENOENT" },
      `--ignore-plugin must not create ${absent}`);
  }
  const ignorePluginCasePath = path.join(ignorePluginProjectPath, "testcases", "harness-no-plugin.json");
  await writeFile(ignorePluginCasePath, JSON.stringify({
    config: { name: "execute without function plugin", base_url: baseUrl },
    teststeps: [{
      name: "local request without custom plugin",
      request: { method: "GET", url: `${baseUrl}/ping` },
      validate: [{ check: "status_code", assert: "equals", expect: 200 }],
    }],
  }, null, 2));
  let ignorePluginRunOutput = "";
  const ignorePluginRun = await engine.executeCommand("run", [
    "testcases/harness-no-plugin.json", "--log-json",
  ], {
    cwd: ignorePluginProjectPath, timeoutMs: 120000,
    onOutput: event => { ignorePluginRunOutput = (ignorePluginRunOutput + event.text).slice(-32768); },
  });
  assert.equal(ignorePluginRun.status, "succeeded",
    "a project scaffolded with --ignore-plugin must execute a testcase through the managed HttpRunner engine: " +
    JSON.stringify({ result: ignorePluginRun, output: ignorePluginRunOutput }));

  // Exercise a hand-authored JSON testcase directly, then round-trip it
  // through the upstream JSON -> YAML -> JSON converter and execute each
  // generated artifact. This proves JSON is a first-class runtime format,
  // not merely a project-scaffold or import/export side effect.
  const jsonNativeDir = path.join(workspace, "json-native-roundtrip");
  const nativeRoundTripJsonToYamlResultDir = path.join(workspace, "json-native-to-yaml");
  const nativeRoundTripYamlToJsonResultDir = path.join(workspace, "json-yaml-to-json");
  await Promise.all([
    mkdir(jsonNativeDir, { recursive: true }),
    mkdir(nativeRoundTripJsonToYamlResultDir, { recursive: true }),
    mkdir(nativeRoundTripYamlToJsonResultDir, { recursive: true }),
  ]);
  const jsonNativePath = path.join(jsonNativeDir, "native-json-input.json");
  const nativeRoundTripQuery = {
    source: "native-json",
    label: "中文",
    enabled: "true",
    count: "7",
  };
  const nativeRoundTripBody = {
    format: "json",
    enabled: true,
    count: 7,
    nullable: null,
    unicode: "中文🙂",
    multiline: "first line\nsecond line",
    nested: { ratio: 1.25, active: false, values: [0, 2, null, "尾"] },
    items: [{ id: 1, tags: ["a", "b"] }, { id: 2, tags: [] }],
  };
  const nativeRoundTripUrl = "/request-shapes?source=native-json&label=%E4%B8%AD%E6%96%87&enabled=true&count=7";
  const nativeRoundTripHeader = "native-json-直接";
  await writeFile(jsonNativePath, JSON.stringify({
    config: {
      name: "native JSON testcase direct execution and round trip with typed values",
      base_url: baseUrl,
    },
    teststeps: [{
      name: "send request with nested typed JSON values",
      request: {
        method: "POST",
        url: nativeRoundTripUrl,
        headers: { "X-Harness-Test": nativeRoundTripHeader },
        json: nativeRoundTripBody,
      },
      validate: [
        { check: "status_code", assert: "equals", expect: 200 },
        { check: "body.body.format", assert: "equals", expect: "json" },
      ],
    }],
  }, null, 2));
  requestShapeCaptures.length = 0;
  await executeOverlay(jsonNativePath, {}, true, 1, { expectedTeststeps: 1 });
  assert.deepEqual(requestShapeCaptures.map(item => item.query.source), ["native-json"],
    "a hand-authored JSON testcase must execute through the pinned HttpRunner CLI");
  assert.deepEqual(requestShapeCaptures[0], {
    method: "POST",
    query: nativeRoundTripQuery,
    header: nativeRoundTripHeader,
    cookie: null,
    contentType: requestShapeCaptures[0].contentType,
    body: nativeRoundTripBody,
  }, "native JSON execution must preserve Unicode, query values, nested arrays/objects, booleans, null, numbers and multiline strings");
  assert.match(requestShapeCaptures[0].contentType, /^application\/json(?:;\s*charset=utf-8)?$/i,
    "native JSON execution must send an application/json content type");

  const nativeRoundTripJsonToYamlResult = await engine.executeCommand("convert", [
    "--from-json", "--to-yaml", "--output-dir", nativeRoundTripJsonToYamlResultDir, jsonNativePath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(nativeRoundTripJsonToYamlResult.status, "succeeded",
    "pinned hrp convert must convert a native JSON testcase to YAML: " + JSON.stringify(nativeRoundTripJsonToYamlResult));
  const nativeRoundTripYamlCandidates = (await readdir(nativeRoundTripJsonToYamlResultDir)).filter(name => name.toLowerCase().endsWith(".yaml") || name.toLowerCase().endsWith(".yml"));
  assert.equal(nativeRoundTripYamlCandidates.length, 1,
    "JSON-to-YAML conversion must produce exactly one YAML testcase");
  const nativeRoundTripYamlPath = path.join(nativeRoundTripJsonToYamlResultDir, nativeRoundTripYamlCandidates[0]);
  await access(nativeRoundTripYamlPath);
  requestShapeCaptures.length = 0;
  await executeOverlay(nativeRoundTripYamlPath, {}, true, 1, { cwd: workspace, expectedTeststeps: 1 });
  assert.deepEqual(requestShapeCaptures[0], {
    method: "POST",
    query: nativeRoundTripQuery,
    header: nativeRoundTripHeader,
    cookie: null,
    contentType: requestShapeCaptures[0].contentType,
    body: nativeRoundTripBody,
  }, "JSON-to-YAML conversion must preserve the complete request shape and typed JSON values");

  const nativeRoundTripConvertOutput = [];
  const nativeRoundTripYamlToJsonResult = await engine.executeCommand("convert", [
    "--from-yaml", "--to-json", "--output-dir", nativeRoundTripYamlToJsonResultDir, nativeRoundTripYamlPath,
  ], { cwd: workspace, timeoutMs: 30000, onOutput: event => nativeRoundTripConvertOutput.push(event) });
  assert.equal(nativeRoundTripYamlToJsonResult.status, "succeeded",
    "pinned hrp convert must convert the generated YAML testcase back to JSON: " + JSON.stringify({ result: nativeRoundTripYamlToJsonResult, output: nativeRoundTripConvertOutput }));
  const nativeRoundTripJsonCandidates = (await readdir(nativeRoundTripYamlToJsonResultDir)).filter(name => name.toLowerCase().endsWith(".json"));
  assert.equal(nativeRoundTripJsonCandidates.length, 1,
    "YAML-to-JSON conversion must produce exactly one JSON testcase");
  const nativeRoundTripJsonPath = path.join(nativeRoundTripYamlToJsonResultDir, nativeRoundTripJsonCandidates[0]);
  const nativeRoundTripJson = JSON.parse(await readFile(nativeRoundTripJsonPath, "utf8"));
  assert.ok(nativeRoundTripJson.config && Array.isArray(nativeRoundTripJson.teststeps),
    "YAML-to-JSON output must retain the canonical HttpRunner testcase structure");
  requestShapeCaptures.length = 0;
  await executeOverlay(nativeRoundTripJsonPath, {}, true, 1, { cwd: workspace, expectedTeststeps: 1 });
  assert.deepEqual(requestShapeCaptures[0], {
    method: "POST",
    query: nativeRoundTripQuery,
    header: nativeRoundTripHeader,
    cookie: null,
    contentType: requestShapeCaptures[0].contentType,
    body: nativeRoundTripBody,
  }, "JSON-to-YAML-to-JSON round trip must preserve the complete request shape and typed JSON values");

  // Verify the upstream convert --profile contract against real HTTP requests.
  // A normal profile merges headers/cookies; override:true replaces both maps.
  const profileSourcePath = path.join(workspace, "profile-convert-input.json");
  await writeFile(profileSourcePath, JSON.stringify({
    config: { name: "convert profile merge behavior", base_url: baseUrl },
    teststeps: [{
      name: "send request with source headers and cookies",
      request: {
        method: "GET", url: "/request-shapes?source=profile-merge",
        headers: { "X-Harness-Test": "source-header", "X-Source-Only": "keep-me" },
        cookies: { source_cookie: "source-value" },
      },
      validate: [{ check: "status_code", assert: "equals", expect: 200 }],
    }],
  }, null, 2));
  const mergeProfilePath = path.join(workspace, "merge-profile.json");
  await writeFile(mergeProfilePath, JSON.stringify({
    headers: { "X-Profile-Test": "merged-header" },
    cookies: { profile_cookie: "profile-value" },
  }, null, 2));
  const mergeProfileDir = path.join(workspace, "profile-merge-output");
  await mkdir(mergeProfileDir, { recursive: true });
  const mergeProfileConversion = await engine.executeCommand("convert", [
    "--from-json", "--to-json", "--profile", mergeProfilePath,
    "--output-dir", mergeProfileDir, profileSourcePath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(mergeProfileConversion.status, "succeeded",
    "convert --profile must apply a valid merge profile");
  const mergeProfileOutputPath = path.join(mergeProfileDir, "profile-convert-input_test.json");
  const mergeProfileOutput = JSON.parse(await readFile(mergeProfileOutputPath, "utf8"));
  assert.equal(mergeProfileOutput.teststeps[0].request.headers["X-Source-Only"], "keep-me",
    "default profile behavior must preserve source headers");
  assert.equal(mergeProfileOutput.teststeps[0].request.headers["X-Profile-Test"], "merged-header",
    "default profile behavior must add profile headers");
  assert.equal(mergeProfileOutput.teststeps[0].request.cookies.source_cookie, "source-value",
    "default profile behavior must preserve source cookies");
  assert.equal(mergeProfileOutput.teststeps[0].request.cookies.profile_cookie, "profile-value",
    "default profile behavior must add profile cookies");
  requestShapeCaptures.length = 0;
  await executeOverlay(mergeProfileOutputPath, {}, true, 1, { cwd: workspace, expectedTeststeps: 1 });
  assert.equal(requestShapeCaptures[0].header, "source-header",
    "profile merge conversion must retain the original request header at runtime");
  assert.match(requestShapeCaptures[0].cookie, /source_cookie=source-value/,
    "profile merge conversion must send the original cookie at runtime");
  assert.match(requestShapeCaptures[0].cookie, /profile_cookie=profile-value/,
    "profile merge conversion must send the added profile cookie at runtime");

  const overrideProfilePath = path.join(workspace, "override-profile.json");
  await writeFile(overrideProfilePath, JSON.stringify({
    override: true,
    headers: { "X-Profile-Test": "replacement-header" },
    cookies: { replacement_cookie: "replacement-value" },
  }, null, 2));
  const overrideProfileDir = path.join(workspace, "profile-override-output");
  await mkdir(overrideProfileDir, { recursive: true });
  const overrideProfileConversion = await engine.executeCommand("convert", [
    "--from-json", "--to-json", "--profile", overrideProfilePath,
    "--output-dir", overrideProfileDir, profileSourcePath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(overrideProfileConversion.status, "succeeded",
    "convert --profile must apply override:true profiles");
  const overrideProfileOutputPath = path.join(overrideProfileDir, "profile-convert-input_test.json");
  const overrideProfileOutput = JSON.parse(await readFile(overrideProfileOutputPath, "utf8"));
  assert.deepEqual(overrideProfileOutput.teststeps[0].request.headers, {
    "X-Profile-Test": "replacement-header",
  }, "override:true must replace rather than merge request headers");
  assert.deepEqual(overrideProfileOutput.teststeps[0].request.cookies, {
    replacement_cookie: "replacement-value",
  }, "override:true must replace rather than merge request cookies");
  requestShapeCaptures.length = 0;
  await executeOverlay(overrideProfileOutputPath, {}, true, 1, { cwd: workspace, expectedTeststeps: 1 });
  assert.equal(requestShapeCaptures[0].header, null,
    "override:true conversion must not send a source-only header");
  assert.match(requestShapeCaptures[0].cookie, /replacement_cookie=replacement-value/,
    "override:true conversion must send the replacement cookie");
  assert.doesNotMatch(requestShapeCaptures[0].cookie, /source_cookie=/,
    "override:true conversion must not send source cookies");

  // The pinned CLI also publishes short aliases for --profile and --output-dir.
  // Exercise both aliases together so the application preserves Cobra's exact
  // argument contract rather than only supporting the long-form UI examples.
  const shortAliasOutputDir = path.join(workspace, "profile-short-alias-output");
  await mkdir(shortAliasOutputDir, { recursive: true });
  const shortAliasConversion = await engine.executeCommand("convert", [
    "--from-json", "--to-json", "-p", mergeProfilePath, "-d", shortAliasOutputDir, profileSourcePath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(shortAliasConversion.status, "succeeded",
    "hrp convert -p/-d aliases must accept profile and output directory arguments: " +
    JSON.stringify(shortAliasConversion));
  assert.equal(shortAliasConversion.exitCode, 0,
    "hrp convert -p/-d aliases must return exit code 0");
  const shortAliasOutputPath = path.join(shortAliasOutputDir, "profile-convert-input_test.json");
  const shortAliasOutput = JSON.parse(await readFile(shortAliasOutputPath, "utf8"));
  assert.equal(shortAliasOutput.teststeps[0].request.headers["X-Profile-Test"], "merged-header",
    "the -p alias must apply the same profile merge behavior as --profile");
  assert.equal(shortAliasOutput.teststeps[0].request.headers["X-Source-Only"], "keep-me",
    "the -p alias must preserve source headers under the default merge behavior");

  // Invalid profile files must fail closed just like malformed source testcases.
  // Never silently ignore a requested profile or leave a partial converted file.
  const invalidProfileDir = path.join(workspace, "profile-invalid-output");
  await mkdir(invalidProfileDir, { recursive: true });
  const malformedProfilePath = path.join(workspace, "profile-malformed.json");
  await writeFile(malformedProfilePath, "{ invalid profile JSON", "utf8");
  const malformedProfileResult = await engine.executeCommand("convert", [
    "--from-json", "--to-json", "--profile", malformedProfilePath,
    "--output-dir", invalidProfileDir, profileSourcePath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(malformedProfileResult.status, "failed",
    "convert --profile must reject malformed JSON instead of silently ignoring it: " + JSON.stringify(malformedProfileResult));
  assert.ok(Number.isInteger(malformedProfileResult.exitCode) && malformedProfileResult.exitCode !== 0,
    "malformed profile conversion must return a non-zero exit code");
  await assert.rejects(access(path.join(invalidProfileDir, "profile-convert-input_test.json")), { code: "ENOENT" },
    "malformed profile conversion must not leave a partial testcase output");

  const missingProfilePath = path.join(workspace, "profile-does-not-exist.json");
  const missingProfileResult = await engine.executeCommand("convert", [
    "--from-json", "--to-json", "--profile", missingProfilePath,
    "--output-dir", invalidProfileDir, profileSourcePath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(missingProfileResult.status, "failed",
    "convert --profile must fail when the requested profile file is missing: " + JSON.stringify(missingProfileResult));
  assert.ok(Number.isInteger(missingProfileResult.exitCode) && missingProfileResult.exitCode !== 0,
    "missing profile conversion must return a non-zero exit code");
  await assert.rejects(access(path.join(invalidProfileDir, "profile-convert-input_test.json")), { code: "ENOENT" },
    "missing profile conversion must not leave a partial testcase output");

  console.log(JSON.stringify({ integrationStage: "convert-profile-invalid-input-rejected" }));

  {
  // Exercise cURL import through the real pinned CLI. HAR and Postman import
  // already have real execution fixtures above; this closes the remaining
  // advertised external-import format with JSON and YAML output parity.
  console.log(JSON.stringify({ integrationStage: "convert-curl-import" }));
  const curlImportPath = path.join(workspace, "harness-curl-import.txt");
  await writeFile(curlImportPath,
    `curl -X POST "${baseUrl}/request-shapes?source=curl-import" -H "X-Harness-Test: curl-import" -H "Content-Type: application/json" -d '{"from":"curl","enabled":true}'\n`);
  const curlJsonOutputDir = path.join(workspace, "curl-import-json-output");
  await mkdir(curlJsonOutputDir, { recursive: true });
  const curlJsonConversion = await engine.executeCommand("convert", [
    "--from-curl", "--to-json", "--output-dir", curlJsonOutputDir, curlImportPath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(curlJsonConversion.status, "succeeded",
    "pinned hrp convert must convert cURL input to JSON: " + JSON.stringify(curlJsonConversion));
  const curlJsonNames = (await readdir(curlJsonOutputDir)).filter(name => name.toLowerCase().endsWith(".json"));
  assert.equal(curlJsonNames.length, 1, "cURL -> JSON must create exactly one testcase");
  const curlJsonPath = path.join(curlJsonOutputDir, curlJsonNames[0]);
  const curlJsonCase = JSON.parse(await readFile(curlJsonPath, "utf8"));
  assert.equal(curlJsonCase.teststeps.length, 1, "cURL -> JSON must preserve the single request step");
  assert.equal(curlJsonCase.teststeps[0].request.method, "POST", "cURL import must preserve the HTTP method");
  assert.equal(curlJsonCase.teststeps[0].request.headers["X-Harness-Test"], "curl-import",
    "cURL import must preserve custom headers");
  requestShapeCaptures.length = 0;
  await executeOverlay(curlJsonPath, {}, true, 1, { cwd: workspace, expectedTeststeps: 1 });
  assert.deepEqual(requestShapeCaptures.map(item => item.query.source), ["curl-import"],
    "the JSON converted from cURL must execute the original request");
  assert.deepEqual(requestShapeCaptures[0].body, { from: "curl", enabled: true },
    "cURL -> JSON must preserve the JSON request body");

  const curlYamlOutputDir = path.join(workspace, "curl-import-yaml-output");
  await mkdir(curlYamlOutputDir, { recursive: true });
  const curlYamlConversion = await engine.executeCommand("convert", [
    "--from-curl", "--to-yaml", "--output-dir", curlYamlOutputDir, curlImportPath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(curlYamlConversion.status, "succeeded",
    "pinned hrp convert must convert cURL input to YAML: " + JSON.stringify(curlYamlConversion));
  const curlYamlNames = (await readdir(curlYamlOutputDir)).filter(name => /\.ya?ml$/i.test(name));
  assert.equal(curlYamlNames.length, 1, "cURL -> YAML must create exactly one testcase");
  const curlYamlPath = path.join(curlYamlOutputDir, curlYamlNames[0]);
  const curlYamlText = await readFile(curlYamlPath, "utf8");
  assert.match(curlYamlText, /teststeps:/, "cURL -> YAML must retain the testcase step list");
  assert.match(curlYamlText, /curl-import/, "cURL -> YAML must retain the request marker");
  requestShapeCaptures.length = 0;
  await executeOverlay(curlYamlPath, {}, true, 1, { cwd: workspace, expectedTeststeps: 1 });
  assert.deepEqual(requestShapeCaptures.map(item => item.query.source), ["curl-import"],
    "the YAML converted from cURL must execute the original request");
  assert.deepEqual(requestShapeCaptures[0].body, { from: "curl", enabled: true },
    "cURL -> YAML must preserve the JSON request body");

  // The upstream conversion matrix also advertises cURL -> pytest. Exercise
  // the generated Python testcase through the managed pytest command and
  // verify that it reaches the same local HTTP fixture.
  const curlPytestOutputDir = path.join(workspace, "curl-import-pytest-output");
  await mkdir(curlPytestOutputDir, { recursive: true });
  const curlPytestConversion = await engine.executeCommand("convert", [
    "--from-curl", "--to-pytest", "--output-dir", curlPytestOutputDir, curlImportPath,
  ], { cwd: workspace, timeoutMs: 120000 });
  assert.equal(curlPytestConversion.status, "succeeded",
    "pinned hrp convert must convert cURL input to pytest: " + JSON.stringify(curlPytestConversion));
  const curlPytestCandidates = (await readdir(curlPytestOutputDir)).filter(name => name.endsWith(".py"));
  assert.equal(curlPytestCandidates.length, 1,
    "cURL -> pytest must create exactly one Python testcase");
  const curlPytestPath = path.join(curlPytestOutputDir, curlPytestCandidates[0]);
  const curlPytestXmlPath = path.join(curlPytestOutputDir, "curl-pytest-results.xml");
  const curlPytestCaptureStart = requestShapeCaptures.length;
  let curlPytestOutput = "";
  const curlPytestExecution = await engine.executeCommand("pytest", [
    curlPytestPath, "-q", "--junitxml=" + curlPytestXmlPath,
  ], {
    cwd: workspace, timeoutMs: 120000,
    onOutput: event => { curlPytestOutput = (curlPytestOutput + event.text).slice(-24000); },
  });
  assert.equal(curlPytestExecution.status, "succeeded",
    "managed pytest must execute cURL-converted testcase: " +
      JSON.stringify(curlPytestExecution) + "; output: " + curlPytestOutput.slice(-12000));
  const curlPytestXml = await readFile(curlPytestXmlPath, "utf8");
  assert.match(curlPytestXml, /<testsuite[^>]*tests="1"/,
    "cURL -> pytest JUnit output must record exactly one testcase");
  assert.match(curlPytestXml, /failures="0"/,
    "cURL -> pytest JUnit output must record zero failures");
  assert.deepEqual(requestShapeCaptures.slice(curlPytestCaptureStart).map(item => item.query.source),
    ["curl-import"], "cURL -> pytest must preserve and execute the original HTTP request");

  console.log(JSON.stringify({ integrationStage: "convert-curl-import-passed", outputTypes: ["json", "yaml", "pytest"] }));

  }

  // Verify directory input semantics: convert every matching file in the
  // selected directory, ignore other extensions, and do not recurse.
  const convertBatchInputDir = path.join(workspace, "convert-batch-input");
  const convertBatchNestedDir = path.join(convertBatchInputDir, "nested");
  const convertBatchOutputDir = path.join(workspace, "convert-batch-output");
  await Promise.all([
    mkdir(convertBatchNestedDir, { recursive: true }),
    mkdir(convertBatchOutputDir, { recursive: true }),
  ]);
  const makeBatchCase = name => ({
    config: { name: "directory convert " + name, base_url: baseUrl },
    teststeps: [{
      name: "execute converted directory testcase " + name,
      request: { method: "GET", url: "/ping" },
      validate: [{ check: "status_code", assert: "equals", expect: 200 }],
    }],
  });
  await Promise.all([
    writeFile(path.join(convertBatchInputDir, "batch-alpha.json"), JSON.stringify(makeBatchCase("alpha"), null, 2)),
    writeFile(path.join(convertBatchInputDir, "batch-beta.json"), JSON.stringify(makeBatchCase("beta"), null, 2)),
    writeFile(path.join(convertBatchInputDir, "ignored.yaml"), "config: {}\\nteststeps: []\\n"),
    writeFile(path.join(convertBatchNestedDir, "nested.json"), JSON.stringify(makeBatchCase("nested"), null, 2)),
  ]);
  const batchConvertResult = await engine.executeCommand("convert", [
    "--from-json", "--to-json", "--output-dir", convertBatchOutputDir, convertBatchInputDir,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(batchConvertResult.status, "succeeded",
    "hrp convert must accept a directory and convert its matching JSON files: " + JSON.stringify(batchConvertResult));
  const batchOutputNames = (await readdir(convertBatchOutputDir)).sort();
  assert.deepEqual(batchOutputNames, ["batch-alpha_test.json", "batch-beta_test.json"],
    "directory conversion must convert only matching files in the current directory, skip other extensions, and not recurse");
  for (const outputName of batchOutputNames) {
    const convertedPath = path.join(convertBatchOutputDir, outputName);
    const convertedCase = JSON.parse(await readFile(convertedPath, "utf8"));
    assert.ok(convertedCase.config && Array.isArray(convertedCase.teststeps),
      "each batch output must be a valid HttpRunner JSON testcase: " + outputName);
    await executeOverlay(convertedPath, {}, true, 1, { cwd: workspace, expectedTeststeps: 1 });
  }
  assert.deepEqual((await readdir(convertBatchInputDir)).sort(), ["batch-alpha.json", "batch-beta.json", "ignored.yaml", "nested"],
    "directory conversion must leave input files untouched");

  // The upstream converter uses os.ReadDir for directory arguments. A symlink
  // to a regular testcase is therefore an entry (not a recursively traversed
  // directory); on POSIX, opening that entry follows the link to its target.
  // Windows symlink creation requires privileges that hosted runners may not have,
  // so this filesystem-specific assertion is intentionally POSIX-only.
  if (process.platform !== "win32") {
    const symlinkInputDir = path.join(workspace, "convert-symlink-input");
    const symlinkOutputDir = path.join(workspace, "convert-symlink-output");
    const symlinkTarget = path.join(workspace, "convert-symlink-target.json");
    const symlinkEntry = path.join(symlinkInputDir, "linked-case.json");
    await Promise.all([
      mkdir(symlinkInputDir, { recursive: true }),
      mkdir(symlinkOutputDir, { recursive: true }),
    ]);
    await writeFile(symlinkTarget, JSON.stringify(makeBatchCase("symlink-target"), null, 2));
    await symlink(symlinkTarget, symlinkEntry, "file");
    const symlinkDirectoryConversion = await engine.executeCommand("convert", [
      "--from-json", "--to-json", "--output-dir", symlinkOutputDir, symlinkInputDir,
    ], { cwd: workspace, timeoutMs: 30000 });
    assert.equal(symlinkDirectoryConversion.status, "succeeded",
      "directory conversion must accept a symlink entry targeting a regular testcase: " + JSON.stringify(symlinkDirectoryConversion));
    const symlinkOutputPath = path.join(symlinkOutputDir, "linked-case_test.json");
    const symlinkConvertedCase = JSON.parse(await readFile(symlinkOutputPath, "utf8"));
    assert.equal(symlinkConvertedCase.config.name, "directory convert symlink-target",
      "directory conversion must read the symlink target contents");
    await executeOverlay(symlinkOutputPath, {}, true, 1, { cwd: workspace, expectedTeststeps: 1 });

    // A dangling file symlink is still enumerated by ReadDir. Opening it must
    // fail conversion, propagate a non-zero result, and never leave an output.
    const danglingInputDir = path.join(workspace, "convert-dangling-symlink-input");
    const danglingOutputDir = path.join(workspace, "convert-dangling-symlink-output");
    const danglingEntry = path.join(danglingInputDir, "z-dangling-case.json");
    await Promise.all([
      mkdir(danglingInputDir, { recursive: true }),
      mkdir(danglingOutputDir, { recursive: true }),
    ]);
    await symlink(path.join(workspace, "missing-symlink-target.json"), danglingEntry, "file");
    let danglingConversionText = "";
    const danglingConversion = await engine.executeCommand("convert", [
      "--from-json", "--to-json", "--output-dir", danglingOutputDir, danglingInputDir,
    ], {
      cwd: workspace, timeoutMs: 30000,
      onOutput: event => { danglingConversionText = (danglingConversionText + event.text).slice(-32768); },
    });
    assert.equal(danglingConversion.status, "failed",
      "directory conversion must fail when a testcase symlink target is missing: " + JSON.stringify(danglingConversion));
    assert.match(danglingConversionText, /convert case failed|no such file|cannot find/i,
      "dangling testcase symlink must produce a readable conversion diagnostic");
    assert.deepEqual(await readdir(danglingOutputDir), [],
      "dangling testcase symlink must not leave a partial output");

    // A mixed batch must preserve successful conversions while still
    // reporting aggregate failure for the dangling entry.
    const mixedInputDir = path.join(workspace, "convert-mixed-dangling-input");
    const mixedOutputDir = path.join(workspace, "convert-mixed-dangling-output");
    await Promise.all([
      mkdir(mixedInputDir, { recursive: true }),
      mkdir(mixedOutputDir, { recursive: true }),
    ]);
    await writeFile(path.join(mixedInputDir, "a-valid-case.json"), JSON.stringify({
      config: { name: "mixed batch valid testcase", base_url: baseUrl },
      teststeps: [{ name: "valid mixed batch step", request: { method: "GET", url: "/ping" } }],
    }, null, 2));
    await symlink(path.join(workspace, "missing-mixed-target.json"),
      path.join(mixedInputDir, "z-dangling-case.json"), "file");
    let mixedConversionText = "";
    const mixedConversion = await engine.executeCommand("convert", [
      "--from-json", "--to-json", "--output-dir", mixedOutputDir, mixedInputDir,
    ], {
      cwd: workspace, timeoutMs: 30000,
      onOutput: event => { mixedConversionText = (mixedConversionText + event.text).slice(-32768); },
    });
    assert.equal(mixedConversion.status, "failed",
      "mixed directory conversion must report aggregate failure for a dangling testcase symlink: " + JSON.stringify(mixedConversion));
    assert.match(mixedConversionText, /convert case failed|no such file|cannot find/i,
      "mixed batch must report the dangling testcase diagnostic");
    const mixedOutputNames = await readdir(mixedOutputDir);
    assert.deepEqual(mixedOutputNames, ["a-valid-case_test.json"],
      "mixed batch must preserve the valid testcase output and omit the dangling entry output");
    const mixedConvertedCase = JSON.parse(await readFile(path.join(mixedOutputDir, "a-valid-case_test.json"), "utf8"));
    assert.equal(mixedConvertedCase.config.name, "mixed batch valid testcase");
    await executeOverlay(path.join(mixedOutputDir, "a-valid-case_test.json"), {}, true, 1,
      { cwd: workspace, expectedTeststeps: 1 });
  }

  // Empty directories and directories without a matching source extension
  // are accepted as no-op conversions by the pinned upstream CLI.
  const emptyConvertDir = path.join(workspace, "convert-empty-input");
  const unmatchedConvertDir = path.join(workspace, "convert-unmatched-input");
  const emptyConvertOutput = path.join(workspace, "convert-empty-output");
  const unmatchedConvertOutput = path.join(workspace, "convert-unmatched-output");
  await Promise.all([
    mkdir(emptyConvertDir, { recursive: true }),
    mkdir(unmatchedConvertDir, { recursive: true }),
    mkdir(emptyConvertOutput, { recursive: true }),
    mkdir(unmatchedConvertOutput, { recursive: true }),
  ]);
  await writeFile(path.join(unmatchedConvertDir, "only.yaml"), "config: {}\\nteststeps: []\\n");
  const emptyDirectoryConversion = await engine.executeCommand("convert", [
    "--from-json", "--to-json", "--output-dir", emptyConvertOutput, emptyConvertDir,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(emptyDirectoryConversion.status, "succeeded",
    "empty directory conversion must be a successful no-op: " + JSON.stringify(emptyDirectoryConversion));
  assert.deepEqual(await readdir(emptyConvertOutput), [],
    "empty directory conversion must not create testcase outputs");
  const unmatchedDirectoryConversion = await engine.executeCommand("convert", [
    "--from-json", "--to-json", "--output-dir", unmatchedConvertOutput, unmatchedConvertDir,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(unmatchedDirectoryConversion.status, "succeeded",
    "directory with no matching source extensions must be a successful no-op: " + JSON.stringify(unmatchedDirectoryConversion));
  assert.deepEqual(await readdir(unmatchedConvertOutput), [],
    "directory with no matching source extensions must not create testcase outputs");

  // Malformed JSON and YAML files must surface conversion failures and must
  // not leave partial generated testcases.
  for (const malformed of [
    { name: "malformed-json", extension: ".json", fromFlag: "--from-json", content: "{ invalid json", output: "malformed-json_test.yaml" },
    { name: "malformed-yaml", extension: ".yaml", fromFlag: "--from-yaml", content: "config: [unterminated", output: "malformed-yaml_test.json" },
  ]) {
    const malformedPath = path.join(workspace, malformed.name + malformed.extension);
    const malformedOutputDir = path.join(workspace, malformed.name + "-output");
    await mkdir(malformedOutputDir, { recursive: true });
    await writeFile(malformedPath, malformed.content);
    let malformedOutputText = "";
    const malformedConversion = await engine.executeCommand("convert", [
      malformed.fromFlag, malformed.name === "malformed-json" ? "--to-yaml" : "--to-json",
      "--output-dir", malformedOutputDir, malformedPath,
    ], {
      cwd: workspace, timeoutMs: 30000,
      onOutput: event => { malformedOutputText = (malformedOutputText + event.text).slice(-32768); },
    });
    assert.equal(malformedConversion.status, "failed",
      malformed.name + " input must produce a non-zero CLI result: " + JSON.stringify(malformedConversion));
    assert.match(malformedOutputText, /convert case failed/i,
      malformed.name + " input must emit the upstream conversion diagnostic");
    await assert.rejects(access(path.join(malformedOutputDir, malformed.output)), { code: "ENOENT" },
      malformed.name + " input must not leave a generated testcase");
  }

  // A missing --output-dir must fail explicitly rather than silently succeeding
  // or writing the generated testcase beside the source file.
  const missingOutputDirInput = path.join(workspace, "convert-missing-output-dir.json");
  const missingOutputDir = path.join(workspace, "convert-output-dir-does-not-exist");
  const missingOutputDirOutput = path.join(missingOutputDir, "convert-missing-output-dir_test.yaml");
  await writeFile(missingOutputDirInput, JSON.stringify({
    config: { name: "missing output directory", base_url: baseUrl },
    teststeps: [{
      name: "output path validation",
      request: { method: "GET", url: "/request-shapes?source=missing-output-dir" },
      validate: [{ check: "status_code", assert: "equals", expect: 200 }],
    }],
  }, null, 2));
  let missingOutputDirText = "";
  const missingOutputDirConversion = await engine.executeCommand("convert", [
    "--from-json", "--to-yaml", "--output-dir", missingOutputDir, missingOutputDirInput,
  ], {
    cwd: workspace, timeoutMs: 30000,
    onOutput: event => { missingOutputDirText = (missingOutputDirText + event.text).slice(-32768); },
  });
  assert.equal(missingOutputDirConversion.status, "failed",
    "hrp convert must report a non-zero result when --output-dir does not exist: " +
      JSON.stringify(missingOutputDirConversion) + "; output: " + missingOutputDirText.slice(-12000));
  assert.match(missingOutputDirText, /convert case failed/i,
    "missing --output-dir must emit the conversion failure diagnostic");
  await assert.rejects(access(missingOutputDirOutput), { code: "ENOENT" },
    "failed conversion must not create output under a nonexistent directory");
  await assert.rejects(access(path.join(workspace, "convert-missing-output-dir_test.yaml")), { code: "ENOENT" },
    "failed conversion must not silently fall back to the source directory");

  // A missing input path with a supported extension must be treated as a
  // conversion error, not silently skipped as an unsupported file.
  const missingInputPath = path.join(workspace, "convert-input-file-does-not-exist.json");
  const missingInputOutputDir = path.join(workspace, "convert-missing-input-output");
  const missingInputOutput = path.join(missingInputOutputDir, "convert-input-file-does-not-exist_test.yaml");
  await mkdir(missingInputOutputDir, { recursive: true });
  let missingInputText = "";
  const missingInputConversion = await engine.executeCommand("convert", [
    "--from-json", "--to-yaml", "--output-dir", missingInputOutputDir, missingInputPath,
  ], {
    cwd: workspace, timeoutMs: 30000,
    onOutput: event => { missingInputText = (missingInputText + event.text).slice(-32768); },
  });
  assert.equal(missingInputConversion.status, "failed",
    "hrp convert must fail for a nonexistent supported input path: " +
      JSON.stringify(missingInputConversion) + "; output: " + missingInputText.slice(-12000));
  assert.match(missingInputText, /convert case failed/i,
    "missing input path must emit the conversion failure diagnostic");
  await assert.rejects(access(missingInputOutput), { code: "ENOENT" },
    "failed conversion must not create an output testcase for a missing input");

  // Directory conversion continues after a bad entry: the lexically earlier
  // valid testcase is emitted, the malformed testcase is skipped, and the
  // command reports the aggregate failure through a non-zero exit status.
  const mixedConvertInput = path.join(workspace, "convert-mixed-input");
  const mixedConvertOutput = path.join(workspace, "convert-mixed-output");
  await Promise.all([
    mkdir(mixedConvertInput, { recursive: true }),
    mkdir(mixedConvertOutput, { recursive: true }),
  ]);
  await Promise.all([
    writeFile(path.join(mixedConvertInput, "a-valid.json"), JSON.stringify(makeBatchCase("mixed-valid"), null, 2)),
    writeFile(path.join(mixedConvertInput, "z-invalid.json"), "{ invalid json"),
  ]);
  let mixedConvertOutputText = "";
  const mixedDirectoryConversion = await engine.executeCommand("convert", [
    "--from-json", "--to-json", "--output-dir", mixedConvertOutput, mixedConvertInput,
  ], {
    cwd: workspace, timeoutMs: 30000,
    onOutput: event => { mixedConvertOutputText = (mixedConvertOutputText + event.text).slice(-32768); },
  });
  assert.equal(mixedDirectoryConversion.status, "failed",
    "mixed directory conversion must report a failure when any source file is malformed: " + JSON.stringify(mixedDirectoryConversion));
  assert.match(mixedConvertOutputText, /convert case failed/i,
    "mixed directory conversion must emit a diagnostic for the malformed entry");
  const mixedOutputNames = await readdir(mixedConvertOutput);
  assert.deepEqual(mixedOutputNames, ["a-valid_test.json"],
    "mixed directory conversion must retain the successful output and skip the malformed file");
  await executeOverlay(path.join(mixedConvertOutput, "a-valid_test.json"), {}, true, 1,
    { cwd: workspace, expectedTeststeps: 1 });

  // Multiple explicit input arguments are accepted. If two sources share a
  // basename, they target the same generated filename; the later argument
  // overwrites the earlier output.
  const multiArgInputA = path.join(workspace, "multi-arg-a");
  const multiArgInputB = path.join(workspace, "multi-arg-b");
  const multiArgOutput = path.join(workspace, "multi-arg-output");
  await Promise.all([
    mkdir(multiArgInputA, { recursive: true }),
    mkdir(multiArgInputB, { recursive: true }),
    mkdir(multiArgOutput, { recursive: true }),
  ]);
  await Promise.all([
    writeFile(path.join(multiArgInputA, "shared-name.json"), JSON.stringify(makeBatchCase("first-argument"), null, 2)),
    writeFile(path.join(multiArgInputB, "shared-name.json"), JSON.stringify(makeBatchCase("second-argument"), null, 2)),
    writeFile(path.join(multiArgOutput, "shared-name_test.json"), JSON.stringify({ stale: true })),
  ]);
  const multiArgumentConversion = await engine.executeCommand("convert", [
    "--from-json", "--to-json", "--output-dir", multiArgOutput,
    path.join(multiArgInputA, "shared-name.json"),
    path.join(multiArgInputB, "shared-name.json"),
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(multiArgumentConversion.status, "succeeded",
    "hrp convert must accept multiple explicit input paths: " + JSON.stringify(multiArgumentConversion));
  assert.deepEqual(await readdir(multiArgOutput), ["shared-name_test.json"],
    "multiple explicit arguments with a shared basename must target one deterministic output path");
  const overwrittenMultiArgumentCase = JSON.parse(await readFile(path.join(multiArgOutput, "shared-name_test.json"), "utf8"));
  assert.equal(overwrittenMultiArgumentCase.config.name, "directory convert second-argument",
    "later explicit input arguments must overwrite an existing output generated by an earlier argument");
  await executeOverlay(path.join(multiArgOutput, "shared-name_test.json"), {}, true, 1,
    { cwd: workspace, expectedTeststeps: 1 });

  // An existing output file is replaced by the newly converted testcase.
  const overwriteInputPath = path.join(workspace, "overwrite-existing.json");
  const overwriteOutputDir = path.join(workspace, "overwrite-existing-output");
  const overwriteOutputPath = path.join(overwriteOutputDir, "overwrite-existing_test.json");
  await mkdir(overwriteOutputDir, { recursive: true });
  await writeFile(overwriteInputPath, JSON.stringify(makeBatchCase("replace-existing-output"), null, 2));
  await writeFile(overwriteOutputPath, JSON.stringify({ stale: true, config: { name: "stale-output" } }));
  const overwriteExistingResult = await engine.executeCommand("convert", [
    "--from-json", "--to-json", "--output-dir", overwriteOutputDir, overwriteInputPath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(overwriteExistingResult.status, "succeeded",
    "hrp convert must replace an existing output artifact: " + JSON.stringify(overwriteExistingResult));
  const overwrittenExistingCase = JSON.parse(await readFile(overwriteOutputPath, "utf8"));
  assert.equal(overwrittenExistingCase.config.name, "directory convert replace-existing-output",
    "existing output artifact must be replaced with the current converted testcase");
  assert.equal(overwrittenExistingCase.stale, undefined,
    "stale output fields must not survive a conversion overwrite");
  await executeOverlay(overwriteOutputPath, {}, true, 1,
    { cwd: workspace, expectedTeststeps: 1 });

  // Verify the CLI's documented default format and flag precedence.
  // The pinned command initializes JSON as both defaults, then gives YAML
  // explicit flags precedence when conflicting source/target flags are set.
  const defaultConvertInput = path.join(workspace, "convert-default.json");
  const defaultConvertOutput = path.join(workspace, "convert-default-output");
  await mkdir(defaultConvertOutput, { recursive: true });
  await writeFile(defaultConvertInput, JSON.stringify(makeBatchCase("default-format"), null, 2));
  const defaultConversion = await engine.executeCommand("convert", [
    "--output-dir", defaultConvertOutput, defaultConvertInput,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(defaultConversion.status, "succeeded",
    "hrp convert without format flags must use the JSON-to-JSON defaults: " + JSON.stringify(defaultConversion));
  const defaultJsonOutput = path.join(defaultConvertOutput, "convert-default_test.json");
  await access(defaultJsonOutput);
  await executeOverlay(defaultJsonOutput, {}, true, 1, { cwd: workspace, expectedTeststeps: 1 });

  const precedenceYamlInput = path.join(workspace, "convert-precedence.yaml");
  const precedenceOutput = path.join(workspace, "convert-precedence-output");
  await mkdir(precedenceOutput, { recursive: true });
  await writeFile(precedenceYamlInput, `config:
  name: cli flag precedence yaml
  base_url: ${baseUrl}
teststeps:
  - name: precedence fixture
    request:
      method: GET
      url: /request-shapes?source=flag-precedence
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const precedenceConversion = await engine.executeCommand("convert", [
    "--from-json", "--from-yaml", "--to-json", "--to-yaml",
    "--output-dir", precedenceOutput, precedenceYamlInput,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(precedenceConversion.status, "succeeded",
    "hrp convert must resolve conflicting format flags using upstream precedence: " + JSON.stringify(precedenceConversion));
  const precedenceYamlOutput = path.join(precedenceOutput, "convert-precedence_test.yaml");
  await access(precedenceYamlOutput);
  await assert.rejects(access(path.join(precedenceOutput, "convert-precedence_test.json")), { code: "ENOENT" },
    "--to-yaml must take precedence over --to-json when both are enabled");
  await executeOverlay(precedenceYamlOutput, {}, true, 1, { cwd: workspace, expectedTeststeps: 1 });

  // Both documented YAML suffixes are valid source extensions.
  const ymlAliasInput = path.join(workspace, "convert-yml-alias.yml");
  const ymlAliasOutput = path.join(workspace, "convert-yml-alias-output");
  await mkdir(ymlAliasOutput, { recursive: true });
  await writeFile(ymlAliasInput, `config:
  name: yaml yml extension alias
  base_url: ${baseUrl}
teststeps:
  - name: yml extension testcase
    request:
      method: GET
      url: /request-shapes?source=yml-alias
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const ymlAliasConversion = await engine.executeCommand("convert", [
    "--from-yaml", "--to-json", "--output-dir", ymlAliasOutput, ymlAliasInput,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(ymlAliasConversion.status, "succeeded",
    "hrp convert must accept .yml as a YAML source extension: " + JSON.stringify(ymlAliasConversion));
  const ymlAliasJsonOutput = path.join(ymlAliasOutput, "convert-yml-alias_test.json");
  await access(ymlAliasJsonOutput);
  await executeOverlay(ymlAliasJsonOutput, {}, true, 1, { cwd: workspace, expectedTeststeps: 1 });

  // Negative CLI contract: unknown run flags must fail at argument parsing,
  // return a non-zero exit code, and never start the testcase HTTP request.
  const invalidRunMarker = "invalid-run-flag-must-not-send";
  const invalidRunPath = path.join(workspace, "invalid-run-flag.yaml");
  await writeFile(invalidRunPath, `config:
  name: reject unknown run flag
  base_url: ${baseUrl}
teststeps:
  - name: this request must never be sent
    request:
      method: GET
      url: /request-shapes?source=${invalidRunMarker}
`);
  const invalidRunCaptureStart = requestShapeCaptures.length;
  let invalidRunOutput = "";
  const invalidRunResult = await engine.executeCommand("run", [
    path.relative(workspace, invalidRunPath).split(path.sep).join("/"),
    "--definitely-unknown-httprunner-acceptance-flag",
  ], {
    cwd: workspace,
    timeoutMs: 30000,
    onOutput: event => { invalidRunOutput = (invalidRunOutput + event.text).slice(-128 * 1024); },
  });
  assert.equal(invalidRunResult.status, "failed",
    "hrp run must reject an unknown flag instead of silently accepting it: " + JSON.stringify(invalidRunResult));
  assert.ok(Number.isInteger(invalidRunResult.exitCode) && invalidRunResult.exitCode !== 0,
    "hrp run with an unknown flag must return a non-zero exit code: " + JSON.stringify(invalidRunResult));
  assert.match(invalidRunOutput, /unknown flag|unknown shorthand flag/i,
    "hrp run must explain that the supplied flag is unknown: " + invalidRunOutput.slice(-8000));
  assert.equal(requestShapeCaptures.length, invalidRunCaptureStart,
    "hrp run must reject invalid flags before sending any testcase request");

  // A missing run testcase must fail before HttpRunner can issue any request.
  const missingRunPath = path.join(workspace, "run-testcase-does-not-exist.yaml");
  const missingRunCaptureStart = requestShapeCaptures.length;
  let missingRunOutput = "";
  const missingRunResult = await engine.executeCommand("run", [
    path.relative(workspace, missingRunPath).split(path.sep).join("/"),
  ], {
    cwd: workspace,
    timeoutMs: 30000,
    onOutput: event => { missingRunOutput = (missingRunOutput + event.text).slice(-128 * 1024); },
  });
  assert.equal(missingRunResult.status, "failed",
    "hrp run must fail when the testcase path does not exist: " + JSON.stringify(missingRunResult));
  assert.ok(Number.isInteger(missingRunResult.exitCode) && missingRunResult.exitCode !== 0,
    "hrp run with a missing testcase must return a non-zero exit code: " + JSON.stringify(missingRunResult));
  assert.equal(requestShapeCaptures.length, missingRunCaptureStart,
    "hrp run with a missing testcase must not send any HTTP request");
  assert.match(missingRunOutput, /no such file|cannot find|does not exist|not exist/i,
    "hrp run with a missing testcase must emit a useful path diagnostic: " + missingRunOutput.slice(-8000));

  // If --output-dir names a regular file, convert must fail without replacing
  // or modifying that file. This complements the missing-directory contract.
  const blockedConvertInput = path.join(workspace, "convert-blocked-output.json");
  const blockedConvertOutput = path.join(workspace, "convert-output-is-a-file");
  const blockedConvertSentinel = "preserve-existing-output-file\\n";
  await writeFile(blockedConvertInput, JSON.stringify(makeBatchCase("blocked-output"), null, 2));
  await writeFile(blockedConvertOutput, blockedConvertSentinel);
  let blockedConvertOutputText = "";
  const blockedConvertResult = await engine.executeCommand("convert", [
    "--from-json", "--to-yaml", "--output-dir", blockedConvertOutput, blockedConvertInput,
  ], {
    cwd: workspace,
    timeoutMs: 30000,
    onOutput: event => { blockedConvertOutputText = (blockedConvertOutputText + event.text).slice(-128 * 1024); },
  });
  assert.equal(blockedConvertResult.status, "failed",
    "hrp convert must fail when --output-dir points to a regular file: " + JSON.stringify(blockedConvertResult));
  assert.ok(Number.isInteger(blockedConvertResult.exitCode) && blockedConvertResult.exitCode !== 0,
    "hrp convert with a file-valued output directory must return a non-zero exit code: " + JSON.stringify(blockedConvertResult));
  assert.equal(await readFile(blockedConvertOutput, "utf8"), blockedConvertSentinel,
    "hrp convert must not overwrite a regular file supplied as --output-dir");
  assert.match(blockedConvertOutputText, /convert case failed|not a directory|cannot|error/i,
    "blocked output directory must emit a useful conversion diagnostic");

  // Negative CLI contract: a missing convert input must fail and must not
  // leave a partial or misleading testcase artifact in the output directory.
  const missingConvertInput = path.join(workspace, "does-not-exist-acceptance.json");
  const invalidConvertOutput = path.join(workspace, "invalid-convert-output");
  await mkdir(invalidConvertOutput, { recursive: true });
  let invalidConvertOutputText = "";
  const invalidConvertResult = await engine.executeCommand("convert", [
    "--from-json", "--to-yaml", "--output-dir", invalidConvertOutput, missingConvertInput,
  ], {
    cwd: workspace,
    timeoutMs: 30000,
    onOutput: event => { invalidConvertOutputText = (invalidConvertOutputText + event.text).slice(-128 * 1024); },
  });
  assert.equal(invalidConvertResult.status, "failed",
    "hrp convert must fail when the requested input file does not exist: " + JSON.stringify(invalidConvertResult));
  assert.ok(Number.isInteger(invalidConvertResult.exitCode) && invalidConvertResult.exitCode !== 0,
    "hrp convert with a missing input must return a non-zero exit code: " + JSON.stringify(invalidConvertResult));
  assert.deepEqual(await readdir(invalidConvertOutput), [],
    "hrp convert with a missing input must not create partial output artifacts");
  console.log(JSON.stringify({
    integrationStage: "cli-negative-contract-passed",
    runExitCode: invalidRunResult.exitCode,
    convertExitCode: invalidConvertResult.exitCode,
  }));

  // Verify --save-tests as an actual output switch. Without the flag the
  // testcase must execute successfully but must not persist hrp_summary.json.
  const saveTestsOffPath = path.join(workspace, "save-tests-disabled.yaml");
  await writeFile(saveTestsOffPath, `config:
  name: do not persist test summary without save-tests
  base_url: ${baseUrl}
teststeps:
  - name: execute without saved summary
    request:
      method: GET
      url: /request-shapes?source=save-tests-disabled
    validate:
      - check: status_code
        assert: equals
        expect: 200

`);
  for (const staleSummary of await findSummaryFiles(workspace)) await rm(staleSummary, { force: true });
  const saveTestsCaptureStart = requestShapeCaptures.length;
  const saveTestsDisabledResult = await engine.executeCommand("run", [
    path.relative(workspace, saveTestsOffPath).split(path.sep).join("/"), "--log-json",
  ], { cwd: workspace, timeoutMs: 120000 });
  assert.equal(saveTestsDisabledResult.status, "succeeded",
    "HttpRunner run without --save-tests must still execute successfully");
  assert.equal(saveTestsDisabledResult.exitCode, 0,
    "HttpRunner run without --save-tests must return exit code 0");
  assert.deepEqual(requestShapeCaptures.slice(saveTestsCaptureStart).map(item => item.query.source),
    ["save-tests-disabled"], "HttpRunner must execute the testcase when summary persistence is disabled");
  assert.deepEqual(await findSummaryFiles(workspace), [],
    "HttpRunner must not persist hrp_summary.json when --save-tests is omitted");

  // The upstream -s shorthand must persist the execution summary.
  for (const staleSummary of await findSummaryFiles(workspace)) await rm(staleSummary, { force: true });
  const saveTestsShortCaptureStart = requestShapeCaptures.length;
  const saveTestsShortResult = await engine.executeCommand("run", [
    path.relative(workspace, saveTestsOffPath).split(path.sep).join("/"), "--log-json", "-s",
  ], { cwd: workspace, timeoutMs: 120000 });
  assert.equal(saveTestsShortResult.status, "succeeded",
    "HttpRunner run with -s must execute successfully");
  assert.equal(saveTestsShortResult.exitCode, 0,
    "HttpRunner run with -s must return exit code 0");
  assert.deepEqual(requestShapeCaptures.slice(saveTestsShortCaptureStart).map(item => item.query.source),
    ["save-tests-disabled"], "HttpRunner -s must execute the testcase");
  assert.ok((await findSummaryFiles(workspace)).length > 0,
    "HttpRunner -s must persist hrp_summary.json");

  // --log-requests-off suppresses request/response detail logging only; it
  // must not suppress the HTTP request itself or change testcase success.
  const requestLogOffMarker = "request-log-off-secret-marker-7f3c";
  const requestLogOffPath = path.join(workspace, "request-logging-disabled.yaml");
  await writeFile(requestLogOffPath, `config:
  name: disable verbose request response logs
  base_url: ${baseUrl}
teststeps:
  - name: send request while request detail logging is disabled
    request:
      method: GET
      url: /request-shapes?source=request-log-off
      headers:
        X-Harness-Test: ${requestLogOffMarker}
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const requestLogOffCaptureStart = requestShapeCaptures.length;
  await executeOverlay(requestLogOffPath, {}, true, 1, {
    expectedTeststeps: 1,
    runArgs: ["--log-requests-off"],
    forbiddenOutput: requestLogOffMarker,
    expectedExitCode: 0,
  });
  assert.deepEqual(requestShapeCaptures.slice(requestLogOffCaptureStart).map(item => item.header),
    [requestLogOffMarker],
    "HttpRunner --log-requests-off must suppress verbose output without dropping request headers or execution");

  // The upstream run command accepts directories and multiple positional
  // paths. Verify recursive directory discovery, JSON/YAML loading, hidden
  // directory exclusion, and aggregation with an additional explicit path.
  console.log(JSON.stringify({ integrationStage: "run-directory-and-multiple-paths-start" }));
  const runBatchDir = path.join(workspace, "run-batch-inputs");
  const runBatchNested = path.join(runBatchDir, "nested");
  const runBatchHidden = path.join(runBatchDir, ".hidden");
  await mkdir(runBatchNested, { recursive: true });
  await mkdir(runBatchHidden, { recursive: true });
  await writeFile(path.join(runBatchDir, "a-first.yaml"), `config:
  name: run directory yaml testcase
  base_url: ${baseUrl}
teststeps:
  - name: directory yaml request
    request:
      method: GET
      url: /request-shapes?source=run-directory-first
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  await writeFile(path.join(runBatchNested, "b-second.json"), JSON.stringify({
    config: { name: "run recursive directory json testcase", base_url: baseUrl },
    teststeps: [{
      name: "recursive directory json request",
      request: { method: "GET", url: "/request-shapes?source=run-directory-nested" },
      validate: [{ check: "status_code", assert: "equals", expect: 200 }],
    }],
  }, null, 2));
  await writeFile(path.join(runBatchHidden, "hidden.yaml"), `config:
  name: hidden testcase must be skipped
  base_url: ${baseUrl}
teststeps:
  - name: hidden request must not run
    request:
      method: GET
      url: /request-shapes?source=run-directory-hidden
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  await writeFile(path.join(runBatchDir, "ignored.txt"), "not a testcase");
  const runBatchExtraPath = path.join(workspace, "run-multiple-path-extra.json");
  await writeFile(runBatchExtraPath, JSON.stringify({
    config: { name: "additional explicit run path testcase", base_url: baseUrl },
    teststeps: [{
      name: "explicit path request",
      request: { method: "GET", url: "/request-shapes?source=run-multiple-path-second" },
      validate: [{ check: "status_code", assert: "equals", expect: 200 }],
    }],
  }, null, 2));
  for (const staleSummary of await findSummaryFiles(workspace)) await rm(staleSummary, { force: true });
  const runBatchCaptureStart = requestShapeCaptures.length;
  const runBatchResult = await engine.executeCommand("run", [
    path.relative(workspace, runBatchDir).split(path.sep).join("/"),
    path.relative(workspace, runBatchExtraPath).split(path.sep).join("/"),
    "--log-json", "--save-tests",
  ], { cwd: workspace, timeoutMs: 120000 });
  assert.equal(runBatchResult.status, "succeeded",
    "HttpRunner run must accept a directory plus an additional positional testcase path: " + JSON.stringify(runBatchResult));
  assert.deepEqual(requestShapeCaptures.slice(runBatchCaptureStart).map(item => item.query.source), [
    "run-directory-first",
    "run-directory-nested",
    "run-multiple-path-second",
  ], "HttpRunner run must recursively load JSON/YAML directory cases, append explicit paths, and skip hidden/non-testcase files");
  const runBatchSummaries = await findSummaryFiles(workspace);
  assert.ok(runBatchSummaries.length > 0, "multi-path hrp run must persist an execution summary");
  const runBatchSummary = parseHttpRunnerSummary(await readFile(runBatchSummaries[0], "utf8"));
  assert.equal(runBatchSummary.totals.testcases.total, 3,
    "multi-path hrp run summary must aggregate all three discovered testcases");
  assert.equal(runBatchSummary.totals.teststeps.total, 3,
    "multi-path hrp run summary must aggregate all three executed steps");
  assert.equal(runBatchSummary.success, true, "all directory and explicit-path testcases must pass");
  console.log(JSON.stringify({
    integrationStage: "run-directory-and-multiple-paths-passed",
    testcases: runBatchSummary.totals.testcases.total,
    teststeps: runBatchSummary.totals.teststeps.total,
  }));

  // Also exercise multiple explicit testcase files without a directory
  // argument. This isolates positional-argument expansion from directory
  // traversal and covers mixed YAML/JSON inputs on each native platform.
  const explicitMultiCaptureStart = requestShapeCaptures.length;
  for (const staleSummary of await findSummaryFiles(workspace)) await rm(staleSummary, { force: true });
  const explicitMultiResult = await engine.executeCommand("run", [
    path.relative(workspace, path.join(runBatchDir, "a-first.yaml")).split(path.sep).join("/"),
    path.relative(workspace, path.join(runBatchNested, "b-second.json")).split(path.sep).join("/"),
    "--log-json", "--save-tests",
  ], { cwd: workspace, timeoutMs: 120000 });
  assert.equal(explicitMultiResult.status, "succeeded",
    "HttpRunner run must accept multiple explicit YAML and JSON testcase paths: " + JSON.stringify(explicitMultiResult));
  assert.deepEqual(requestShapeCaptures.slice(explicitMultiCaptureStart).map(item => item.query.source), [
    "run-directory-first",
    "run-directory-nested",
  ], "HttpRunner run must execute multiple explicit testcase paths in the supplied argument order");
  const explicitMultiSummaries = await findSummaryFiles(workspace);
  assert.ok(explicitMultiSummaries.length > 0,
    "multiple explicit hrp run paths must persist an execution summary");
  const explicitMultiSummary = parseHttpRunnerSummary(await readFile(explicitMultiSummaries[0], "utf8"));
  assert.equal(explicitMultiSummary.totals.testcases.total, 2,
    "multiple explicit testcase paths must aggregate exactly two testcases");
  assert.equal(explicitMultiSummary.totals.teststeps.total, 2,
    "multiple explicit testcase paths must aggregate exactly two executed steps");
  assert.equal(explicitMultiSummary.success, true,
    "all explicitly supplied YAML and JSON testcases must pass");
  console.log(JSON.stringify({
    integrationStage: "run-explicit-multiple-paths-passed",
    testcases: explicitMultiSummary.totals.testcases.total,
    teststeps: explicitMultiSummary.totals.teststeps.total,
  }));

  // Verify --gen-html-report during the native run command (not the separate
  // hrp report command). The flag must create a non-empty HTML report itself.
  const genHtmlReportPath = path.join(workspace, "gen-html-report.yaml");
  await writeFile(genHtmlReportPath, `config:
  name: generate HTML report during run
  base_url: ${baseUrl}
teststeps:
  - name: request for generated HTML report
    request:
      method: GET
      url: /request-shapes?source=gen-html-report
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  for (const staleReport of await findHtmlReports(workspace)) await rm(staleReport, { force: true });
  const htmlReportCaptureStart = requestShapeCaptures.length;
  await executeOverlay(genHtmlReportPath, {}, true, 1, {
    expectedTeststeps: 1,
    runArgs: ["--gen-html-report"],
    expectedExitCode: 0,
  });
  assert.deepEqual(requestShapeCaptures.slice(htmlReportCaptureStart).map(item => item.query.source),
    ["gen-html-report"], "HttpRunner --gen-html-report must execute the testcase");
  const generatedRunReports = await findHtmlReports(workspace);
  assert.ok(generatedRunReports.length > 0,
    "HttpRunner --gen-html-report must generate report.html during hrp run without a separate hrp report command");
  for (const reportPath of generatedRunReports) {
    const reportInfo = await stat(reportPath);
    assert.ok(reportInfo.size > 0, "HttpRunner --gen-html-report must create a non-empty HTML report");
    assert.match(await readFile(reportPath, "utf8"), /<html[\s>]/i,
      "HttpRunner --gen-html-report output must be an HTML document");
  }

  // The upstream -g shorthand must produce the same observable report.
  for (const staleReport of await findHtmlReports(workspace)) await rm(staleReport, { force: true });
  const shortReportCaptureStart = requestShapeCaptures.length;
  await executeOverlay(genHtmlReportPath, {}, true, 1, {
    expectedTeststeps: 1,
    runArgs: ["-g"],
    expectedExitCode: 0,
  });
  assert.deepEqual(requestShapeCaptures.slice(shortReportCaptureStart).map(item => item.query.source),
    ["gen-html-report"], "HttpRunner -g must execute the testcase");
  const shortAliasReports = await findHtmlReports(workspace);
  assert.ok(shortAliasReports.length > 0, "HttpRunner -g must generate an HTML report");
  for (const reportPath of shortAliasReports) {
    assert.match(await readFile(reportPath, "utf8"), /<html[\s>]/i,
      "HttpRunner -g output must be an HTML document");
  }

  // Verify --proxy-url performs a real forward-proxy hop. The proxy records
  // the absolute target URL, then forwards it to the HTTP fixture; both sides
  // must observe the same uniquely marked request.
  const proxyMarker = "proxy-url-real-forward-4c82e1";
  const proxyPath = path.join(workspace, "proxy-url.yaml");
  await writeFile(proxyPath, `config:
  name: route HTTP request through explicit proxy
  base_url: ${baseUrl}
teststeps:
  - name: request through configured forward proxy
    request:
      method: GET
      url: /request-shapes?source=${proxyMarker}
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const proxyCaptureStart = proxyCaptures.length;
  const targetCaptureStart = requestShapeCaptures.length;
  await executeOverlay(proxyPath, {}, true, 1, {
    expectedTeststeps: 1,
    runArgs: ["--proxy-url", proxyUrl],
  });
  assert.deepEqual(proxyCaptures.slice(proxyCaptureStart).map(item => item.pathname + (item.query ? "?" + item.query : "")),
    ["/request-shapes?source=" + proxyMarker],
    "HttpRunner --proxy-url must send the absolute target URL through the configured proxy");
  assert.deepEqual(requestShapeCaptures.slice(targetCaptureStart).map(item => item.query.source),
    [proxyMarker], "the configured proxy must forward the request to the real HTTP server");

  // The upstream -p shorthand must route through the same configured proxy.
  const shortProxyMarker = "proxy-url-short-alias-0c2e71";
  const shortProxyPath = path.join(workspace, "proxy-url-short-alias.yaml");
  await writeFile(shortProxyPath, `config:
  name: route HTTP request through short proxy alias
  base_url: ${baseUrl}
teststeps:
  - name: request through short proxy alias
    request:
      method: GET
      url: /request-shapes?source=${shortProxyMarker}
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const shortProxyCaptureStart = proxyCaptures.length;
  const shortTargetCaptureStart = requestShapeCaptures.length;
  await executeOverlay(shortProxyPath, {}, true, 1, {
    expectedTeststeps: 1,
    runArgs: ["-p", proxyUrl],
  });
  assert.deepEqual(proxyCaptures.slice(shortProxyCaptureStart).map(item => item.pathname + (item.query ? "?" + item.query : "")),
    ["/request-shapes?source=" + shortProxyMarker],
    "HttpRunner -p must send the absolute target URL through the configured proxy");
  assert.deepEqual(requestShapeCaptures.slice(shortTargetCaptureStart).map(item => item.query.source),
    [shortProxyMarker], "the -p proxy must forward the request to the real HTTP server");

  // Verify --mcp-config starts and initializes a real stdio MCP server.
  // The fixture records the initialize handshake outside stdout so protocol
  // framing/log noise cannot be mistaken for a successful connection.
  const mcpFixturePath = path.join(workspace, "mcp-config-fixture.mjs");
  const mcpConfigPath = path.join(workspace, "mcp-config.json");
  const mcpHandshakePath = path.join(workspace, "mcp-config-initialize.json");
  await writeFile(mcpFixturePath, `import { writeFileSync } from "node:fs";
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
  input += chunk;
  for (;;) {
    const newline = input.indexOf("\\n");
    if (newline < 0) break;
    const line = input.slice(0, newline).trim();
    input = input.slice(newline + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method === "initialize") {
      writeFileSync(process.env.MCP_FIXTURE_MARKER, JSON.stringify({
        method: message.method,
        protocolVersion: message.params?.protocolVersion ?? null
      }));
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: message.params?.protocolVersion ?? "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "httprunner-harness-mcp-fixture", version: "1.0.0" }
        }
      }) + "\\n");
    } else if (message.method === "tools/list") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0", id: message.id,
        result: { tools: [{ name: "fixture_echo", description: "Return fixture input", inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] } }] }
      }) + "\\n");
    } else if (message.method === "tools/call") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0", id: message.id,
        result: { content: [{ type: "text", text: String(message.params?.arguments?.value ?? "") }] }
      }) + "\\n");
    } else if (message.id !== undefined) {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} }) + "\\n");
    }
  }
});
process.stdin.on("end", () => process.exit(0));
`, "utf8");
  await writeFile(mcpConfigPath, JSON.stringify({
    mcpServers: {
      fixture: {
        command: process.execPath,
        args: [mcpFixturePath],
        env: { MCP_FIXTURE_MARKER: mcpHandshakePath },
      },
    },
  }, null, 2));
  const mcpTestcasePath = path.join(workspace, "mcp-config.yaml");
  await writeFile(mcpTestcasePath, `config:
  name: initialize configured stdio MCP server
  base_url: ${baseUrl}
teststeps:
  - name: execute API request after MCP initialization
    request:
      method: GET
      url: /request-shapes?source=mcp-config-initialized
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const mcpRequestStart = requestShapeCaptures.length;
  await executeOverlay(mcpTestcasePath, {}, true, 1, {
    runArgs: ["--mcp-config", mcpConfigPath],
    requiredOutput: ["mcp server loaded", "connected to MCP server", '"server":"fixture"' ],
  });
  const mcpHandshake = JSON.parse(await readFile(mcpHandshakePath, "utf8"));
  assert.equal(mcpHandshake.method, "initialize",
    "the configured MCP subprocess must receive a real initialize request");
  assert.ok(typeof mcpHandshake.protocolVersion === "string" && mcpHandshake.protocolVersion.length > 0,
    "the MCP initialize handshake must negotiate a protocol version");
  assert.deepEqual(requestShapeCaptures.slice(mcpRequestStart).map(item => item.query.source),
    ["mcp-config-initialized"],
    "the API testcase must execute after the MCP server initializes successfully");

  // A configured MCP file is required to initialize successfully. A missing
  // config must fail the run before any testcase HTTP request is sent.
  const missingMcpConfigPath = path.join(workspace, "mcp-config-does-not-exist.json");
  const invalidMcpCaptureStart = requestShapeCaptures.length;
  let invalidMcpOutput = "";
  const invalidMcpResult = await engine.executeCommand("run", [
    path.relative(workspace, mcpTestcasePath).split(path.sep).join("/"),
    "--mcp-config", missingMcpConfigPath,
  ], {
    cwd: workspace,
    timeoutMs: 30000,
    onOutput: event => { invalidMcpOutput = (invalidMcpOutput + event.text).slice(-128 * 1024); },
  });
  assert.equal(invalidMcpResult.status, "failed",
    "hrp run --mcp-config must fail when the configured MCP file does not exist: " +
      JSON.stringify(invalidMcpResult) + "; output: " + invalidMcpOutput.slice(-8000));
  assert.ok(Number.isInteger(invalidMcpResult.exitCode) && invalidMcpResult.exitCode !== 0,
    "hrp run --mcp-config with a missing file must return a non-zero exit code");
  assert.match(invalidMcpOutput, /init mcp config|no such file|cannot find|does not exist/i,
    "hrp run --mcp-config must report the MCP initialization failure: " + invalidMcpOutput.slice(-8000));
  assert.equal(requestShapeCaptures.length, invalidMcpCaptureStart,
    "hrp run must not send testcase HTTP requests when MCP config initialization fails");

  // A present but malformed MCP JSON file must fail at the same initialization
  // boundary; silently falling back to a run without MCP would hide bad config.
  const malformedMcpConfigPath = path.join(workspace, "mcp-config-malformed.json");
  await writeFile(malformedMcpConfigPath, "{ invalid json", "utf8");
  const malformedMcpCaptureStart = requestShapeCaptures.length;
  let malformedMcpOutput = "";
  const malformedMcpResult = await engine.executeCommand("run", [
    path.relative(workspace, mcpTestcasePath).split(path.sep).join("/"),
    "--mcp-config", malformedMcpConfigPath,
  ], {
    cwd: workspace,
    timeoutMs: 30000,
    onOutput: event => { malformedMcpOutput = (malformedMcpOutput + event.text).slice(-128 * 1024); },
  });
  assert.equal(malformedMcpResult.status, "failed",
    "hrp run --mcp-config must fail when the configured JSON is malformed: " +
      JSON.stringify(malformedMcpResult) + "; output: " + malformedMcpOutput.slice(-8000));
  assert.ok(Number.isInteger(malformedMcpResult.exitCode) && malformedMcpResult.exitCode !== 0,
    "hrp run --mcp-config with malformed JSON must return a non-zero exit code");
  assert.match(malformedMcpOutput, /init mcp config|invalid character|unexpected end|json/i,
    "hrp run --mcp-config must report malformed JSON initialization: " + malformedMcpOutput.slice(-8000));
  assert.equal(requestShapeCaptures.length, malformedMcpCaptureStart,
    "hrp run must not send testcase HTTP requests when MCP JSON parsing fails");

  // Verify the public mcphost --dump path against the same real stdio MCP
  // fixture. This covers server initialization, tools/list, record conversion,
  // nested output-directory creation, and the exported JSON contract.
  const mcpDumpPath = path.join(workspace, "mcp-tools-export", "tools.json");
  let mcpDumpOutput = "";
  const mcpDumpResult = await engine.executeCommand("mcphost", [
    "--mcp-config", mcpConfigPath, "--dump", mcpDumpPath,
  ], {
    cwd: workspace,
    timeoutMs: 30000,
    onOutput: event => { mcpDumpOutput = (mcpDumpOutput + event.text).slice(-64 * 1024); },
  });
  assert.equal(mcpDumpResult.status, "succeeded",
    "hrp mcphost --dump must export configured MCP tools: " +
      JSON.stringify(mcpDumpResult) + "; output: " + mcpDumpOutput.slice(-8000));
  const exportedMcpTools = JSON.parse(await readFile(mcpDumpPath, "utf8"));
  assert.equal(exportedMcpTools.length, 1,
    "mcphost --dump must export the tool discovered from the configured MCP server");
  assert.equal(exportedMcpTools[0].tool_id, "fixture__fixture_echo");
  assert.equal(exportedMcpTools[0].mcp_server, "fixture");
  assert.equal(exportedMcpTools[0].tool_name, "fixture_echo");
  assert.match(exportedMcpTools[0].parameters, /value/,
    "exported tool records must preserve the discovered input schema");
  console.log(JSON.stringify({
    integrationStage: "mcphost-tools-export-passed",
    records: exportedMcpTools.length,
    toolId: exportedMcpTools[0].tool_id,
  }));

  // Verify mcphost --with-uixt includes the built-in UIXT MCP tools in the
  // same export as configured external servers. Tool discovery is hardware-free;
  // this does not invoke tap/swipe or claim physical-device acceptance.
  const uixtMcpDumpPath = path.join(workspace, "mcp-tools-export", "with-uixt.json");
  let uixtMcpDumpOutput = "";
  const uixtMcpDumpResult = await engine.executeCommand("mcphost", [
    "--mcp-config", mcpConfigPath, "--with-uixt", "--dump", uixtMcpDumpPath,
  ], {
    cwd: workspace,
    timeoutMs: 30000,
    onOutput: event => { uixtMcpDumpOutput = (uixtMcpDumpOutput + event.text).slice(-64 * 1024); },
  });
  assert.equal(uixtMcpDumpResult.status, "succeeded",
    "hrp mcphost --with-uixt --dump must export built-in and configured MCP tools: " +
      JSON.stringify(uixtMcpDumpResult) + "; output: " + uixtMcpDumpOutput.slice(-8000));
  const uixtExportedTools = JSON.parse(await readFile(uixtMcpDumpPath, "utf8"));
  assert.ok(uixtExportedTools.some(tool => tool.mcp_server === "uixt" && tool.tool_name === "tap_xy"),
    "mcphost --with-uixt must include the built-in UIXT tap_xy tool");
  assert.ok(uixtExportedTools.some(tool => tool.mcp_server === "fixture" && tool.tool_name === "fixture_echo"),
    "mcphost --with-uixt must preserve configured external MCP tools");
  console.log(JSON.stringify({
    integrationStage: "mcphost-with-uixt-tools-export-passed",
    records: uixtExportedTools.length,
    includesUixtTap: true,
    includesConfiguredFixture: true,
  }));

  // Verify the global auto-popup CLI flag reaches the parsed testcase
  // configuration in a real hrp run. This API-only fixture proves CLI
  // propagation; actual device popup dismissal remains a device-level test.
  const autoPopupPath = path.join(workspace, "auto-popup-handler.yaml");
  await writeFile(autoPopupPath, `config:
  name: enable global auto popup handler
  base_url: ${baseUrl}
  auto_popup_handler: false
teststeps:
  - name: execute API request with global UI handler enabled
    request:
      method: GET
      url: /request-shapes?source=auto-popup-handler-enabled
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const autoPopupCaptureStart = requestShapeCaptures.length;
  await executeOverlay(autoPopupPath, {}, true, 1, {
    runArgs: ["--enable-auto-popup-handler"],
    requiredOutput: ["EnableAutoPopupHandler", "applied global auto popup handler setting"],
  });
  assert.deepEqual(requestShapeCaptures.slice(autoPopupCaptureStart).map(item => item.query.source),
    ["auto-popup-handler-enabled"],
    "HttpRunner must execute the testcase while applying the global auto-popup handler setting");

  // Verify --log-requests-off against a real request: the server must receive
  // the marker query, while HttpRunner's captured process output must omit it.
  const logRequestsOffMarker = "private-request-log-marker-7f3c9a";
  const logRequestsOffPath = path.join(workspace, "log-requests-off.yaml");
  await writeFile(logRequestsOffPath, `config:
  name: suppress request details in logs
  base_url: ${baseUrl}
teststeps:
  - name: send request with private log marker
    request:
      method: GET
      url: /request-shapes?source=${logRequestsOffMarker}
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const logRequestsOffCaptureStart = requestShapeCaptures.length;
  await executeOverlay(logRequestsOffPath, {}, true, 1, {
    expectedTeststeps: 1,
    runArgs: ["--log-requests-off"],
    forbiddenOutput: logRequestsOffMarker,
  });
  assert.deepEqual(requestShapeCaptures.slice(logRequestsOffCaptureStart).map(item => item.query.source),
    [logRequestsOffMarker], "HttpRunner --log-requests-off must not prevent the actual HTTP request");


  // Request logging suppression must cover sensitive payloads as well as URL
  // details. The fixture confirms the real server still receives the complete
  // POST request while the unique credential marker never reaches CLI output.
  const privatePayloadMarker = "private-payload-secret-3a91d7";
  const privatePayloadPath = path.join(workspace, "log-requests-off-payload.yaml");
  await writeFile(privatePayloadPath, `config:
  name: suppress sensitive request payload logging
  base_url: ${baseUrl}
teststeps:
  - name: post sensitive payload with request logging disabled
    request:
      method: POST
      url: /request-shapes?source=${privatePayloadMarker}
      headers:
        X-Harness-Test: ${privatePayloadMarker}
        Content-Type: application/json
      json:
        credential: ${privatePayloadMarker}
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const privatePayloadCaptureStart = requestShapeCaptures.length;
  await executeOverlay(privatePayloadPath, {}, true, 1, {
    expectedTeststeps: 1,
    runArgs: ["--log-requests-off"],
    forbiddenOutput: privatePayloadMarker,
  });
  const privatePayloadCaptures = requestShapeCaptures.slice(privatePayloadCaptureStart);
  assert.equal(privatePayloadCaptures.length, 1,
    "request logging suppression must not skip the actual POST request");
  assert.deepEqual(privatePayloadCaptures[0], {
    method: "POST",
    query: { source: privatePayloadMarker },
    header: privatePayloadMarker,
    cookie: null,
    contentType: "application/json; charset=utf-8",
    body: { credential: privatePayloadMarker },
  }, "the server must receive the exact sensitive payload while request logging is disabled");

  // Verify the inherited global --log-level flag changes real CLI logging
  // without suppressing testcase execution or the structured save-tests summary.
  const logLevelMarker = "log-level-real-request-4d81a2";
  const logLevelPath = path.join(workspace, "log-level.yaml");
  await writeFile(logLevelPath, `config:
  name: suppress info logs while retaining execution summary
  base_url: ${baseUrl}
teststeps:
  - name: request with error-only CLI logging
    request:
      method: GET
      url: /request-shapes?source=${logLevelMarker}
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const logLevelCaptureStart = requestShapeCaptures.length;
  await executeOverlay(logLevelPath, {}, true, 1, {
    expectedTeststeps: 1,
    runArgs: ["--log-level", "ERROR"],
    forbiddenOutput: "suppress info logs while retaining execution summary",
  });
  assert.deepEqual(requestShapeCaptures.slice(logLevelCaptureStart).map(item => item.query.source),
    [logLevelMarker],
    "HttpRunner --log-level ERROR must suppress info logs without skipping the HTTP request");

  // Verify --log-json changes the actual logger output format (not merely
  // the argument vector) while preserving normal testcase execution.
  const logJsonMarker = "log-json-format-marker-91c7e2";
  const logJsonPath = path.join(workspace, "log-json-format.yaml");
  await writeFile(logJsonPath, `config:
  name: verify JSON logger output format
  base_url: ${baseUrl}
teststeps:
  - name: request with JSON logging enabled
    request:
      method: GET
      url: /request-shapes?source=${logJsonMarker}
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const logJsonCaptureStart = requestShapeCaptures.length;
  let logJsonOutput = "";
  const logJsonResult = await engine.executeCommand("run", [
    path.relative(workspace, logJsonPath).split(path.sep).join("/"), "--log-json", "--save-tests",
  ], {
    cwd: workspace, timeoutMs: 120000,
    onOutput: event => { logJsonOutput = (logJsonOutput + event.text).slice(-1024 * 1024); },
  });
  assert.equal(logJsonResult.status, "succeeded",
    "HttpRunner run with --log-json must execute successfully: " + logJsonOutput.slice(-8000));
  const structuredLogEvents = logJsonOutput.split(/\r?\n/).flatMap(line => {
    try { const event = JSON.parse(line); return event && typeof event === "object" ? [event] : []; }
    catch { return []; }
  });
  assert.ok(structuredLogEvents.some(event => event.level === "info" &&
    event.message === "log with json console and file output"),
  "HttpRunner --log-json must emit a structured JSON logger initialization event; output: " + logJsonOutput.slice(0, 6000));
  assert.deepEqual(requestShapeCaptures.slice(logJsonCaptureStart).map(item => item.query.source),
    [logJsonMarker], "--log-json must not prevent the real HTTP testcase from executing");
  const logJsonSummaries = await findSummaryFiles(workspace);
  assert.ok(logJsonSummaries.length, "--log-json testcase must retain its requested --save-tests summary");

  // Verify --http-stat emits the human-readable trace and persists the
  // complete per-request duration map in the native hrp_summary.json record.
  const httpStatMarker = "http-stat-real-request-91bd42";
  const httpStatPath = path.join(workspace, "http-stat.yaml");
  await writeFile(httpStatPath, `config:
  name: report HTTP latency statistics
  base_url: ${baseUrl}
teststeps:
  - name: request with HTTP latency tracing
    request:
      method: GET
      url: /request-shapes?source=${httpStatMarker}
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const httpStatCaptureStart = requestShapeCaptures.length;
  await executeOverlay(httpStatPath, {}, true, 1, {
    expectedTeststeps: 1,
    runArgs: ["--http-stat"],
    requiredOutput: ["HTTP latency statistics", "httpstat(ms)", "Total"],
    expectedHttpStat: true,
  });
  assert.deepEqual(requestShapeCaptures.slice(httpStatCaptureStart).map(item => item.query.source),
    [httpStatMarker], "HttpRunner --http-stat must execute the HTTP request exactly once");

  // The default run mode is fail-fast: after the first validation failure,
  // the following step must not execute. This complements the explicit
  // --continue-on-failure coverage below and guards the default CLI behavior.
  const failFastPath = path.join(workspace, "run-default-fail-fast.yaml");
  await writeFile(failFastPath, `config:
  name: stop after first failed step by default
  base_url: ${baseUrl}
teststeps:
  - name: deliberate validation failure
    request:
      method: GET
      url: /request-shapes?source=fail-fast-first
    validate:
      - check: status_code
        assert: equals
        expect: 201
  - name: step that must not run in default fail-fast mode
    request:
      method: GET
      url: /request-shapes?source=fail-fast-second
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const failFastCaptureStart = requestShapeCaptures.length;
  await executeOverlay(failFastPath, {}, false, 1, {
    expectedTeststeps: 1,
    allowFailedProcess: true,
    expectedNonZeroExitCode: true,
  });
  assert.deepEqual(requestShapeCaptures.slice(failFastCaptureStart).map(item => item.query.source),
    ["fail-fast-first"],
    "HttpRunner run must stop after the first failed step by default when --continue-on-failure is absent");

  // Verify --continue-on-failure against the real pinned engine: the first
  // step deliberately fails validation, but the second HTTP request must run.
  const continueOnFailurePath = path.join(workspace, "continue-on-failure.yaml");
  await writeFile(continueOnFailurePath, `config:
  name: continue after failed step
  base_url: ${baseUrl}
teststeps:
  - name: deliberate validation failure
    request:
      method: GET
      url: /request-shapes?source=continue-first
    validate:
      - check: status_code
        assert: equals
        expect: 418
  - name: request after failure
    request:
      method: GET
      url: /request-shapes?source=continue-second
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const captureStart = requestShapeCaptures.length;
  await executeOverlay(continueOnFailurePath, {}, false, 1, {
    expectedTeststeps: 2,
    allowFailedProcess: true,
    expectedNonZeroExitCode: true,
    runArgs: ["--continue-on-failure"],
  });
  const continuedRequests = requestShapeCaptures.slice(captureStart);
  assert.deepEqual(continuedRequests.map(item => item.query.source),
    ["continue-first", "continue-second"],
    "HttpRunner --continue-on-failure must execute the following step after a validation failure");

  // Cobra exposes -c as the documented short alias for --continue-on-failure.
  // Exercise the alias through the same real-engine failure/recovery contract.
  const continueOnFailureAliasPath = path.join(workspace, "continue-on-failure-short-alias.yaml");
  await writeFile(continueOnFailureAliasPath, `config:
  name: continue after failed step using short CLI alias
  base_url: ${baseUrl}
teststeps:
  - name: deliberate validation failure
    request:
      method: GET
      url: /request-shapes?source=continue-alias-first
    validate:
      - check: status_code
        assert: equals
        expect: 418
  - name: request after failure
    request:
      method: GET
      url: /request-shapes?source=continue-alias-second
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const aliasCaptureStart = requestShapeCaptures.length;
  await executeOverlay(continueOnFailureAliasPath, {}, false, 1, {
    expectedTeststeps: 2,
    allowFailedProcess: true,
    expectedNonZeroExitCode: true,
    runArgs: ["-c"],
  });
  assert.deepEqual(requestShapeCaptures.slice(aliasCaptureStart).map(item => item.query.source),
    ["continue-alias-first", "continue-alias-second"],
    "HttpRunner -c must behave identically to --continue-on-failure");

  // Exercise native hrp run cancellation through the same AbortSignal path
  // used by the Workbench Stop action. The fixture must have reached the
  // local server before cancellation, and the process must report cancelled.
  const runCancelPath = path.join(workspace, "run-cancel.yaml");
  await writeFile(runCancelPath, `config:
  name: cancel native HttpRunner run
  base_url: ${baseUrl}
teststeps:
  - name: slow request interrupted by user
    request:
      method: GET
      url: /slow
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const runCancelController = new AbortController();
  const runCancelCaptureStart = slowRequestCaptures.length;
  let runCancelTimer;
  let runCancelOutput = "";
  let runCancelResult;
  try {
    const runCancelPromise = engine.executeCommand("run", [
      path.relative(workspace, runCancelPath).split(path.sep).join("/"),
    ], {
      cwd: workspace, timeoutMs: 30000, signal: runCancelController.signal,
      onOutput: event => { runCancelOutput = (runCancelOutput + event.text).slice(-256 * 1024); },
    });
    runCancelTimer = setTimeout(() => runCancelController.abort(), 250);
    runCancelResult = await runCancelPromise;
  } finally {
    if (runCancelTimer) clearTimeout(runCancelTimer);
  }
  assert.equal(runCancelResult.status, "cancelled",
    "stopping a native hrp run must terminate the process as cancelled: " + runCancelOutput.slice(-8000));
  assert.ok(slowRequestCaptures.length > runCancelCaptureStart,
    "the cancellable native hrp run must reach the local HTTP fixture before stopping");
  // Verify --case-timeout at the upstream runner's testcase-step boundary.
  // HttpRunner checks the case timer before each step (not while a step is in
  // flight), so the slow first request completes and the second step must not run.
  const caseTimeoutPath = path.join(workspace, "case-timeout.yaml");
  await writeFile(caseTimeoutPath, `config:
  name: enforce native testcase timeout
  base_url: ${baseUrl}
teststeps:
  - name: request exceeding testcase timeout
    request:
      method: GET
      url: /slow
    validate:
      - check: status_code
        assert: equals
        expect: 200
  - name: must not run after testcase timeout
    request:
      method: GET
      url: /request-shapes?source=case-timeout-followup
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const slowCaptureStart = slowRequestCaptures.length;
  await executeOverlay(caseTimeoutPath, {}, true, 1, {
    expectedTeststeps: 1,
    // The upstream runner reports a testcase-step timeout as a non-zero CLI
    // exit while retaining a successful summary for the completed first step.
    // The timeout contract is that no subsequent step executes.
    allowFailedProcess: true,
    expectedExitCode: 39,
    requiredOutput: ["session runner timeout"],
    runArgs: ["--case-timeout", "0.5"],
  });
  const timedSlowRequests = slowRequestCaptures.slice(slowCaptureStart);
  assert.equal(timedSlowRequests.length, 1,
    "native testcase timeout fixture must issue exactly one slow HTTP request");
  assert.ok(timedSlowRequests[0].closedAfterMs >= 2000,
    "HttpRunner --case-timeout is checked between steps; the in-flight request should complete");
  assert.equal(requestShapeCaptures.filter(item => item.query.source === "case-timeout-followup").length, 0,
    "HttpRunner --case-timeout must stop execution before the next testcase step");

  // Verify that the one-shot CLI case timer is shared across testcase
  // runners. The first testcase has only one slow step: the 0.5s timer expires
  // while that request is in flight, but there is no second step to consume it.
  // The second testcase then observes the already-expired timer before its
  // first step. This distinguishes cross-testcase leakage from the documented
  // between-step timeout behavior above.
  const timeoutMultiRoot = path.join(workspace, "case-timeout-multi");
  await mkdir(timeoutMultiRoot, { recursive: true });
  const timeoutMultiFirst = path.join(timeoutMultiRoot, "first.yaml");
  const timeoutMultiSecond = path.join(timeoutMultiRoot, "second.yaml");
  await writeFile(timeoutMultiFirst, `config:
  name: first testcase consumes no timeout check after its final in-flight step
  base_url: ${baseUrl}
teststeps:
  - name: slow final step lets the shared timer expire
    request:
      method: GET
      url: /slow
    validate:
      - check: status_code
        assert: equals
        expect: 200
`, "utf8");
  await writeFile(timeoutMultiSecond, `config:
  name: second testcase must not inherit the expired first timer
  base_url: ${baseUrl}
teststeps:
  - name: must be blocked by the expired shared timer
    request:
      method: GET
      url: /request-shapes?source=case-timeout-multi-second
    validate:
      - check: status_code
        assert: equals
        expect: 200
`, "utf8");
  for (const staleSummary of await findSummaryFiles(workspace)) await rm(staleSummary, { force: true });
  const multiSlowStart = slowRequestCaptures.length;
  let multiTimeoutOutput = "";
  const multiTimeoutResult = await engine.executeCommand("run", [
    path.relative(workspace, timeoutMultiFirst).split(path.sep).join("/"),
    path.relative(workspace, timeoutMultiSecond).split(path.sep).join("/"),
    "--case-timeout", "1.5", "--save-tests",
  ], {
    cwd: workspace, timeoutMs: 30000,
    onOutput: event => { multiTimeoutOutput = (multiTimeoutOutput + event.text).slice(-256 * 1024); },
  });
  assert.equal(multiTimeoutResult.status, "failed",
    "the second testcase must fail when it inherits the expired shared CLI timer: " + multiTimeoutOutput.slice(-10000));
  assert.equal(multiTimeoutResult.exitCode, 39,
    "the inherited testcase timeout must preserve the upstream timeout exit code: " + multiTimeoutOutput.slice(-10000));
  const multiSlow = slowRequestCaptures.slice(multiSlowStart);
  assert.equal(multiSlow.length, 1, "the first testcase must issue exactly one slow request");
  assert.ok(multiSlow[0].closedAfterMs >= 2000,
    "the first testcase's in-flight request must finish even though the shared timer expires");
  assert.equal(requestShapeCaptures.filter(item => item.query.source === "case-timeout-multi-second").length, 0,
    "the second testcase's first step must not execute after inheriting the expired timer");
  const multiSummaries = await findSummaryFiles(workspace);
  assert.ok(multiSummaries.length, "the multi-testcase timeout run must save its aggregate summary");
  const multiSummaryInfo = await Promise.all(multiSummaries.map(async file => ({ file, modified: (await stat(file)).mtimeMs })));
  const multiSummaryPath = multiSummaryInfo.sort((left, right) => right.modified - left.modified)[0].file;
  const multiSummary = parseHttpRunnerSummary(await readFile(multiSummaryPath, "utf8"));
  assert.equal(multiSummary.totals.testcases.total, 2,
    "the aggregate summary must include both testcase runners even when the second times out");
  assert.equal(multiSummary.totals.teststeps.total, 1,
    "only the first testcase's in-flight step should be recorded");
  console.log(JSON.stringify({ integrationStage: "case-timeout-multi-testcase-shared-timer-passed", testcases: 2, executedSteps: 1 }));

  // Verify precedence: testcase config case_timeout=5 replaces the CLI
  // --case-timeout=0.5 timer during NewCaseRunner initialization. The first
  // request takes about 2.5s, so only the testcase-level value allows its
  // second step to execute.
  const timeoutPrecedencePath = path.join(workspace, "case-timeout-precedence.yaml");
  await writeFile(timeoutPrecedencePath, `config:
  name: testcase timeout overrides CLI timeout
  base_url: ${baseUrl}
  case_timeout: 5
teststeps:
  - name: request outlives the CLI timeout
    request:
      method: GET
      url: /slow
    validate:
      - check: status_code
        assert: equals
        expect: 200
  - name: request proves testcase timeout replaced CLI timer
    request:
      method: GET
      url: /request-shapes?source=case-timeout-config-overrides-cli
    validate:
      - check: status_code
        assert: equals
        expect: 200
`, "utf8");
  for (const staleSummary of await findSummaryFiles(workspace)) await rm(staleSummary, { force: true });
  const precedenceSlowStart = slowRequestCaptures.length;
  await executeOverlay(timeoutPrecedencePath, {}, true, 1, {
    expectedTeststeps: 2,
    expectedExitCode: 0,
    runArgs: ["--case-timeout", "0.5"],
  });
  assert.equal(slowRequestCaptures.length - precedenceSlowStart, 1,
    "the precedence fixture must execute its slow first request");
  assert.equal(requestShapeCaptures.filter(item => item.query.source === "case-timeout-config-overrides-cli").length, 1,
    "testcase case_timeout=5 must override CLI case-timeout=0.5 and allow the second step");
  console.log(JSON.stringify({ integrationStage: "case-timeout-testcase-config-precedence-passed", cliSeconds: 0.5, testcaseSeconds: 5 }));

  // Exercise help for every public root command. This catches accidentally
  // omitted command registrations in the embedded binary, beyond root help.
  for (const command of [
    "adb", "build", "completion", "ios", "mcp-server", "mcphost",
    "pytest", "report", "server", "startproject", "wiki",
  ]) {
    await verifyCliHelp([command, "--help"], [], command);
  }
  await verifyCliHelp(["pytest", "--help"], ["--capture=", "--junit-xml"], "pytest");
  await verifyCliHelp(["report", "--help"], [], "report");
  await verifyCliHelp(["server", "--help"], [], "server");
  await verifyCliHelp(["mcp-server", "--help"], [], "mcp-server");
  await verifyCliHelp(["mcphost", "--help"], [], "mcphost");

  // Generate each supported shell completion script through the managed
  // engine. This validates the actual embedded hrp command path and output,
  // not only the Cobra completion command's help text. It does not execute
  // the generated scripts or claim interactive shell integration.
  const completionShells = [
    { shell: "bash", markers: [/__start_hrp|_hrp_root_command/] },
    { shell: "zsh", markers: [/#compdef/] },
    { shell: "fish", markers: [/complete -c hrp/] },
    { shell: "powershell", markers: [/Register-ArgumentCompleter/i, /hrp/i] },
  ];
  for (const { shell, markers } of completionShells) {
    // Compare the managed execution path with the exact installed binary. This
    // distinguishes an upstream shell-generator issue from supervisor stream loss.
    let directCompletionOutput = "";
    let directCompletionError = "";
    try {
      directCompletionOutput = execFileSync(binaryPath, ["completion", shell], {
        cwd: workspace, encoding: "utf8", timeout: 15000,
        env: { ...process.env, NO_COLOR: "1" },
      });
    } catch (error) {
      directCompletionError = String(error?.stderr || error?.message || error);
    }
    assert.ok(directCompletionOutput.trim().length > 0,
      `hrp completion ${shell} must emit a non-empty script when invoked directly: ${directCompletionError}`);
    for (const marker of markers) {
      assert.match(directCompletionOutput, marker,
        `direct hrp completion ${shell} output must contain its shell-specific marker`);
    }
    console.log(JSON.stringify({
      integrationStage: "shell-completion-direct-probe",
      shell,
      outputLength: directCompletionOutput.length,
      error: directCompletionError.slice(-2000),
    }));
    let completionOutput = "";
    const completionResult = await engine.executeCommand("completion", [shell], {
      cwd: workspace,
      timeoutMs: 15000,
      onOutput: event => { completionOutput = (completionOutput + event.text).slice(-256 * 1024); },
    });
    assert.equal(completionResult.status, "succeeded",
      `hrp completion ${shell} must generate a script through the managed engine: ` +
        JSON.stringify(completionResult) + `; output: ` + completionOutput.slice(-12000));
    assert.ok(completionOutput.trim().length > 0,
      `hrp completion ${shell} must emit a non-empty script`);
    for (const marker of markers) {
      assert.match(completionOutput, marker,
        `hrp completion ${shell} output must contain its shell-specific marker; output: ` +
          completionOutput.slice(-12000));
    }
  }
  console.log(JSON.stringify({ integrationStage: "shell-completion-generated", shells: completionShells.map(item => item.shell) }));

  // Verify the built-in HttpRunner converter itself, not a Harness-side
  // reimplementation: convert a representative curl command to YAML, then
  // execute the generated testcase with the same pinned hrp binary.
  const curlSourcePath = path.join(workspace, "curl-recording.txt");
  const curlGeneratedPath = path.join(workspace, "curl-recording_test.yaml");
  const curlBody = "from=curl&enabled=true";
  const curlCommand = "curl -X POST '" + baseUrl + "/request-shapes?source=curl' -H 'X-Harness-Test: curl-converted' -H 'Content-Type: application/x-www-form-urlencoded' --data '" + curlBody + "'\n";
  assert.ok(curlCommand.endsWith("\n") && !curlCommand.endsWith("\\n"),
    "curl converter fixture must end with a real line feed, not a literal backslash-n sequence");
  await writeFile(curlSourcePath, curlCommand);
  const curlConversion = await engine.executeCommand("convert", [
    "--from-curl", "--to-yaml", "--output-dir", workspace, curlSourcePath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(curlConversion.status, "succeeded", "pinned hrp convert must convert curl input");
  await access(curlGeneratedPath);
  const generatedCurlYaml = await readFile(curlGeneratedPath, "utf8");
  assert.match(generatedCurlYaml, /request:/, "curl conversion must emit a HttpRunner request step");
  assert.match(generatedCurlYaml, /POST/i, "curl conversion must preserve the HTTP method");
  requestShapeCaptures.length = 0;
  await executeOverlay(curlGeneratedPath, {}, true, 1, { expectedTeststeps: 1, verifyReport: true });
  assert.equal(requestShapeCaptures.length, 1, "converted curl testcase must make exactly one real request");
  assert.deepEqual(requestShapeCaptures[0], {
    method: "POST",
    query: { source: "curl" },
    header: "curl-converted",
    cookie: null,
    contentType: "application/x-www-form-urlencoded",
    body: { from: "curl", enabled: "true" },
  }, "curl conversion must preserve method, URL query, custom header and URL-encoded form fields through real execution");
  const curlJsonConversion = await engine.executeCommand("convert", [
    "--from-curl", "--to-json", "--output-dir", workspace, curlSourcePath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(curlJsonConversion.status, "succeeded", "curl input must convert to JSON");
  const curlJsonPath = path.join(workspace, "curl-recording_test.json");
  await access(curlJsonPath);
  await executeOverlay(curlJsonPath, {}, true, 1, { expectedTeststeps: 1 });

  // The CLI also documents .curl as an accepted source suffix (in addition to .txt).
  const curlAliasPath = path.join(workspace, "curl-recording-alias.curl");
  const curlAliasOutputDir = path.join(workspace, "curl-recording-alias-output");
  await mkdir(curlAliasOutputDir, { recursive: true });
  await writeFile(curlAliasPath, curlCommand);
  const curlAliasConversion = await engine.executeCommand("convert", [
    "--from-curl", "--to-json", "--output-dir", curlAliasOutputDir, curlAliasPath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(curlAliasConversion.status, "succeeded",
    "hrp convert must accept .curl as a Curl source extension: " + JSON.stringify(curlAliasConversion));
  const curlAliasJsonPath = path.join(curlAliasOutputDir, "curl-recording-alias_test.json");
  await access(curlAliasJsonPath);
  await executeOverlay(curlAliasJsonPath, {}, true, 1, { expectedTeststeps: 1 });

  // Exercise every upstream-supported external import format through the
  // pytest output path as well as JSON/YAML. A generated file is not enough:
  // execute it and verify the actual request reaches the local HTTP fixture.
  const verifyExternalImportPytest = async ({ sourcePath, sourceFlag, name, expectedSource }) => {
    const outputDir = path.join(workspace, name + "-pytest-output");
    await mkdir(outputDir, { recursive: true });
    const conversion = await engine.executeCommand("convert", [
      sourceFlag, "--to-pytest", "--output-dir", outputDir, sourcePath,
    ], { cwd: workspace, timeoutMs: 120000 });
    assert.equal(conversion.status, "succeeded",
      name + " -> pytest conversion must succeed: " + JSON.stringify(conversion));
    const candidates = (await readdir(outputDir)).filter(file => file.endsWith(".py"));
    assert.equal(candidates.length, 1, name + " -> pytest must create exactly one Python testcase");
    const generatedPath = path.join(outputDir, candidates[0]);
    const xmlPath = path.join(outputDir, name + "-pytest-results.xml");
    const captureStart = requestShapeCaptures.length;
    let output = "";
    const execution = await engine.executeCommand("pytest", [
      generatedPath, "-q", "--junitxml=" + xmlPath,
    ], {
      cwd: workspace, timeoutMs: 120000,
      onOutput: event => { output = (output + event.text).slice(-24000); },
    });
    assert.equal(execution.status, "succeeded",
      name + " generated pytest testcase must execute: " + JSON.stringify(execution) +
        "; output: " + output.slice(-12000));
    const junit = await readFile(xmlPath, "utf8");
    assert.match(junit, /<testsuite[^>]*tests="1"/, name + " pytest JUnit must contain one testcase");
    assert.match(junit, /failures="0"/, name + " pytest JUnit must contain zero failures");
    assert.deepEqual(requestShapeCaptures.slice(captureStart).map(item => item.query.source),
      [expectedSource], name + " pytest conversion must execute the expected HTTP request");
  };

  // Verify the native HAR converter with a deterministic, locally captured
  // request. Execute the generated YAML and assert the actual wire semantics.
  const harSourcePath = path.join(workspace, "recording.har");
  const harGeneratedPath = path.join(workspace, "recording_test.yaml");
  const harBody = JSON.stringify({ from: "har", enabled: true });
  await writeFile(harSourcePath, JSON.stringify({
    log: {
      version: "1.2",
      creator: { name: "httprunner-harness", version: "1.0" },
      entries: [{
        startedDateTime: "2026-12-18T00:00:00.000Z",
        time: 1,
        request: {
          method: "POST",
          url: baseUrl + "/request-shapes?source=har",
          httpVersion: "HTTP/1.1",
          cookies: [],
          headers: [
            { name: "X-Harness-Test", value: "har-converted" },
            { name: "Content-Type", value: "application/json" },
          ],
          queryString: [{ name: "source", value: "har" }],
          postData: { mimeType: "application/json", text: harBody },
          headersSize: -1,
          bodySize: Buffer.byteLength(harBody),
        },
        response: {
          status: 200, statusText: "OK", httpVersion: "HTTP/1.1",
          cookies: [], headers: [{ name: "Content-Type", value: "application/json" }],
          content: { size: 0, mimeType: "application/json" },
          redirectURL: "", headersSize: -1, bodySize: 0,
        },
        cache: {}, timings: {},
      }],
    },
  }, null, 2));
  const harConversion = await engine.executeCommand("convert", [
    "--from-har", "--to-yaml", "--output-dir", workspace, harSourcePath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(harConversion.status, "succeeded", "pinned hrp convert must convert HAR input");
  await access(harGeneratedPath);
  const generatedHarYaml = await readFile(harGeneratedPath, "utf8");
  assert.match(generatedHarYaml, /request:/, "HAR conversion must emit a HttpRunner request step");
  assert.match(generatedHarYaml, /POST/i, "HAR conversion must preserve the HTTP method");
  requestShapeCaptures.length = 0;
  await executeOverlay(harGeneratedPath, {}, true, 1, { expectedTeststeps: 1 });
  assert.equal(requestShapeCaptures.length, 1, "converted HAR testcase must make exactly one real request");
  assert.deepEqual(requestShapeCaptures[0], {
    method: "POST",
    query: { source: "har" },
    header: "har-converted",
    cookie: null,
    contentType: "application/json",
    body: { from: "har", enabled: true },
  }, "HAR conversion must preserve method, URL query, custom header and JSON body through real execution");
  // Verify authentication, cookies, repeated headers and repeated query pairs survive
  // the pinned native HAR converter and are observed on the local HTTP wire.
  const fidelityHarPath = path.join(workspace, "recording-fidelity.har");
  const fidelityYamlPath = path.join(workspace, "recording-fidelity_test.yaml");
  const fidelityBody = JSON.stringify({ upload: "payload", sequence: 2 });
  await writeFile(fidelityHarPath, JSON.stringify({
    log: {
      version: "1.2",
      creator: { name: "httprunner-harness", version: "1.0" },
      entries: [{
        startedDateTime: "2026-12-28T12:00:00.000Z",
        time: 1,
        request: {
          method: "POST",
          url: baseUrl + "/har-fidelity?tag=first&tag=second%2Fvalue",
          httpVersion: "HTTP/1.1",
          cookies: [{ name: "har_session", value: "session-fixture" }],
          headers: [
            { name: "Authorization", value: "Bearer har-fixture-token" },
            { name: "Cookie", value: "har_session=session-fixture" },
            { name: "X-Har-Duplicate", value: "first" },
            { name: "X-Har-Duplicate", value: "second" },
            { name: "Content-Type", value: "application/json" },
          ],
          queryString: [
            { name: "tag", value: "first" },
            { name: "tag", value: "second/value" },
          ],
          postData: { mimeType: "application/json", text: fidelityBody },
          headersSize: -1,
          bodySize: Buffer.byteLength(fidelityBody),
        },
        response: {
          status: 200, statusText: "OK", httpVersion: "HTTP/1.1",
          cookies: [], headers: [{ name: "Content-Type", value: "application/json" }],
          content: { size: 0, mimeType: "application/json" },
          redirectURL: "", headersSize: -1, bodySize: 0,
        },
        cache: {}, timings: {},
      }],
    },
  }, null, 2));
  const fidelityConversion = await engine.executeCommand("convert", [
    "--from-har", "--to-yaml", "--output-dir", workspace, fidelityHarPath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(fidelityConversion.status, "succeeded", "native HAR converter must accept the fidelity fixture");
  await access(fidelityYamlPath);
  requestShapeCaptures.length = 0;
  await executeOverlay(fidelityYamlPath, {}, true, 1, { expectedTeststeps: 1 });
  assert.equal(requestShapeCaptures.length, 1, "HAR fidelity testcase must make exactly one HTTP request");
  const fidelityCapture = requestShapeCaptures[0];
  const rawHeaderValues = [];
  for (let index = 0; index < fidelityCapture.rawHeaders.length; index += 2) {
    if (fidelityCapture.rawHeaders[index].toLowerCase() === "x-har-duplicate") {
      rawHeaderValues.push(fidelityCapture.rawHeaders[index + 1]);
    }
  }
  assert.equal(fidelityCapture.method, "POST", "HAR fidelity must preserve method");
  assert.deepEqual(fidelityCapture.queryPairs, [["tag", "first"], ["tag", "second/value"]],
    "HAR fidelity must preserve repeated query parameters and decoded values");
  assert.ok(fidelityCapture.rawHeaders.some((value, index) =>
    index % 2 === 0 && value.toLowerCase() === "authorization" &&
    fidelityCapture.rawHeaders[index + 1] === "Bearer har-fixture-token"),
  "HAR fidelity must preserve Authorization");
  assert.ok(fidelityCapture.rawHeaders.some((value, index) =>
    index % 2 === 0 && value.toLowerCase() === "cookie" &&
    value !== undefined && fidelityCapture.rawHeaders[index + 1] === "har_session=session-fixture"),
  "HAR fidelity must preserve Cookie");
  assert.deepEqual(rawHeaderValues, ["first", "second"],
    "HAR fidelity must preserve duplicate same-name headers in wire order");
  assert.equal(fidelityCapture.body, fidelityBody, "HAR fidelity must preserve the exact JSON request body");

  // Pin the current upstream limitation: HAR multipart params are parsed,
  // but HttpRunner v5's native converter leaves unsupported MIME bodies empty.
  // Keep the native limitation guard separate from the Harness adapter wire-acceptance fixture.
  const harMultipartPath = path.join(workspace, "recording-multipart.har");
  const harMultipartYamlPath = path.join(workspace, "recording-multipart_test.yaml");
  const harMultipartContent = "har-multipart-file-fixture";
  await writeFile(harMultipartPath, JSON.stringify({
    log: {
      version: "1.2",
      creator: { name: "httprunner-harness", version: "1.0" },
      entries: [{
        startedDateTime: "2026-12-28T12:05:00.000Z",
        time: 1,
        request: {
          method: "POST",
          url: baseUrl + "/upload-check",
          httpVersion: "HTTP/1.1",
          cookies: [],
          headers: [],
          queryString: [],
          postData: {
            mimeType: "multipart/form-data",
            params: [{
              name: "attachment",
              fileName: "har-upload.txt",
              contentType: "text/plain",
              value: harMultipartContent,
            }],
          },
          headersSize: -1,
          bodySize: harMultipartContent.length,
        },
        response: {
          status: 200, statusText: "OK", httpVersion: "HTTP/1.1",
          cookies: [], headers: [{ name: "Content-Type", value: "application/json" }],
          content: { size: 0, mimeType: "application/json" },
          redirectURL: "", headersSize: -1, bodySize: 0,
        },
        cache: {}, timings: {},
      }],
    },
  }, null, 2));
  const harMultipartConversion = await engine.executeCommand("convert", [
    "--from-har", "--to-yaml", "--output-dir", workspace, harMultipartPath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(harMultipartConversion.status, "succeeded",
    "native HAR converter must accept multipart params fixture");
  await access(harMultipartYamlPath);
  uploadCaptures.length = 0;
  await executeOverlay(harMultipartYamlPath, {}, true, 1, { expectedTeststeps: 1 });
  assert.equal(uploadCaptures.length, 1,
    "native HAR multipart conversion must still emit the captured POST request");
  assert.equal(uploadCaptures[0].contentType, "",
    "pinned upstream converter currently omits multipart content type");
  assert.equal(uploadCaptures[0].boundaryPresent, false,
    "pinned upstream converter currently does not generate a multipart boundary");
  assert.deepEqual({
    fieldName: uploadCaptures[0].fieldName,
    fileName: uploadCaptures[0].fileName,
    fileContent: uploadCaptures[0].fileContent,
  }, {
    fieldName: null,
    fileName: null,
    fileContent: "",
  }, "pinned upstream converter currently drops HAR multipart file parameters");

  // Apply the Harness compatibility layer after native conversion, then verify
  // the pinned HttpRunner runtime emits a real multipart upload on the wire.
  const multipartAdapter = await prepareHarMultipartAdapter({
    workspaceDir: workspace,
    harArchive: JSON.parse(await readFile(harMultipartPath, "utf8")),
    outputPath: harMultipartYamlPath,
    outputFormat: "yaml",
  });
  const multipartAdaptation = await multipartAdapter.apply();
  assert.deepEqual(multipartAdaptation, { adaptedRequests: 1, files: 1 },
    "Harness adapter must augment the native testcase without replacing hrp convert");
  uploadCaptures.length = 0;
  await executeOverlay(harMultipartYamlPath, {}, true, 1, { expectedTeststeps: 1 });
  assert.equal(uploadCaptures.length, 1, "adapted HAR testcase must issue exactly one multipart upload");
  assert.match(uploadCaptures[0].contentType, /^multipart\/form-data;\s*boundary=/i,
    "HttpRunner must generate the multipart content type and boundary");
  assert.equal(uploadCaptures[0].boundaryPresent, true);
  assert.equal(uploadCaptures[0].fieldName, "attachment");
  assert.equal(uploadCaptures[0].fileName, "har-upload.txt");
  assert.equal(uploadCaptures[0].fileContent, harMultipartContent,
    "adapted HAR upload must preserve the captured UTF-8 file bytes");
  await rm(multipartAdapter.cleanupDirectory, { recursive: true, force: true });

  const harMultipartJsonConversion = await engine.executeCommand("convert", [
    "--from-har", "--to-json", "--output-dir", workspace, harMultipartPath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(harMultipartJsonConversion.status, "succeeded",
    "native HAR multipart conversion must also support JSON testcase output");
  const harMultipartJsonPath = path.join(workspace, "recording-multipart_test.json");
  await access(harMultipartJsonPath);
  const multipartJsonAdapter = await prepareHarMultipartAdapter({
    workspaceDir: workspace,
    harArchive: JSON.parse(await readFile(harMultipartPath, "utf8")),
    outputPath: harMultipartJsonPath,
    outputFormat: "json",
  });
  try {
    assert.deepEqual(await multipartJsonAdapter.apply(), { adaptedRequests: 1, files: 1 });
    uploadCaptures.length = 0;
    await executeOverlay(harMultipartJsonPath, {}, true, 1, { expectedTeststeps: 1 });
    assert.equal(uploadCaptures.length, 1, "adapted HAR JSON testcase must issue exactly one multipart upload");
    assert.match(uploadCaptures[0].contentType, /^multipart\/form-data;\s*boundary=/i);
    assert.equal(uploadCaptures[0].boundaryPresent, true);
    assert.equal(uploadCaptures[0].fieldName, "attachment");
    assert.equal(uploadCaptures[0].fileName, "har-upload.txt");
    assert.equal(uploadCaptures[0].fileContent, harMultipartContent,
      "adapted HAR JSON testcase must preserve the captured UTF-8 file bytes");
  } finally {
    await rm(multipartJsonAdapter.cleanupDirectory, { recursive: true, force: true });
  }

  const harJsonConversion = await engine.executeCommand("convert", [
    "--from-har", "--to-json", "--output-dir", workspace, harSourcePath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(harJsonConversion.status, "succeeded", "HAR input must convert to JSON");
  const harJsonPath = path.join(workspace, "recording_test.json");
  await access(harJsonPath);
  await executeOverlay(harJsonPath, {}, true, 1, { expectedTeststeps: 1 });
  await verifyExternalImportPytest({
    sourcePath: harSourcePath, sourceFlag: "--from-har", name: "har-import", expectedSource: "har",
  });

  // Exercise the same explicit-index selection helper used by Workbench before
  // handing the filtered archive to the native converter. The first captured
  // request is deliberately unrelated and must not appear in the generated case.
  const harSelectionSourcePath = path.join(workspace, "recording-with-noise.har");
  const harSelectionOutputDir = path.join(workspace, "har-selection-output");
  await mkdir(harSelectionOutputDir, { recursive: true });
  const harWithNoise = JSON.parse(await readFile(harSourcePath, "utf8"));
  harWithNoise.log.entries.unshift({
    startedDateTime: "2026-12-18T00:00:00.000Z",
    time: 1,
    request: {
      method: "GET",
      url: baseUrl + "/must-not-be-converted?noise=1",
      httpVersion: "HTTP/1.1",
      cookies: [],
      headers: [],
      queryString: [{ name: "noise", value: "1" }],
      headersSize: -1,
      bodySize: 0,
    },
    response: {
      status: 200, statusText: "OK", httpVersion: "HTTP/1.1",
      cookies: [], headers: [],
      content: { size: 0, mimeType: "application/json" },
      redirectURL: "", headersSize: -1, bodySize: 0,
    },
    cache: {}, timings: {},
  });
  const selectedHar = selectHarEntries(harWithNoise, [1]);
  assert.equal(selectedHar.log.entries.length, 1,
    "Workbench HAR selection must retain only explicitly selected entries");
  assert.equal(selectedHar.log.entries[0].request.url, baseUrl + "/request-shapes?source=har",
    "HAR selection must preserve the chosen original request");
  await writeFile(harSelectionSourcePath, JSON.stringify(selectedHar, null, 2));
  const selectedHarConversion = await engine.executeCommand("convert", [
    "--from-har", "--to-yaml", "--output-dir", harSelectionOutputDir, harSelectionSourcePath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(selectedHarConversion.status, "succeeded",
    "native hrp convert must accept the HAR archive after Workbench request selection");
  const selectedHarGeneratedPath = path.join(harSelectionOutputDir, "recording-with-noise_test.yaml");
  await access(selectedHarGeneratedPath);
  requestShapeCaptures.length = 0;
  await executeOverlay(selectedHarGeneratedPath, {}, true, 1, { expectedTeststeps: 1 });
  assert.equal(requestShapeCaptures.length, 1,
    "only the explicitly selected HAR request may execute after native conversion");
  assert.deepEqual(requestShapeCaptures[0], {
    method: "POST",
    query: { source: "har" },
    header: "har-converted",
    cookie: null,
    contentType: "application/json",
    body: { from: "har", enabled: true },
  }, "selected HAR request must retain its HTTP semantics after native conversion");

  // Verify the native Postman Collection converter with a deterministic v2.1
  // collection. Run the generated testcase and assert the actual HTTP request.
  const postmanSourcePath = path.join(workspace, "postman-collection.json");
  const postmanGeneratedPath = path.join(workspace, "postman-collection_test.yaml");
  const postmanBody = JSON.stringify({ from: "postman", enabled: true });
  await writeFile(postmanSourcePath, JSON.stringify({
    info: {
      name: "httprunner-harness Postman conversion fixture",
      schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    item: [{
      name: "POST request shapes",
      request: {
        method: "POST",
        header: [
          { key: "X-Harness-Test", value: "postman-converted" },
          { key: "Content-Type", value: "application/json" },
        ],
        body: {
          mode: "raw",
          raw: postmanBody,
          options: { raw: { language: "json" } },
        },
        url: {
          raw: baseUrl + "/request-shapes?source=postman",
          query: [{ key: "source", value: "postman" }],
        },
      },
    }],
  }, null, 2));
  const postmanConversion = await engine.executeCommand("convert", [
    "--from-postman", "--to-yaml", "--output-dir", workspace, postmanSourcePath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(postmanConversion.status, "succeeded", "pinned hrp convert must convert Postman Collection input");
  await access(postmanGeneratedPath);
  const generatedPostmanYaml = await readFile(postmanGeneratedPath, "utf8");
  assert.match(generatedPostmanYaml, /request:/, "Postman conversion must emit a HttpRunner request step");
  assert.match(generatedPostmanYaml, /POST/i, "Postman conversion must preserve the HTTP method");
  requestShapeCaptures.length = 0;
  await executeOverlay(postmanGeneratedPath, {}, true, 1, { expectedTeststeps: 1 });
  assert.equal(requestShapeCaptures.length, 1, "converted Postman testcase must make exactly one real request");
  assert.deepEqual(requestShapeCaptures[0], {
    method: "POST",
    query: { source: "postman" },
    header: "postman-converted",
    cookie: null,
    contentType: "application/json",
    body: { from: "postman", enabled: true },
  }, "Postman conversion must preserve method, URL query, custom header and JSON body through real execution");
  const postmanJsonConversion = await engine.executeCommand("convert", [
    "--from-postman", "--to-json", "--output-dir", workspace, postmanSourcePath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(postmanJsonConversion.status, "succeeded", "Postman input must convert to JSON");
  const postmanJsonPath = path.join(workspace, "postman-collection_test.json");
  await access(postmanJsonPath);
  await executeOverlay(postmanJsonPath, {}, true, 1, { expectedTeststeps: 1 });
  await verifyExternalImportPytest({
    sourcePath: postmanSourcePath, sourceFlag: "--from-postman", name: "postman-v21-import", expectedSource: "postman",
  });

  // Postman Collection v2.0 is a separately published schema supported by
  // the pinned converter. Keep a distinct real-engine fixture so v2.1 coverage
  // cannot accidentally mask a v2.0 compatibility regression.
  const postmanV20SourcePath = path.join(workspace, "postman-collection-v20.json");
  const postmanV20GeneratedPath = path.join(workspace, "postman-collection-v20_test.json");
  await writeFile(postmanV20SourcePath, JSON.stringify({
    info: {
      name: "httprunner-harness Postman v2.0 conversion fixture",
      schema: "https://schema.getpostman.com/json/collection/v2.0.0/collection.json",
    },
    item: [{
      name: "POST request shapes v2.0",
      request: {
        method: "POST",
        header: [
          { key: "X-Harness-Test", value: "postman-v20-converted" },
          { key: "Content-Type", value: "application/json" },
        ],
        body: { mode: "raw", raw: JSON.stringify({ from: "postman-v20", enabled: true }) },
        url: {
          raw: baseUrl + "/request-shapes?source=postman-v20",
          query: [{ key: "source", value: "postman-v20" }],
        },
      },
    }],
  }, null, 2));
  const postmanV20Conversion = await engine.executeCommand("convert", [
    "--from-postman", "--to-json", "--output-dir", workspace, postmanV20SourcePath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(postmanV20Conversion.status, "succeeded",
    "pinned hrp convert must accept the separately versioned Postman Collection v2.0 schema");
  await access(postmanV20GeneratedPath);
  requestShapeCaptures.length = 0;
  await executeOverlay(postmanV20GeneratedPath, {}, true, 1, { expectedTeststeps: 1 });
  assert.equal(requestShapeCaptures.length, 1,
    "converted Postman v2.0 testcase must make exactly one real request");
  assert.deepEqual(requestShapeCaptures[0], {
    method: "POST",
    query: { source: "postman-v20" },
    header: "postman-v20-converted",
    cookie: null,
    contentType: "application/json",
    body: { from: "postman-v20", enabled: true },
  }, "Postman v2.0 conversion must preserve method, query, custom header and JSON body through real execution");

  const postmanV20YamlConversion = await engine.executeCommand("convert", [
    "--from-postman", "--to-yaml", "--output-dir", workspace, postmanV20SourcePath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(postmanV20YamlConversion.status, "succeeded",
    "Postman Collection v2.0 must also convert to YAML");
  const postmanV20YamlPath = path.join(workspace, "postman-collection-v20_test.yaml");
  await access(postmanV20YamlPath);
  requestShapeCaptures.length = 0;
  await executeOverlay(postmanV20YamlPath, {}, true, 1, { expectedTeststeps: 1 });
  assert.equal(requestShapeCaptures.length, 1,
    "Postman v2.0 YAML testcase must make exactly one real request");
  assert.deepEqual(requestShapeCaptures[0], {
    method: "POST",
    query: { source: "postman-v20" },
    header: "postman-v20-converted",
    cookie: null,
    contentType: "application/json",
    body: { from: "postman-v20", enabled: true },
  }, "Postman v2.0 YAML conversion must preserve method, query, custom header and JSON body");
  await verifyExternalImportPytest({
    sourcePath: postmanV20SourcePath, sourceFlag: "--from-postman", name: "postman-v20-import", expectedSource: "postman-v20",
  });
  console.log(JSON.stringify({ integrationStage: "convert-postman-v20-passed", outputTypes: ["json", "yaml", "pytest"] }));

  // The pinned upstream CLI compatibility patch must propagate conversion
  // failures to a non-zero process result and must not leave partial output.
  const invalidHarPath = path.join(workspace, "invalid-recording.har");
  const invalidHarOutput = path.join(workspace, "invalid-recording_test.yaml");
  await writeFile(invalidHarPath, "{ invalid HAR JSON");
  let invalidHarOutputText = "";
  const invalidHarConversion = await engine.executeCommand("convert", [
    "--from-har", "--to-yaml", "--output-dir", workspace, invalidHarPath,
  ], {
    cwd: workspace, timeoutMs: 30000,
    onOutput: event => { invalidHarOutputText = (invalidHarOutputText + event.text).slice(-32768); },
  });
  assert.equal(invalidHarConversion.status, "failed",
    "malformed HAR input must produce a non-zero CLI result after the compatibility patch");
  assert.match(invalidHarOutputText, /convert case failed/i,
    "malformed HAR input must produce an explicit upstream conversion error diagnostic");
  await assert.rejects(access(invalidHarOutput), { code: "ENOENT" },
    "malformed HAR input must not leave a generated testcase despite the zero exit status");

  const invalidPostmanPath = path.join(workspace, "invalid-postman-collection.json");
  const invalidPostmanOutput = path.join(workspace, "invalid-postman-collection_test.yaml");
  await writeFile(invalidPostmanPath, "{ invalid Postman JSON");
  let invalidPostmanOutputText = "";
  const invalidPostmanConversion = await engine.executeCommand("convert", [
    "--from-postman", "--to-yaml", "--output-dir", workspace, invalidPostmanPath,
  ], {
    cwd: workspace, timeoutMs: 30000,
    onOutput: event => { invalidPostmanOutputText = (invalidPostmanOutputText + event.text).slice(-32768); },
  });
  assert.equal(invalidPostmanConversion.status, "failed",
    "malformed Postman input must produce a non-zero CLI result after the compatibility patch");
  assert.match(invalidPostmanOutputText, /convert case failed/i,
    "malformed Postman input must produce an explicit upstream conversion error diagnostic");
  await assert.rejects(access(invalidPostmanOutput), { code: "ENOENT" },
    "malformed Postman input must not leave a generated testcase despite the zero exit status");

  const invalidCurlPath = path.join(workspace, "invalid-curl-command.curl");
  const invalidCurlOutput = path.join(workspace, "invalid-curl-command_test.yaml");
  await writeFile(invalidCurlPath, "this is not a valid cURL command\n");
  let invalidCurlOutputText = "";
  const invalidCurlConversion = await engine.executeCommand("convert", [
    "--from-curl", "--to-yaml", "--output-dir", workspace, invalidCurlPath,
  ], {
    cwd: workspace, timeoutMs: 30000,
    onOutput: event => { invalidCurlOutputText = (invalidCurlOutputText + event.text).slice(-32768); },
  });
  assert.equal(invalidCurlConversion.status, "failed",
    "invalid cURL input must produce a non-zero conversion result");
  assert.ok(invalidCurlOutputText.trim().length > 0,
    "invalid cURL input must produce a diagnostic");
  await assert.rejects(access(invalidCurlOutput), { code: "ENOENT" },
    "invalid cURL input must not leave a partial testcase");

  // Malformed native testcase documents must fail conversion just like malformed recording imports.
  // These cases exercise the pinned JSON/YAML decoders and the CLI error-propagation patch.
  const invalidJsonTestcasePath = path.join(workspace, "invalid-native-testcase.json");
  const invalidJsonTestcaseOutput = path.join(workspace, "invalid-native-testcase_test.yaml");
  await writeFile(invalidJsonTestcasePath, "{ invalid testcase JSON");
  let invalidJsonTestcaseOutputText = "";
  const invalidJsonTestcaseConversion = await engine.executeCommand("convert", [
    "--from-json", "--to-yaml", "--output-dir", workspace, invalidJsonTestcasePath,
  ], {
    cwd: workspace, timeoutMs: 30000,
    onOutput: event => { invalidJsonTestcaseOutputText = (invalidJsonTestcaseOutputText + event.text).slice(-32768); },
  });
  assert.equal(invalidJsonTestcaseConversion.status, "failed",
    "malformed native JSON testcase must produce a non-zero conversion result");
  assert.match(invalidJsonTestcaseOutputText, /convert case failed/i,
    "malformed native JSON testcase must report a conversion diagnostic");
  await assert.rejects(access(invalidJsonTestcaseOutput), { code: "ENOENT" },
    "malformed native JSON testcase must not leave a partial YAML output");

  const invalidYamlTestcasePath = path.join(workspace, "invalid-native-testcase.yaml");
  const invalidYamlTestcaseOutput = path.join(workspace, "invalid-native-testcase_test.json");
  await writeFile(invalidYamlTestcasePath, "config: [unterminated\nteststeps: []\n");
  let invalidYamlTestcaseOutputText = "";
  const invalidYamlTestcaseConversion = await engine.executeCommand("convert", [
    "--from-yaml", "--to-json", "--output-dir", workspace, invalidYamlTestcasePath,
  ], {
    cwd: workspace, timeoutMs: 30000,
    onOutput: event => { invalidYamlTestcaseOutputText = (invalidYamlTestcaseOutputText + event.text).slice(-32768); },
  });
  assert.equal(invalidYamlTestcaseConversion.status, "failed",
    "malformed native YAML testcase must produce a non-zero conversion result");
  assert.match(invalidYamlTestcaseOutputText, /convert case failed/i,
    "malformed native YAML testcase must report a conversion diagnostic");
  await assert.rejects(access(invalidYamlTestcaseOutput), { code: "ENOENT" },
    "malformed native YAML testcase must not leave a partial JSON output");

  // Verify the complete upstream YAML -> pytest conversion and execution path.
  // The generated Python testcase targets this run's local HTTP fixture so the
  // acceptance does not depend on a public echo service or external network.
  console.log(JSON.stringify({ integrationStage: "pytest-start" }));
  const pytestYamlPath = path.join(workspace, "pytest-native.yaml");
  let pytestGeneratedPath = path.join(workspace, "pytest-native_test.py");
  const pytestXmlPath = path.join(workspace, "pytest-native-results.xml");
  await writeFile(pytestYamlPath, `config:
  name: real HttpRunner pytest conversion and execution
  base_url: ${baseUrl}
  verify: false
teststeps:
  - name: assert local pytest request
    request:
      method: GET
      url: /pytest-native
      headers:
        X-Workflow-Token: pytest-native-token
    validate:
      - check: status_code
        assert: equals
        expect: 200
      - check: body.token
        assert: equals
        expect: pytest-native-token
`);
  let pytestConversionOutput = "";
  const pytestConversion = await engine.executeCommand("convert", [
    "--from-yaml", "--to-pytest", "--output-dir", workspace, pytestYamlPath,
  ], {
    cwd: workspace, timeoutMs: 120000,
    onOutput: event => { pytestConversionOutput = (pytestConversionOutput + event.text).slice(-32768); },
  });
  assert.equal(pytestConversion.status, "succeeded",
    "pinned hrp convert must generate a pytest testcase from YAML: " +
      JSON.stringify(pytestConversion) + "; output: " + pytestConversionOutput.slice(-12000));
  // Do not assume the upstream Python generator uses the exact filename
  // predicted by the Go converter. Inspect actual artifacts and retain the
  // converter output in CI logs; a zero exit status alone is not acceptance.
  const pytestWorkspaceEntries = await readdir(workspace);
  const pytestGeneratedCandidates = pytestWorkspaceEntries.filter(name =>
    /^pytest[-_]native.*\.py$/i.test(name),
  );
  console.log(JSON.stringify({
    integrationStage: "pytest-conversion-artifacts",
    commandStatus: pytestConversion.status,
    commandOutput: pytestConversionOutput,
    generatedCandidates: pytestGeneratedCandidates,
  }));
  assert.equal(
    pytestGeneratedCandidates.length,
    1,
    "YAML-to-pytest conversion must produce exactly one Python testcase; " +
      "output: " + pytestConversionOutput.slice(-12000) +
      "; workspace entries: " + JSON.stringify(pytestWorkspaceEntries),
  );
  pytestGeneratedPath = path.join(workspace, pytestGeneratedCandidates[0]);
  await access(pytestGeneratedPath);
  const generatedPytest = await readFile(pytestGeneratedPath, "utf8");
  assert.match(generatedPytest, /class TestCase/i,
    "YAML-to-pytest conversion must emit a runnable HttpRunner pytest class");
  assert.match(generatedPytest, /pytest-native-token/,
    "generated pytest testcase must preserve request headers and expected values");
  let pytestOutput = "";
  const pytestExecution = await engine.executeCommand("pytest", [
    pytestGeneratedPath, "-q", "--junitxml=" + pytestXmlPath,
  ], {
    cwd: workspace, timeoutMs: 120000,
    onOutput: event => { pytestOutput = (pytestOutput + event.text).slice(-65536); },
  });
  assert.equal(pytestExecution.status, "succeeded",
    "pinned hrp pytest must execute the generated testcase successfully: " +
      JSON.stringify(pytestExecution) + "; output: " + pytestOutput.slice(-12000));
  const pytestXml = await readFile(pytestXmlPath, "utf8");
  assert.match(pytestXml, /<testsuite[^>]*tests="1"/,
    "pytest JUnit output must record exactly one collected testcase");
  assert.match(pytestXml, /failures="0"/,
    "pytest JUnit output must record zero failures");
  // The wrapper intentionally disables Cobra flag parsing so standard
  // pytest arguments pass through unchanged. Verify a collection-only
  // invocation separately from execution, including a pytest-native option.
  let pytestCollectionOutput = "";
  const pytestCollection = await engine.executeCommand("pytest", [
    pytestGeneratedPath, "--collect-only", "--capture=no", "-q",
  ], {
    cwd: workspace, timeoutMs: 120000,
    onOutput: event => { pytestCollectionOutput = (pytestCollectionOutput + event.text).slice(-32768); },
  });
  assert.equal(pytestCollection.status, "succeeded",
    "hrp pytest must pass collection-only and capture options through to pytest: " +
      JSON.stringify(pytestCollection) + "; output: " + pytestCollectionOutput.slice(-8000));
  assert.ok(pytestCollectionOutput.includes(path.basename(pytestGeneratedPath)),
    "pytest collection-only output must identify the generated testcase: " + pytestCollectionOutput.slice(-8000));

  // Pytest also accepts options before the positional testcase path. Verify
  // hrp's passthrough wrapper preserves this common CI invocation form rather
  // than only supporting the testcase-first form above.
  let pytestOptionsFirstOutput = "";
  const pytestOptionsFirst = await engine.executeCommand("pytest", [
    "--collect-only", "--capture=no", "-q", pytestGeneratedPath,
  ], {
    cwd: workspace, timeoutMs: 120000,
    onOutput: event => { pytestOptionsFirstOutput = (pytestOptionsFirstOutput + event.text).slice(-32768); },
  });
  assert.equal(pytestOptionsFirst.status, "succeeded",
    "hrp pytest must accept standard pytest options before the testcase path: " +
      JSON.stringify(pytestOptionsFirst) + "; output: " + pytestOptionsFirstOutput.slice(-8000));
  assert.ok(pytestOptionsFirstOutput.includes(path.basename(pytestGeneratedPath)),
    "options-first pytest collection must identify the generated testcase: " +
      pytestOptionsFirstOutput.slice(-8000));

  // Verify third-party pytest plugin loading through the embedded HttpRunner
  // command. The plugin is intentionally local to this isolated workspace and
  // is loaded using pytest's public -p mechanism, without a separate CLI.
  const pytestPluginPath = path.join(workspace, "harness_acceptance_plugin.py");
  const pytestPluginMarkerPath = path.join(workspace, "pytest-plugin-loaded.txt");
  await writeFile(pytestPluginPath, [
    "from pathlib import Path",
    "def pytest_sessionstart(session):",
    "    Path('pytest-plugin-loaded.txt').write_text('plugin-hook-ran', encoding='utf-8')",
    "",
  ].join("\n"), "utf8");
  const pytestPluginExecution = await engine.executeCommand("pytest", [
    "-p", "harness_acceptance_plugin", pytestGeneratedPath, "-q",
  ], {
    cwd: workspace, timeoutMs: 120000,
    env: { PYTHONPATH: [workspace, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },
    onOutput: event => { pytestOutput = (pytestOutput + event.text).slice(-65536); },
  });
  assert.equal(pytestPluginExecution.status, "succeeded",
    "hrp pytest must load an explicitly selected third-party plugin: " +
      JSON.stringify(pytestPluginExecution) + "; output: " + pytestOutput.slice(-10000));
  assert.equal(await readFile(pytestPluginMarkerPath, "utf8"), "plugin-hook-ran",
    "the third-party pytest session hook must execute inside the embedded Python environment");

  // A plugin that raises during collection must remain a visible pytest
  // failure; the wrapper must not convert plugin errors into success.
  const pytestFailingPluginPath = path.join(workspace, "harness_failing_plugin.py");
  await writeFile(pytestFailingPluginPath, [
    "def pytest_collection_modifyitems(session, config, items):",
    "    raise RuntimeError('harness-third-party-plugin-failure-marker')",
    "",
  ].join("\n"), "utf8");
  let pytestPluginFailureOutput = "";
  const pytestPluginFailure = await engine.executeCommand("pytest", [
    "-p", "harness_failing_plugin", pytestGeneratedPath, "-q",
  ], {
    cwd: workspace, timeoutMs: 120000,
    env: { PYTHONPATH: [workspace, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },
    onOutput: event => { pytestPluginFailureOutput = (pytestPluginFailureOutput + event.text).slice(-65536); },
  });
  assert.equal(pytestPluginFailure.status, "failed",
    "hrp pytest must report a third-party plugin exception as a failed command: " +
      JSON.stringify(pytestPluginFailure) + "; output: " + pytestPluginFailureOutput.slice(-10000));
  assert.ok(Number.isInteger(pytestPluginFailure.exitCode) && pytestPluginFailure.exitCode !== 0,
    "a third-party pytest plugin exception must preserve a non-zero process exit code");
  assert.ok(pytestPluginFailureOutput.includes("harness-third-party-plugin-failure-marker"),
    "pytest output must retain the third-party plugin failure diagnostic: " +
      pytestPluginFailureOutput.slice(-10000));


  // Missing third-party dependencies must fail during plugin initialization,
  // rather than being silently ignored by the managed pytest invocation.
  const pytestMissingDependencyPluginPath = path.join(workspace, "harness_missing_dependency_plugin.py");
  await writeFile(pytestMissingDependencyPluginPath, [
    "import harness_acceptance_dependency_that_does_not_exist",
    "",
  ].join("\n"), "utf8");
  let pytestMissingDependencyOutput = "";
  const pytestMissingDependency = await engine.executeCommand("pytest", [
    "-p", "harness_missing_dependency_plugin", pytestGeneratedPath, "-q",
  ], {
    cwd: workspace, timeoutMs: 120000,
    env: { PYTHONPATH: [workspace, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },
    onOutput: event => { pytestMissingDependencyOutput = (pytestMissingDependencyOutput + event.text).slice(-65536); },
  });
  assert.equal(pytestMissingDependency.status, "failed",
    "a missing third-party pytest plugin dependency must fail plugin initialization: " +
      JSON.stringify(pytestMissingDependency) + "; output: " + pytestMissingDependencyOutput.slice(-10000));
  assert.ok(Number.isInteger(pytestMissingDependency.exitCode) && pytestMissingDependency.exitCode !== 0,
    "a missing third-party pytest plugin dependency must preserve a non-zero exit code");
  assert.ok(/ModuleNotFoundError|ImportError|harness_acceptance_dependency_that_does_not_exist/.test(pytestMissingDependencyOutput),
    "pytest must retain the missing plugin dependency diagnostic: " + pytestMissingDependencyOutput.slice(-10000));

  // A plugin that blocks the pytest session hook must be bounded by the
  // managed command timeout and reported as timed_out, not as a passing test.
  const pytestTimeoutPluginPath = path.join(workspace, "harness_timeout_plugin.py");
  await writeFile(pytestTimeoutPluginPath, [
    "import time",
    "def pytest_sessionstart(session):",
    "    time.sleep(15)",
    "",
  ].join("\n"), "utf8");
  let pytestPluginTimeoutOutput = "";
  const pytestPluginTimeout = await engine.executeCommand("pytest", [
    "-p", "harness_timeout_plugin", pytestGeneratedPath, "-q",
  ], {
    cwd: workspace, timeoutMs: 2500,
    env: { PYTHONPATH: [workspace, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },
    onOutput: event => { pytestPluginTimeoutOutput = (pytestPluginTimeoutOutput + event.text).slice(-65536); },
  });
  assert.equal(pytestPluginTimeout.status, "timed_out",
    "a blocking third-party pytest plugin must be terminated by the managed command timeout: " +
      JSON.stringify(pytestPluginTimeout) + "; output: " + pytestPluginTimeoutOutput.slice(-10000));


  // Verify that hrp pytest selects a project's isolated Python environment
  // for third-party plugin imports, not merely the application-wide runtime.
  const pytestPluginProject = path.join(workspace, "pytest-plugin-project");
  await mkdir(pytestPluginProject, { recursive: true });
  await writeFile(path.join(pytestPluginProject, "requirements.txt"), "six==1.16.0\npytest==8.3.5\n");
  const pytestPluginProjectRequirements = await projectPythonEnvironmentManager.inspect(pytestPluginProject);
  const pytestPluginProjectEnvironment = await projectPythonEnvironmentManager.install(pytestPluginProject, {
    expectedSha256: pytestPluginProjectRequirements.sha256,
  });
  const pytestProjectPluginPath = path.join(workspace, "harness_project_env_plugin.py");
  const pytestProjectPluginMarkerPath = path.join(pytestPluginProject, "pytest-project-plugin-loaded.txt");
  await writeFile(pytestProjectPluginPath, [
    "from pathlib import Path",
    "import six",
    "def pytest_sessionstart(session):",
    "    Path('pytest-project-plugin-loaded.txt').write_text(six.__version__, encoding='utf-8')",
    "",
  ].join("\n"), "utf8");
  let pytestProjectPluginPython = null;
  let pytestProjectPluginOutput = "";
  const pytestProjectPluginExecution = await engine.executeCommand("pytest", [
    "-p", "harness_project_env_plugin", pytestGeneratedPath, "-q",
  ], {
    cwd: pytestPluginProject, timeoutMs: 120000,
    env: { PYTHONPATH: [workspace, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },
    onState: state => { if (state.status === "running") pytestProjectPluginPython = state.python; },
    onOutput: event => { pytestProjectPluginOutput = (pytestProjectPluginOutput + event.text).slice(-65536); },
  });
  assert.equal(pytestProjectPluginExecution.status, "succeeded",
    "hrp pytest must load a third-party plugin in the project Python environment: " +
      JSON.stringify(pytestProjectPluginExecution) + "; output: " + pytestProjectPluginOutput.slice(-10000));
  assert.equal(pytestProjectPluginPython?.source, "project",
    "third-party pytest plugins must run with the selected project Python environment");
  assert.equal(pytestProjectPluginPython?.executable, pytestPluginProjectEnvironment.venvPython,
    "pytest plugin execution metadata must identify the isolated project Python executable");
  assert.equal(await readFile(pytestProjectPluginMarkerPath, "utf8"), "1.16.0",
    "the third-party pytest plugin must import the project's pinned six dependency");

  // Install a conflicting version in a second project and alternate executions.
  // Each plugin must import the dependency version belonging to its own project.
  const pytestPluginProjectB = path.join(workspace, "pytest-plugin-project-b");
  await mkdir(pytestPluginProjectB, { recursive: true });
  await writeFile(path.join(pytestPluginProjectB, "requirements.txt"), "six==1.15.0\npytest==8.3.5\n");
  const pytestPluginProjectBRequirements = await projectPythonEnvironmentManager.inspect(pytestPluginProjectB);
  const pytestPluginProjectBEnvironment = await projectPythonEnvironmentManager.install(pytestPluginProjectB, {
    expectedSha256: pytestPluginProjectBRequirements.sha256,
  });
  const pytestProjectPluginBMarkerPath = path.join(pytestPluginProjectB, "pytest-project-plugin-loaded.txt");
  const pytestProjectPluginBExecution = await engine.executeCommand("pytest", [
    "-p", "harness_project_env_plugin", pytestGeneratedPath, "-q",
  ], {
    cwd: pytestPluginProjectB, timeoutMs: 120000,
    env: { PYTHONPATH: [workspace, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },
  });
  assert.equal(pytestProjectPluginBExecution.status, "succeeded",
    "the second project pytest plugin must execute: " + JSON.stringify(pytestProjectPluginBExecution));
  assert.equal(await readFile(pytestProjectPluginBMarkerPath, "utf8"), "1.15.0",
    "the second project plugin must import its own pinned six version");
  assert.notEqual(pytestPluginProjectBEnvironment.venvPython, pytestPluginProjectEnvironment.venvPython,
    "different project roots and requirements must resolve to separate Python environments");

  const pytestProjectPluginAAgain = await engine.executeCommand("pytest", [
    "-p", "harness_project_env_plugin", pytestGeneratedPath, "-q",
  ], {
    cwd: pytestPluginProject, timeoutMs: 120000,
    env: { PYTHONPATH: [workspace, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },
  });
  assert.equal(pytestProjectPluginAAgain.status, "succeeded",
    "switching to another project's environment must not break the first project: " +
      JSON.stringify(pytestProjectPluginAAgain));
  assert.equal(await readFile(pytestProjectPluginMarkerPath, "utf8"), "1.16.0",
    "returning to project A must restore its own six version after project B ran");


  console.log(JSON.stringify({ integrationStage: "pytest-passed", testcase: path.basename(pytestGeneratedPath) }));

  // Verify JSON -> pytest as a separate upstream conversion path. HttpRunner
  // supports JSON testcase input natively; the generated Python test must keep
  // the request assertions and execute through the embedded hrp pytest command.
  console.log(JSON.stringify({ integrationStage: "json-pytest-start" }));
  const jsonPytestSourcePath = path.join(workspace, "pytest-json-native.json");
  const jsonPytestXmlPath = path.join(workspace, "pytest-json-native-results.xml");
  await writeFile(jsonPytestSourcePath, JSON.stringify({
    config: {
      name: "real HttpRunner JSON to pytest conversion and execution",
      base_url: baseUrl,
      verify: false,
    },
    teststeps: [{
      name: "assert local JSON pytest request",
      request: {
        method: "GET",
        url: "/pytest-json-native",
        headers: { "X-Workflow-Token": "pytest-json-native-token" },
      },
      validate: [
        { check: "status_code", assert: "equals", expect: 200 },
        { check: "body.token", assert: "equals", expect: "pytest-json-native-token" },
      ],
    }],
  }, null, 2));
  let jsonPytestConversionOutput = "";
  const jsonPytestConversion = await engine.executeCommand("convert", [
    "--from-json", "--to-pytest", "--output-dir", workspace, jsonPytestSourcePath,
  ], {
    cwd: workspace, timeoutMs: 120000,
    onOutput: event => { jsonPytestConversionOutput = (jsonPytestConversionOutput + event.text).slice(-32768); },
  });
  assert.equal(jsonPytestConversion.status, "succeeded",
    "pinned hrp convert must generate a pytest testcase from JSON: " +
      JSON.stringify(jsonPytestConversion) + "; output: " + jsonPytestConversionOutput.slice(-12000));
  const nativeJsonPytestCandidates = (await readdir(workspace)).filter(name =>
    name.toLowerCase().replaceAll("_", "-").startsWith("pytest-json-native") && name.toLowerCase().endsWith(".py"),
  );
  assert.equal(nativeJsonPytestCandidates.length, 1,
    "JSON-to-pytest conversion must produce exactly one Python testcase; " +
      "output: " + jsonPytestConversionOutput.slice(-12000) +
      "; candidates: " + JSON.stringify(nativeJsonPytestCandidates));
  const jsonPytestGeneratedPath = path.join(workspace, nativeJsonPytestCandidates[0]);
  const generatedJsonPytest = await readFile(jsonPytestGeneratedPath, "utf8");
  assert.match(generatedJsonPytest, /class TestCase/i,
    "JSON-to-pytest conversion must emit a runnable HttpRunner pytest class");
  assert.match(generatedJsonPytest, /pytest-json-native-token/,
    "JSON-to-pytest conversion must preserve request headers and expected values");
  let jsonPytestOutput = "";
  const jsonPytestExecution = await engine.executeCommand("pytest", [
    jsonPytestGeneratedPath, "-q", "--junitxml=" + jsonPytestXmlPath,
  ], {
    cwd: workspace, timeoutMs: 120000,
    onOutput: event => { jsonPytestOutput = (jsonPytestOutput + event.text).slice(-65536); },
  });
  assert.equal(jsonPytestExecution.status, "succeeded",
    "pinned hrp pytest must execute the generated JSON testcase successfully: " +
      JSON.stringify(jsonPytestExecution) + "; output: " + jsonPytestOutput.slice(-12000));
  const jsonPytestXml = await readFile(jsonPytestXmlPath, "utf8");
  assert.match(jsonPytestXml, /<testsuite[^>]*tests="1"/,
    "JSON-generated pytest JUnit output must record exactly one testcase");
  assert.match(jsonPytestXml, /failures="0"/,
    "JSON-generated pytest JUnit output must record zero failures");
  console.log(JSON.stringify({
    integrationStage: "json-pytest-passed",
    testcase: path.basename(jsonPytestGeneratedPath),
  }));

  // Run the generated HttpRunner pytest testcase in an isolated directory
  // with an autouse fixture. This verifies pytest's conftest discovery and
  // fixture setup/teardown lifecycle around a real HttpRunner request.
  console.log(JSON.stringify({ integrationStage: "pytest-fixture-start" }));
  const pytestFixtureDir = path.join(workspace, "pytest-fixture-acceptance");
  await mkdir(pytestFixtureDir, { recursive: true });
  const fixtureTestcasePath = path.join(pytestFixtureDir, path.basename(jsonPytestGeneratedPath));
  await writeFile(fixtureTestcasePath, await readFile(jsonPytestGeneratedPath, "utf8"));
  const fixtureEventsPath = path.join(pytestFixtureDir, "fixture-events.json");
  await writeFile(path.join(pytestFixtureDir, "conftest.py"), [
    "import json",
    "from pathlib import Path",
    "import pytest",
    "",
    "@pytest.fixture(autouse=True)",
    "def httprunner_harness_lifecycle_fixture():",
    "    events_path = Path(__file__).parent / 'fixture-events.json'",
    "    events_path.write_text(json.dumps(['setup']), encoding='utf-8')",
    "    yield",
    "    events = json.loads(events_path.read_text(encoding='utf-8'))",
    "    events.append('teardown')",
    "    events_path.write_text(json.dumps(events), encoding='utf-8')",
    "",
  ].join("\n"));
  let pytestFixtureOutput = "";
  const pytestFixtureExecution = await engine.executeCommand("pytest", [
    fixtureTestcasePath, "-q",
  ], {
    cwd: pytestFixtureDir, timeoutMs: 120000,
    onOutput: event => { pytestFixtureOutput = (pytestFixtureOutput + event.text).slice(-65536); },
  });
  assert.equal(pytestFixtureExecution.status, "succeeded",
    "hrp pytest must discover and execute standard pytest conftest fixtures: " +
      JSON.stringify(pytestFixtureExecution) + "; output: " + pytestFixtureOutput.slice(-12000));
  const pytestFixtureEvents = JSON.parse(await readFile(fixtureEventsPath, "utf8"));
  assert.deepEqual(pytestFixtureEvents, ["setup", "teardown"],
    "pytest autouse fixture must run both setup and teardown around the HttpRunner testcase");
  console.log(JSON.stringify({
    integrationStage: "pytest-fixture-passed",
    events: pytestFixtureEvents,
    testcase: path.basename(fixtureTestcasePath),
  }));

  http2Fixture = await startHttp2FixtureServer();
  websocketFixture = await startWebSocketFixtureServer();
  const jsonPath = path.join(workspace, "injection.json");
  const yamlPath = path.join(workspace, "injection.yaml");
  const failurePath = path.join(workspace, "failure.yaml");
  const jsonTestcase = {
    config: { name: "real HttpRunner JSON variable injection", base_url: baseUrl, variables: { workflow_token: "original-json" } },
    teststeps: [{
      name: "assert injected request header",
      request: { method: "GET", url: "/echo", headers: { "X-Workflow-Token": "$workflow_token" } },
      // This fixture verifies that JSON-to-pytest preserves the testcase's
      // own configured variable. Workflow-context overrides are tested
      // separately by executeOverlay below; they are not implicit inputs to
      // a static JSON-to-pytest conversion.
      validate: [
        { check: "body.token", assert: "equals", expect: "original-json" },
      ],
    }],
  };
  await writeFile(jsonPath, JSON.stringify(jsonTestcase, null, 2));
  const yaml = token => `config:
  name: real HttpRunner YAML variable injection
  base_url: ${baseUrl}
  variables:
    workflow_token: original-yaml
teststeps:
  - name: assert injected request header
    request:
      method: GET
      url: /echo
      headers:
        X-Workflow-Token: "$workflow_token"
    validate:
      - check: status_code
        assert: equals
        expect: 200
      - check: body.token
        assert: equals
        expect: ${token}
`;
  await writeFile(yamlPath, yaml("injected-yaml"));
  const failureYaml = yaml("injected-yaml")
    .replace("name: real HttpRunner YAML variable injection", "name: real HttpRunner intentional validation failure")
    .replace("expect: 200", "expect: 201");
  assert.match(failureYaml, /name: real HttpRunner intentional validation failure/);
  assert.match(failureYaml, /teststeps:\n  - name: assert injected request header/);
  assert.match(failureYaml, /expect: 201/);
  await writeFile(failurePath, failureYaml);

  // Validate the native JSON/YAML interchange in both directions. Each
  // converted testcase is executed by the pinned engine, not merely parsed.
  const jsonToYaml = await engine.executeCommand("convert", [
    "--from-json", "--to-yaml", "--output-dir", workspace, jsonPath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(jsonToYaml.status, "succeeded",
    "native hrp convert must convert JSON testcase to YAML: " + JSON.stringify(jsonToYaml));
  const jsonToYamlPath = path.join(workspace, "injection_test.yaml");
  await access(jsonToYamlPath);
  await executeOverlay(jsonToYamlPath, {}, true);

  const yamlToJson = await engine.executeCommand("convert", [
    "--from-yaml", "--to-json", "--output-dir", workspace, yamlPath,
  ], { cwd: workspace, timeoutMs: 30000 });
  assert.equal(yamlToJson.status, "succeeded",
    "native hrp convert must convert YAML testcase to JSON: " + JSON.stringify(yamlToJson));
  const yamlToJsonPath = path.join(workspace, "injection_test.json");
  await access(yamlToJsonPath);
  await executeOverlay(yamlToJsonPath, { workflow_token: "injected-yaml" }, true);

  // JSON -> pytest must produce a real runnable test and a clean JUnit report.
  const jsonToPytest = await engine.executeCommand("convert", [
    "--from-json", "--to-pytest", "--output-dir", workspace, jsonPath,
  ], { cwd: workspace, timeoutMs: 120000 });
  assert.equal(jsonToPytest.status, "succeeded",
    "native hrp convert must convert JSON testcase to pytest: " + JSON.stringify(jsonToPytest));
  const injectionJsonPytestCandidates = (await readdir(workspace)).filter(name =>
    name.startsWith("injection") && name.endsWith(".py"),
  );
  assert.equal(injectionJsonPytestCandidates.length, 1,
    "JSON-to-pytest conversion must produce exactly one Python testcase; found: " +
      JSON.stringify(injectionJsonPytestCandidates));
  const jsonPytestPath = path.join(workspace, injectionJsonPytestCandidates[0]);
  const interchangeJsonPytestXmlPath = path.join(workspace, "json-pytest-results.xml");
  let interchangeJsonPytestOutput = "";
  const interchangeJsonPytestExecution = await engine.executeCommand("pytest", [
    jsonPytestPath, "-q", "--junitxml=" + interchangeJsonPytestXmlPath,
  ], {
    cwd: workspace,
    timeoutMs: 120000,
    onOutput: event => {
      interchangeJsonPytestOutput = (interchangeJsonPytestOutput + event.text).slice(-24000);
    },
  });
  assert.equal(interchangeJsonPytestExecution.status, "succeeded",
    "pytest must execute JSON-converted testcase: " + JSON.stringify(interchangeJsonPytestExecution) +
      "; output: " + interchangeJsonPytestOutput.slice(-16000));
  const interchangeJsonPytestXml = await readFile(interchangeJsonPytestXmlPath, "utf8");
  assert.match(interchangeJsonPytestXml, /<testsuite[^>]*tests="1"/,
    "JSON-to-pytest JUnit output must record one testcase");
  assert.match(interchangeJsonPytestXml, /failures="0"/,
    "JSON-to-pytest JUnit output must record zero failures");

  // A converted testcase with a deliberately wrong assertion must fail
  // through the managed pytest command and retain the failure in JUnit XML.
  // This closes the negative-path gap: successful collection alone is not
  // sufficient evidence that pytest failures propagate to the caller.
  const failingPytestConversion = await engine.executeCommand("convert", [
    "--from-yaml", "--to-pytest", "--output-dir", workspace, failurePath,
  ], { cwd: workspace, timeoutMs: 120000 });
  assert.equal(failingPytestConversion.status, "succeeded",
    "HttpRunner must convert a deliberately failing YAML testcase to pytest: " +
      JSON.stringify(failingPytestConversion));
  const failingPytestCandidates = (await readdir(workspace)).filter(name =>
    /^failure.*\.py$/i.test(name),
  );
  assert.equal(failingPytestCandidates.length, 1,
    "failing YAML-to-pytest conversion must produce exactly one Python testcase; found: " +
      JSON.stringify(failingPytestCandidates));
  const failingPytestXmlPath = path.join(workspace, "failing-pytest-results.xml");
  const failingPytestExecution = await engine.executeCommand("pytest", [
    path.join(workspace, failingPytestCandidates[0]), "-q", "--junitxml=" + failingPytestXmlPath,
  ], { cwd: workspace, timeoutMs: 120000 });
  assert.equal(failingPytestExecution.status, "failed",
    "pytest must propagate a failed converted assertion as a non-zero command result: " +
      JSON.stringify(failingPytestExecution));
  const failingPytestXml = await readFile(failingPytestXmlPath, "utf8");
  assert.match(failingPytestXml, /<testsuite[^>]*tests="1"/,
    "failing pytest JUnit output must record exactly one testcase");
  assert.match(failingPytestXml, /failures="1"/,
    "failing pytest JUnit output must record exactly one failure");

  // Keep the original JSON fixture's expectation intact for static
  // conversion/pytest checks. A separate fixture explicitly expects the
  // workflow context to override config.variables, matching overlay semantics.
  const jsonOverlayPath = path.join(workspace, "injection-overlay.json");
  const jsonOverlayTestcase = JSON.parse(JSON.stringify(jsonTestcase));
  jsonOverlayTestcase.teststeps[0].validate[0].expect = "injected-json";
  await writeFile(jsonOverlayPath, JSON.stringify(jsonOverlayTestcase, null, 2));
  await executeOverlay(jsonOverlayPath, { workflow_token: "injected-json" }, true);
  await executeOverlay(yamlPath, { workflow_token: "injected-yaml" }, true);
  await executeOverlay(failurePath, { workflow_token: "injected-yaml" }, false, 1, {
    expectedExitCode: 1,
  });

  // Convert a real-shaped Keploy kind: Http document and execute the
  // generated HttpRunner testcase against this local fixture server.
  const keployRecordingPath = path.join(workspace, "keploy-recording.yaml");
  const keployGeneratedPath = path.join(workspace, "keploy-imported.yaml");
  const keployRecording = `# Generated by Keploy
version: api.keploy.io/v1beta1
kind: Http
name: harness-keploy-import
spec:
  metadata: {}
  req:
    method: GET
    proto_major: 1
    proto_minor: 1
    url: ${baseUrl}/keploy-import-check
    header:
      X-Workflow-Token: keploy-recorded
      Host: 127.0.0.1
      Connection: keep-alive
  resp:
    status_code: 200
    header:
      Content-Type: application/json
      Date: Tue, 01 Jan 2030 00:00:00 GMT
    body: '{"token":"keploy-recorded","tenant":null}'
  objects: []
  assertions:
    noise:
      header.Date: []
      body.tenant: []
`;
  await writeFile(keployRecordingPath, keployRecording);
  const keployImport = convertKeployTestSuiteYaml(keployRecording);
  assert.equal(keployImport.testcases.length, 1);
  assert.ok(keployImport.warnings.some(item => item.code === "TRANSPORT_HEADER_OMITTED"));
  assert.ok(keployImport.warnings.some(item => item.code === "NO_RESPONSE_ASSERTIONS") === false);
  await writeFile(keployGeneratedPath, serializeHttpRunnerTestcase(keployImport.testcases[0]));
  await executeOverlay(keployGeneratedPath, {}, true, 1, { expectedTeststeps: 1 });

  // Real upstream two-step correlation: extract body.id from the first
  // response, then interpolate it into the second request URL.
  const correlationPath = path.join(workspace, "api-extract-reuse.yaml");
  const correlationFixture = await readFile(
    path.resolve("tests/compatibility/api-extract-reuse.yaml"), "utf8",
  );
  await writeFile(correlationPath, correlationFixture.replace(
    "http://127.0.0.1:18080", baseUrl,
  ));
  await executeOverlay(correlationPath, {}, true);
  assert.deepEqual(resourceRequests, ["/resources/42", "/resources/42"],
    "the extracted body.id must be reused in the second real HttpRunner request");

  // An expected HTTP 404 is a valid API response, not an engine crash.
  const notFoundPath = path.join(workspace, "api-not-found.yaml");
  await writeFile(notFoundPath, `config:
  name: real HttpRunner expected 404 response
  base_url: ${baseUrl}
teststeps:
  - name: assert missing resource response
    request:
      method: GET
      url: /missing
    validate:
      - check: status_code
        assert: equals
        expect: 404
      - check: body.error
        assert: equals
        expect: not_found
`);
  await executeOverlay(notFoundPath, {}, true);

  // Exercise real upstream HTTP request serialization across method, query,
  // custom headers, cookies and JSON body, then validate the echoed payload.
  const requestShapesPath = path.join(workspace, "api-request-shapes.json");
  await writeFile(requestShapesPath, JSON.stringify({
    config: {
      name: "real HttpRunner HTTP request shape coverage",
      base_url: baseUrl,
      variables: { payload_name: "harness-api" },
    },
    teststeps: [{
      name: "post query headers cookie and JSON body",
      request: {
        method: "POST",
        url: "/request-shapes",
        params: { source: "integration", page: 3 },
        headers: {
          "X-Harness-Test": "request-shape",
          Cookie: "session=fixture-cookie",
        },
        json: { name: "$payload_name" },
      },
      validate: [
        { check: "status_code", assert: "equals", expect: 200 },
        { check: "body.method", assert: "equals", expect: "POST" },
        { check: "body.query.source", assert: "equals", expect: "integration" },
        { check: "body.query.page", assert: "equals", expect: "3" },
        { check: "body.header", assert: "equals", expect: "request-shape" },
        { check: "body.cookie", assert: "equals", expect: "session=fixture-cookie" },
        { check: "body.body.name", assert: "equals", expect: "harness-api" },
      ],
    }],
  }, null, 2));
  requestShapeCaptures.length = 0;
  await executeOverlay(requestShapesPath, {}, true);
  assert.deepEqual(requestShapeCaptures, [{
    method: "POST",
    query: { source: "integration", page: "3" },
    header: "request-shape",
    cookie: "session=fixture-cookie",
    contentType: "application/json; charset=utf-8",
    body: { name: "harness-api" },
  }], "real HttpRunner must preserve HTTP method, query, custom header, cookie and JSON body");

  // Exercise real bearer and basic Authorization headers through upstream hrp.
  const authenticationPath = path.join(workspace, "authentication-headers.json");
  await writeFile(authenticationPath, JSON.stringify({
    config: {
      name: "real HttpRunner authentication header coverage",
      base_url: baseUrl,
      variables: { bearer_token: "fixture-bearer-token", basic_value: "Basic Zml4dHVyZS11c2VyOmZpeHR1cmUtcGFzcw==" },
    },
    teststeps: [
      {
        name: "send bearer authorization",
        request: { method: "GET", url: "/auth-check", headers: { Authorization: "Bearer $bearer_token" } },
        validate: [
          { check: "status_code", assert: "equals", expect: 200 },
          { check: "body.authorization", assert: "equals", expect: "Bearer fixture-bearer-token" },
        ],
      },
      {
        name: "send basic authorization",
        request: { method: "GET", url: "/auth-check", headers: { Authorization: "$basic_value" } },
        validate: [
          { check: "status_code", assert: "equals", expect: 200 },
          { check: "body.authorization", assert: "equals", expect: "Basic Zml4dHVyZS11c2VyOmZpeHR1cmUtcGFzcw==" },
        ],
      },
    ],
  }, null, 2));
  authenticationCaptures.length = 0;
  await executeOverlay(authenticationPath, {}, true);
  assert.deepEqual(authenticationCaptures, [
    "Bearer fixture-bearer-token",
    "Basic Zml4dHVyZS11c2VyOmZpeHR1cmUtcGFzcw==",
  ], "real HttpRunner must transmit bearer and basic Authorization headers without mutation");

  // Verify the real engine receives a file-download response with exact
  // payload bytes and trustworthy length, filename and SHA-256 metadata.
  const downloadPath = path.join(workspace, "file-download-response.json");
  await writeFile(downloadPath, JSON.stringify({
    config: {
      name: "real HttpRunner file download response coverage",
      base_url: baseUrl,
    },
    teststeps: [{
      name: "download deterministic PDF fixture",
      request: { method: "GET", url: "/download-fixture" },
      validate: [
        { check: "status_code", assert: "equals", expect: 200 },
        { check: "headers.Content-Type", assert: "equals", expect: "application/pdf" },
        { check: "headers.Content-Disposition", assert: "equals", expect: 'attachment; filename="harness-report.pdf"' },
        { check: "headers.Content-Length", assert: "equals", expect: String(downloadPayload.length) },
        { check: 'headers."X-Content-Sha256"', assert: "equals", expect: downloadSha256 },
        { check: "body", assert: "equals", expect: downloadPayload.toString("utf8") },
      ],
    }],
  }, null, 2));
  await executeOverlay(downloadPath, {}, true);

  // Extract a response header and reuse it in the next real HttpRunner request.
  const responseMetadataPath = path.join(workspace, "response-header-extraction.json");
  await writeFile(responseMetadataPath, JSON.stringify({
    config: {
      name: "real HttpRunner response header extraction and cookie persistence",
      base_url: baseUrl,
    },
    teststeps: [
      {
        name: "receive response header and session cookie",
        request: { method: "GET", url: "/response-metadata" },
        extract: { response_token: 'headers."X-Response-Token"' },
        validate: [
          { check: "status_code", assert: "equals", expect: 200 },
          { check: 'headers."X-Response-Token"', assert: "equals", expect: "response-token-42" },
        ],
      },
      {
        name: "reuse extracted response header and persisted cookie",
        request: {
          method: "GET",
          url: "/response-metadata-protected",
          headers: { "X-Response-Token": "$response_token" },
        },
        validate: [
          { check: "status_code", assert: "equals", expect: 200 },
          { check: "body.ok", assert: "equals", expect: true },
        ],
      },
    ],
  }, null, 2));
  responseMetadataRequests.length = 0;
  await executeOverlay(responseMetadataPath, {}, true);
  assert.deepEqual(responseMetadataRequests, [{
    token: "response-token-42",
    cookie: "harness_session=session-42",
  }], "HttpRunner must extract response headers and retain response cookies across steps");

  // Verify application/x-www-form-urlencoded fields using the real upstream engine.
  const formPath = path.join(workspace, "form-urlencoded.json");
  await writeFile(formPath, JSON.stringify({
    config: { name: "real HttpRunner URL encoded form coverage", base_url: baseUrl,
      variables: { form_user: "harness-user", form_note: "field with spaces" } },
    teststeps: [{
      name: "submit URL encoded form",
      request: {
        method: "POST", url: "/form-check",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        data: { username: "$form_user", note: "$form_note" },
      },
      validate: [
        { check: "status_code", assert: "equals", expect: 200 },
        { check: "body.fields.username", assert: "equals", expect: "harness-user" },
        { check: "body.fields.note", assert: "equals", expect: "field with spaces" },
      ],
    }],
  }, null, 2));
  formCaptures.length = 0;
  await executeOverlay(formPath, {}, true);
  assert.equal(formCaptures.length, 1, "real HttpRunner must send one URL encoded form request");
  assert.match(formCaptures[0].contentType, /^application\/x-www-form-urlencoded(?:;|$)/i);
  assert.deepEqual(formCaptures[0].fields, {
    username: "harness-user",
    note: "field with spaces",
  }, "real HttpRunner must preserve URL encoded form fields and variable interpolation");

  // Verify multipart upload bytes and filename using a real local file fixture.
  const uploadFilePath = path.join(workspace, "upload-fixture.txt");
  await writeFile(uploadFilePath, "httprunner-harness-upload-fixture", "utf8");
  const uploadPath = path.join(workspace, "multipart-upload.json");
  await writeFile(uploadPath, JSON.stringify({
    config: { name: "real HttpRunner multipart upload coverage", base_url: baseUrl },
    teststeps: [{
      name: "upload fixture file",
      request: {
        method: "POST", url: "/upload-check",
        upload: { attachment: `@${uploadFilePath}` },
      },
      validate: [
        { check: "status_code", assert: "equals", expect: 200 },
        { check: "body.fieldName", assert: "equals", expect: "attachment" },
        { check: "body.fileName", assert: "equals", expect: "upload-fixture.txt" },
        { check: "body.fileContent", assert: "equals", expect: "httprunner-harness-upload-fixture" },
      ],
    }],
  }, null, 2));
  uploadCaptures.length = 0;
  await executeOverlay(uploadPath, {}, true);
  assert.equal(uploadCaptures.length, 1, "real HttpRunner must send one multipart upload");
  assert.match(uploadCaptures[0].contentType, /^multipart\/form-data;\s*boundary=/i);
  assert.equal(uploadCaptures[0].boundaryPresent, true);
  assert.deepEqual({
    fieldName: uploadCaptures[0].fieldName,
    fileName: uploadCaptures[0].fileName,
    fileContent: uploadCaptures[0].fileContent,
  }, {
    fieldName: "attachment",
    fileName: "upload-fixture.txt",
    fileContent: "httprunner-harness-upload-fixture",
  }, "real HttpRunner multipart upload must preserve field name, filename and exact file bytes");

  // Native config.parameters data-driven execution and variable precedence:
  // parameter variables override config variables; step variables override parameters.
  const parameterPath = path.join(workspace, "parameterized-priority.yaml");
  await writeFile(parameterPath, `config:
  name: real HttpRunner parameterization and variable precedence
  base_url: ${baseUrl}
  variables:
    tenant: config-default
  parameters:
    case_id: [101, 202]
    tenant: [tenant-a, tenant-b]
  parameters_setting:
    pick_order: sequential
    strategies:
      case_id:
        name: case-id
        pick_order: sequential
      tenant:
        name: tenant
        pick_order: sequential
    limit: 4
teststeps:
  - name: parameter values override config variables
    request:
      method: GET
      url: /dataset/$case_id
      headers:
        X-Tenant: "$tenant"
    validate:
      - check: status_code
        assert: equals
        expect: 200
      - check: body.id
        assert: equals
        expect: $case_id
      - check: body.tenant
        assert: equals
        expect: $tenant
  - name: step variables override parameter variables
    variables:
      tenant: step-local
    request:
      method: GET
      url: /priority
      headers:
        X-Tenant: "$tenant"
    validate:
      - check: status_code
        assert: equals
        expect: 200
      - check: body.tenant
        assert: equals
        expect: step-local
`);
  parameterRequests.length = 0;
  await executeOverlay(parameterPath, {}, true, 4);
  assert.equal(parameterRequests.length, 8,
    "four parameter combinations must execute both testcase steps");
  const actualParameterCombinations = parameterRequests
    .filter(item => item.pathname.startsWith("/dataset/"))
    .map(item => `${item.pathname}|${item.tenant}`)
    .sort();
  assert.deepEqual(actualParameterCombinations, [
    "/dataset/101|tenant-a",
    "/dataset/101|tenant-b",
    "/dataset/202|tenant-a",
    "/dataset/202|tenant-b",
  ], `parameterization must execute every Cartesian-product combination exactly once and override config variables; captured requests: ${JSON.stringify(parameterRequests)}; captured HttpRunner output: ${lastEngineOutput.slice(-12000)}`);
  assert.deepEqual(parameterRequests.filter(item => item.pathname === "/priority"),
    Array.from({ length: 4 }, () => ({ pathname: "/priority", tenant: "step-local" })),
    "step variables must override parameter variables for each iteration");

  // External CSV datasets are part of HttpRunner's native parameterize() contract.
  // Verify the pinned runner reads the file relative to the project and maps CSV
  // header columns to the hyphen-separated parameter names.
  const csvDatasetPath = path.join(workspace, "parameter-data.csv");
  await writeFile(csvDatasetPath, "case_id,tenant\n101,csv-tenant-a\n202,csv-tenant-b\n");
  const csvParameterPath = path.join(workspace, "parameterized-csv.yaml");
  await writeFile(csvParameterPath, `config:
  name: real HttpRunner CSV parameterize dataset
  base_url: ${baseUrl}
  variables:
    dataset_file: parameter-data.csv
  parameters:
    case_id-tenant: ${"${parameterize($dataset_file)}"}
  parameters_setting:
    pick_order: sequential
teststeps:
  - name: execute one request for each CSV row
    request:
      method: GET
      url: /dataset/$case_id
      headers:
        X-Tenant: "$tenant"
    validate:
      - check: status_code
        assert: equals
        expect: 200
      - check: body.tenant
        assert: equals
        expect: $tenant
`);
  parameterRequests.length = 0;
  await executeOverlay(csvParameterPath, {}, true, 2);
  assert.deepEqual(parameterRequests, [
    { pathname: "/dataset/101", tenant: "csv-tenant-a" },
    { pathname: "/dataset/202", tenant: "csv-tenant-b" },
  ], `CSV parameterize() must execute each row once and bind header names; captured requests: ${JSON.stringify(parameterRequests)}; captured HttpRunner output: ${lastEngineOutput.slice(-12000)}`);

  // JSON testcase format must preserve the same native inline parameter
  // expansion semantics as YAML. This is not a JSON external-dataset feature:
  // upstream parameterize() is specifically a CSV loader.
  const jsonParameterPath = path.join(workspace, "parameterized-inline.json");
  await writeFile(jsonParameterPath, JSON.stringify({
    config: {
      name: "real HttpRunner JSON testcase parameterization",
      base_url: baseUrl,
      // Keep related values in one composite parameter so each row is
      // paired. Separate parameter arrays form a Cartesian product upstream.
      parameters: {
        "case_id-tenant": [
          [303, "json-tenant-a"],
          [404, "json-tenant-b"],
        ],
      },
      parameters_setting: {
        pick_order: "sequential",
        strategies: {
          "case_id-tenant": { name: "case-id-tenant", pick_order: "sequential" },
        },
        limit: 2,
      },
    },
    teststeps: [{
      name: "execute JSON testcase parameter values",
      request: {
        method: "GET",
        url: "/dataset/$case_id",
        headers: { "X-Tenant": "$tenant" },
      },
      validate: [
        { check: "status_code", assert: "equals", expect: 200 },
        { check: "body.id", assert: "equals", expect: "$case_id" },
        { check: "body.tenant", assert: "equals", expect: "$tenant" },
      ],
    }],
  }, null, 2));
  parameterRequests.length = 0;
  await executeOverlay(jsonParameterPath, {}, true, 2);
  assert.deepEqual(parameterRequests, [
    { pathname: "/dataset/303", tenant: "json-tenant-a" },
    { pathname: "/dataset/404", tenant: "json-tenant-b" },
  ], `JSON testcase inline parameterization must execute the expected iterations and bind values; captured requests: ${JSON.stringify(parameterRequests)}; captured HttpRunner output: ${lastEngineOutput.slice(-12000)}`);

  // Random parameter strategy: validate the real upstream engine selects
  // only configured values and honors the requested iteration limit. Do not
  // assert a particular order or require all values to appear; random sampling
  // is with replacement in the pinned HttpRunner implementation.
  const randomParameterPath = path.join(workspace, "parameterized-random.yaml");
  await writeFile(randomParameterPath, `config:
  name: real HttpRunner random parameter strategy
  base_url: ${baseUrl}
  parameters:
    random_id: [701, 702, 703, 704, 705]
  parameters_setting:
    pick_order: random
    limit: 12
teststeps:
  - name: execute one randomly selected parameter
    request:
      method: GET
      url: /random/$random_id
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  parameterRequests.length = 0;
  await executeOverlay(randomParameterPath, {}, true, 12);
  assert.equal(parameterRequests.length, 12,
    `random parameter strategy must honor limit=12; captured requests: ${JSON.stringify(parameterRequests)}`);
  assert.ok(parameterRequests.every(item =>
    /^\/random\/(701|702|703|704|705)$/.test(item.pathname)),
  `random parameter strategy must select only configured values; captured requests: ${JSON.stringify(parameterRequests)}`);

  // Unique strategy is a no-replacement permutation of the sequential
  // Cartesian dataset. A limit larger than the dataset must stop at its size.
  const uniqueParameterPath = path.join(workspace, "parameterized-unique.yaml");
  await writeFile(uniqueParameterPath, `config:
  name: real HttpRunner unique parameter strategy
  base_url: ${baseUrl}
  parameters:
    unique_id: [801, 802, 803, 804, 805]
  parameters_setting:
    pick_order: unique
    limit: 12
teststeps:
  - name: execute each unique parameter once
    request:
      method: GET
      url: /random/$unique_id
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  parameterRequests.length = 0;
  await executeOverlay(uniqueParameterPath, {}, true, 5);
  assert.equal(parameterRequests.length, 5,
    `unique parameter strategy must cap limit=12 to the five available values; captured requests: ${JSON.stringify(parameterRequests)}`);
  assert.deepEqual([...parameterRequests].map(item => item.pathname).sort(),
    ["/random/801", "/random/802", "/random/803", "/random/804", "/random/805"],
    `unique parameter strategy must visit every configured value exactly once; captured requests: ${JSON.stringify(parameterRequests)}`);

  // Mixed unique + random strategy: unique applies to the sequential dataset,
  // while random dimensions are sampled independently with replacement.
  const mixedParameterPath = path.join(workspace, "parameterized-mixed-unique-random.yaml");
  await writeFile(mixedParameterPath, `config:
  name: real HttpRunner mixed unique and random parameter strategy
  base_url: ${baseUrl}
  parameters:
    unique_id: [901, 902, 903, 904, 905]
    random_id: [911, 912, 913, 914]
  parameters_setting:
    pick_order: unique
    limit: 12
    strategies:
      random_id:
        name: random-id
        pick_order: random
teststeps:
  - name: execute unique and random dimensions together
    request:
      method: GET
      url: /mixed/$unique_id/$random_id
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  parameterRequests.length = 0;
  await executeOverlay(mixedParameterPath, {}, true, 5);
  assert.equal(parameterRequests.length, 5,
    `mixed unique + random strategy must execute five unique sequential rows; captured requests: ${JSON.stringify(parameterRequests)}`);
  const mixedRows = parameterRequests.map(item => {
    const match = item.pathname.match(/^\/mixed\/(901|902|903|904|905)\/(911|912|913|914)$/);
    assert.ok(match, `mixed strategy must use configured unique and random values; got ${item.pathname}`);
    return { uniqueId: match[1], randomId: match[2] };
  });
  assert.deepEqual(mixedRows.map(row => row.uniqueId).sort(),
    ["901", "902", "903", "904", "905"],
    "mixed unique + random strategy must visit each sequential unique value exactly once");

  // A global unique mode must not erase the iteration limit when every
  // parameter dimension explicitly overrides its strategy to random. With no
  // sequential Cartesian rows, upstream random dimensions still run limit times.
  const allRandomOverridePath = path.join(workspace, "parameterized-unique-all-random-overrides.yaml");
  await writeFile(allRandomOverridePath, `config:
  name: real HttpRunner unique with all-random overrides
  base_url: ${baseUrl}
  parameters:
    random_id: [921, 922, 923, 924, 925]
  parameters_setting:
    pick_order: unique
    limit: 5
    strategies:
      random_id:
        name: random-id
        pick_order: random
teststeps:
  - name: execute random override under global unique mode
    request:
      method: GET
      url: /random/$random_id
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  parameterRequests.length = 0;
  await executeOverlay(allRandomOverridePath, {}, true, 5);
  assert.equal(parameterRequests.length, 5,
    `global unique plus all-random overrides must preserve limit=5; captured requests: ${JSON.stringify(parameterRequests)}`);
  assert.ok(parameterRequests.every(item =>
    /^\/random\/(921|922|923|924|925)$/.test(item.pathname)),
  `all-random overrides must select only configured values; captured requests: ${JSON.stringify(parameterRequests)}`);

  // Step-level parameterization repeats only the configured step. Request
  // fields are interpolated per parameter row; upstream preserves StepConfig.Name.
  const stepParameterPath = path.join(workspace, "step-parameterized.yaml");
  await writeFile(stepParameterPath, `config:
  name: real HttpRunner step-level parameterization
  base_url: ${baseUrl}
teststeps:
  - name: "step parameter request for $case_id"
    # Related values must share one composite parameter row. Independent
    # arrays are expanded as a Cartesian product by upstream HttpRunner.
    parameters:
      case_id-tenant:
        - [501, step-tenant-a]
        - [502, step-tenant-b]
    parameters_setting:
      pick_order: sequential
      strategies:
        case_id-tenant:
          name: case-id-tenant
          pick_order: sequential
      limit: 2
    request:
      method: GET
      url: /dataset/$case_id
      headers:
        X-Tenant: "$tenant"
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  parameterRequests.length = 0;
  await executeOverlay(stepParameterPath, {}, true, 1, { expectedTeststeps: 2 });
  assert.deepEqual(parameterRequests, [
    { pathname: "/dataset/501", tenant: "step-tenant-a" },
    { pathname: "/dataset/502", tenant: "step-tenant-b" },
  ], `step-level parameters must execute each value once and remain scoped to the step; captured requests: ${JSON.stringify(parameterRequests)}; output: ${lastEngineOutput.slice(-12000)}`);
  // Upstream HttpRunner 5.0 expands request fields for each step parameter,
  // but preserves the literal StepConfig.Name and appends its parameter label
  // (for example: "[params_501-step-tenant-a]"). Do not require name-template
  // interpolation: it is not part of the verified upstream behavior.

  // HttpRunner's native StepConfig.Loops repeats the parameterized step
  // in outer-loop order: each dataset row is visited once per loop round.
  const stepLoopPath = path.join(workspace, "step-parameterized-loop.yaml");
  await writeFile(stepLoopPath, `config:
  name: real HttpRunner step-level parameterization with loops
  base_url: ${baseUrl}
teststeps:
  - name: "loop parameter request for $case_id"
    loops: 2
    parameters:
      case_id-tenant:
        - [601, loop-tenant-a]
        - [602, loop-tenant-b]
    parameters_setting:
      pick_order: sequential
      strategies:
        case_id-tenant:
          name: case-id-tenant
          pick_order: sequential
      limit: 2
    request:
      method: GET
      url: /dataset/$case_id
      headers:
        X-Tenant: "$tenant"
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  parameterRequests.length = 0;
  await executeOverlay(stepLoopPath, {}, true, 1, { expectedTeststeps: 4 });
  assert.deepEqual(parameterRequests, [
    { pathname: "/dataset/601", tenant: "loop-tenant-a" },
    { pathname: "/dataset/602", tenant: "loop-tenant-b" },
    { pathname: "/dataset/601", tenant: "loop-tenant-a" },
    { pathname: "/dataset/602", tenant: "loop-tenant-b" },
  ], `HttpRunner loops must repeat the complete step-parameter dataset in outer-loop order; captured requests: ${JSON.stringify(parameterRequests)}; output: ${lastEngineOutput.slice(-12000)}`);


  // Require an actual HTTP/2 TLS/ALPN exchange, not merely a successful HTTP response.
  const http2Path = path.join(workspace, "http2-protocol.yaml");
  const http2FixtureUrl = new URL(http2Fixture.url);
  await writeFile(http2Path, `config:
  name: real HttpRunner HTTP/2 protocol coverage
  base_url: ${http2FixtureUrl.origin}
teststeps:
  - name: HTTP/2 POST with query and headers
    request:
      method: POST
      url: /h2
      http2: true
      params:
        source: harness-http2
      headers:
        X-Harness-Test: http2-fixture
        Content-Type: application/json
      json:
        name: protocol-v2
    validate:
      - check: status_code
        assert: equals
        expect: 200
      - check: proto
        assert: equals
        expect: HTTP/2.0
      - check: body.proto
        assert: equals
        expect: HTTP/2.0
      - check: body.method
        assert: equals
        expect: POST
      - check: body.query
        assert: equals
        expect: harness-http2
      - check: body.header
        assert: equals
        expect: http2-fixture
      - check: body.name
        assert: equals
        expect: protocol-v2
`, "utf8");
  await executeOverlay(http2Path, {}, true, 1, { expectedTeststeps: 1 });
  // Exercise the pinned upstream WebSocket protocol against a deterministic
  // local Gorilla WebSocket peer. No public echo service or external network
  // is involved; the peer echoes text/binary messages and uses Gorilla's
  // protocol-compliant default ping/pong and close handlers.
  const websocketPath = path.join(workspace, "websocket-protocol.yaml");
  const websocketFixtureUrl = new URL(websocketFixture.url);
  await writeFile(websocketPath, `config:
  name: real HttpRunner WebSocket protocol coverage
  base_url: ${websocketFixtureUrl.origin}
teststeps:
  - name: open local WebSocket and validate handshake
    websocket:
      type: open
      url: /ws
      headers:
        X-Harness-WebSocket: local-fixture
    validate:
      - check: status_code
        assert: equals
        expect: 101
      - check: headers.Connection
        assert: equals
        expect: Upgrade
  - name: send WebSocket ping and receive pong
    websocket:
      type: ping
      url: /ws
      text: harness-ping
      timeout: 5000
  - name: write and read text message
    websocket:
      type: wr
      url: /ws
      text: websocket-roundtrip
      timeout: 5000
    validate:
      - check: body
        assert: equals
        expect: websocket-roundtrip
  - name: write JSON message
    websocket:
      type: w
      url: /ws
      text: '{"message":"json-roundtrip","count":7}'
  - name: read JSON message and extract variable
    websocket:
      type: r
      url: /ws
      timeout: 5000
    extract:
      received_message: body.message
    validate:
      - check: body.message
        assert: equals
        expect: json-roundtrip
      - check: body.count
        assert: equals
        expect: 7
  - name: reuse extracted variable in another write-read
    websocket:
      type: wr
      url: /ws
      text: "$received_message"
      timeout: 5000
    validate:
      - check: body
        assert: equals
        expect: json-roundtrip
  - name: close WebSocket with normal closure
    websocket:
      type: close
      url: /ws
      close_status: 1000
      timeout: 5000
    validate:
      - check: status_code
        assert: equals
        expect: 1000
`);
  await executeOverlay(websocketPath, {}, true, 1, { expectedTeststeps: 7 });

  // The pinned upstream loader reads the project-root .env while loading a
  // testcase, merges it into config.environs, then gives environs precedence
  // over config.variables. Keep this fixture isolated from the host process.
  await writeFile(path.join(workspace, ".env"), "tenant=from-dotenv\n");
  const environmentPath = path.join(workspace, "env-loading.yaml");
  const environmentFixture = await readFile(
    path.resolve("tests/compatibility/env-loading.yaml"), "utf8",
  );
  await writeFile(environmentPath, environmentFixture.replace(
    "http://127.0.0.1:18080", baseUrl,
  ));
  environmentRequests.length = 0;
  await executeOverlay(environmentPath, { tenant: "from-workflow-overlay" }, true);
  assert.deepEqual(environmentRequests, [{ tenant: "from-dotenv" }],
    ".env values must override testcase environs and config variables in the real upstream runner");

  // Explicit OS environment values must remain authoritative over project .env.
  // Pass a child-only environment so this test never mutates the harness process.
  environmentRequests.length = 0;
  await executeOverlay(environmentPath, { tenant: "from-workflow-overlay" }, true, 1, {
    env: { ...process.env, tenant: "from-os-environment" },
  });
  assert.deepEqual(environmentRequests, [{ tenant: "from-os-environment" }],
    "OS environment values must override project .env, testcase environs and workflow overlay");

  // Verify the upstream Go function-plugin path end to end: scaffold a real
  // Go project, build debugtalk.go into debugtalk.bin, then call its Sum
  // function from a testcase through the embedded HttpRunner engine.
  console.log(JSON.stringify({ integrationStage: "go-plugin-project-setup" }));
  const goPluginRoot = path.join(workspace, "go-plugin-acceptance");
  const goPluginProjectName = "native-go-plugin-project";
  const goPluginProject = path.join(goPluginRoot, goPluginProjectName);
  await mkdir(goPluginRoot, { recursive: true });
  const goScaffold = await engine.executeCommand("startproject", [
    goPluginProjectName, "--go",
  ], { cwd: goPluginRoot, timeoutMs: 30000 });
  assert.equal(goScaffold.status, "succeeded",
    "pinned hrp startproject --go must create a Go plugin project: " + JSON.stringify(goScaffold));
  const goPluginSource = path.join(goPluginProject, "plugin", "debugtalk.go");
  const goPluginSourceText = await readFile(goPluginSource, "utf8");
  assert.ok(goPluginSourceText.includes("func Sum("),
    "Go scaffold must include the canonical Sum custom function");
  let goPluginBuildOutput = "";
  console.log(JSON.stringify({ integrationStage: "go-plugin-build-start" }));
  const goPluginBuild = await engine.executeCommand("build", ["debugtalk.go", "-o", goPluginProject], {
    cwd: path.dirname(goPluginSource), timeoutMs: 300000,
    onOutput: event => { goPluginBuildOutput = (goPluginBuildOutput + event.text).slice(-32768); },
  });
  assert.equal(goPluginBuild.status, "succeeded",
    "HttpRunner must build the Go plugin into debugtalk.bin: " + JSON.stringify(goPluginBuild) + "; output: " + goPluginBuildOutput);
  // HttpRunner's documented Go plugin layout places debugtalk.bin at the
  // project root (the same root used for testcase execution), even though the
  // scaffold keeps debugtalk.go under plugin/. Without -o, hrp build writes
  // the binary beside the source and the engine cannot discover it from the
  // project root.
  const goPluginBinary = path.join(goPluginProject, "debugtalk.bin");
  const goPluginBinaryStat = await stat(goPluginBinary);
  assert.ok(goPluginBinaryStat.isFile() && goPluginBinaryStat.size > 0,
    "Go plugin build must produce a non-empty debugtalk.bin");
  const goPluginGeneratedSource = await readFile(path.join(path.dirname(goPluginSource), "debugtalk_gen.go"), "utf8");
  assert.match(goPluginGeneratedSource, /Register\("Sum",\s*Sum\)/,
    "HttpRunner Go plugin build must register the scaffold Sum function using its exported Go name");
  // Place the testcase beside debugtalk.bin: upstream LocatePlugin searches
  // upward from the testcase directory and does not recursively search child
  // directories such as the scaffold's plugin/ folder.
  const goPluginCase = path.join(goPluginProject, "go-custom-function.yaml");
  await writeFile(goPluginCase, `config:
  name: real HttpRunner Go plugin custom function
  base_url: ${baseUrl}
  plugin: {}
  variables:
    go_sum_result: "${"${Sum(19, 23)}"}"
teststeps:
  - name: invoke Go plugin function
    request:
      method: GET
      url: ${baseUrl}/hook-check
      params:
        value: "$go_sum_result"
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  hookRequests.length = 0;
  console.log(JSON.stringify({ integrationStage: "go-plugin-runtime-start" }));
  // Enable upstream plugin-process debug logs so registration/handshake failures are visible in CI output.
  await executeOverlay(goPluginCase, {}, true, 1, { cwd: goPluginProject, runArgs: ["--log-plugin"] });
  assert.deepEqual(hookRequests, [{ value: "42" }],
    "real HttpRunner must invoke the compiled Go plugin custom function from a testcase");

  // Verify the upstream Python function plugin contract, including custom
  // function interpolation and per-step setup/teardown hook ordering. Keep
  // this plugin in an isolated nested project so it cannot affect other cases.
  console.log(JSON.stringify({ integrationStage: "python-plugin-project-setup" }));
  const pluginProject = path.join(workspace, "plugin-project");
  await (await import("node:fs/promises")).mkdir(pluginProject, { recursive: true });
  const hookEventsPath = path.join(pluginProject, "hook-events.jsonl");
  await writeFile(path.join(pluginProject, "requirements.txt"), "six==1.16.0\n");
  const pluginRequirements = await projectPythonEnvironmentManager.inspect(pluginProject);
  const pluginEnvironment = await projectPythonEnvironmentManager.install(pluginProject, {
    expectedSha256: pluginRequirements.sha256,
  });
  assert.ok(pluginEnvironment.venvPython && pluginEnvironment.venvPython.includes("project-python-envs"),
    "custom Python dependencies must be installed into the isolated project environment");
  await writeFile(path.join(pluginProject, "debugtalk.py"), `import json
from pathlib import Path
import six

def custom_sum(left, right):
    return int(six.text_type(left)) + int(six.text_type(right))

def record_hook(event, name):
    with Path(__file__).with_name("hook-events.jsonl").open("a", encoding="utf-8") as stream:
        stream.write(json.dumps({"event": event, "name": name}) + "\\n")

def setup_hook_example(name):
    record_hook("setup", name)

def teardown_hook_example(name):
    record_hook("teardown", name)
`);
  // Separate Python plugin source generation from subsequent RPC startup.
  let pluginBuildOutput = "";
  console.log(JSON.stringify({ integrationStage: "python-plugin-build-start" }));
  let selectedPluginBuildPython = null;
  const pluginBuild = await engine.executeCommand("build", ["debugtalk.py"], {
    cwd: pluginProject, timeoutMs: 120000,
    onOutput: event => { pluginBuildOutput = (pluginBuildOutput + event.text).slice(-32768); },
    onState: state => { if (state.status === "running") selectedPluginBuildPython = state.python; },
  });
  assert.equal(selectedPluginBuildPython?.source, "project",
    "HttpRunner plugin build must select the isolated project Python environment");
  assert.equal(selectedPluginBuildPython?.executable, pluginEnvironment.venvPython,
    "HttpRunner plugin build metadata must identify the project's Python executable");
  assert.equal(pluginBuild.status, "succeeded",
    "HttpRunner must build the Python plugin before execution: " + JSON.stringify(pluginBuild) + "; output: " + pluginBuildOutput);
  const generatedPluginPath = path.join(pluginProject, ".debugtalk_gen.py");
  const generatedPlugin = await readFile(generatedPluginPath, "utf8");
  for (const functionName of ["custom_sum", "setup_hook_example", "teardown_hook_example"]) {
    assert.ok(generatedPlugin.includes('funppy.register("' + functionName + '", ' + functionName + ')'),
      "HttpRunner generated Python plugin must register " + functionName + "; generated source: " + generatedPlugin);
  }
  const customFunctionPath = path.join(pluginProject, "custom-function-hooks.yaml");
  await writeFile(customFunctionPath, `config:
  name: real HttpRunner custom functions and hooks
  base_url: ${baseUrl}
  plugin: {}
  variables:
    custom_result: "${"${custom_sum(19, 23)}"}"
teststeps:
  - name: custom function and hook execution
    variables:
      name: hook-fixture
    setup_hooks:
      - ${"${setup_hook_example($name)}"}
    request:
      method: GET
      url: /hook-check
      params:
        value: "$custom_result"
    teardown_hooks:
      - ${"${teardown_hook_example($name)}"}
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  hookRequests.length = 0;
  let selectedProjectPython = null;
  console.log(JSON.stringify({ integrationStage: "python-plugin-runtime-start" }));
  await executeOverlay(customFunctionPath, {}, true, 1, {
    cwd: pluginProject,
    onState: state => { if (state.status === "running") selectedProjectPython = state.python; },
  });
  assert.equal(selectedProjectPython?.source, "project",
    "HttpRunner execution must select the isolated project Python environment");
  assert.equal(selectedProjectPython?.executable, pluginEnvironment.venvPython,
    "execution metadata must identify the project environment Python executable");
  assert.deepEqual(hookRequests, [{ value: "42" }],
    "real HttpRunner must evaluate custom Python functions in testcase variables");
  const hookEvents = (await readFile(hookEventsPath, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(hookEvents, [
    { event: "setup", name: "hook-fixture" },
    { event: "teardown", name: "hook-fixture" },
  ], "real HttpRunner must execute setup_hooks before the request and teardown_hooks after it");

  // Verify --log-plugin changes the upstream function-plugin logger from
  // INFO to DEBUG. Use a distinct plugin path so the process-wide plugin cache
  // cannot reuse the earlier fixture initialized with the default log level.
  console.log(JSON.stringify({ integrationStage: "python-plugin-debug-logging" }));
  const pluginLogProject = path.join(workspace, "plugin-log-project");
  await mkdir(pluginLogProject, { recursive: true });
  await writeFile(path.join(pluginLogProject, "requirements.txt"), "six==1.16.0\n");
  await writeFile(path.join(pluginLogProject, "debugtalk.py"), `def log_plugin_probe():
    return "plugin-log-enabled"
`);
  const pluginLogPath = path.join(pluginLogProject, "plugin-log.yaml");
  await writeFile(pluginLogPath, `config:
  name: enable HttpRunner plugin debug logging
  base_url: ${baseUrl}
  plugin: {}
  variables:
    plugin_result: "\${log_plugin_probe()}"
teststeps:
  - name: execute a real Python plugin function
    request:
      method: GET
      url: /hook-check?value=$plugin_result
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  hookRequests.length = 0;
  await executeOverlay(pluginLogPath, {}, true, 1, {
    cwd: pluginLogProject,
    runArgs: ["--log-plugin"],
    requiredOutput: ["set plugin log level", "level=debug"],
  });
  assert.deepEqual(hookRequests, [{ value: "plugin-log-enabled" }],
    "HttpRunner --log-plugin must preserve real Python plugin function execution");
  // Keep the following dependency-generation assertion independent from the
  // preceding --log-plugin testcase, which uses the same local HTTP fixture.
  hookRequests.length = 0;

  // Change the project dependency generation and prove the real engine resolves
  // the new environment for both plugin compilation and testcase execution.
  console.log(JSON.stringify({ integrationStage: "python-plugin-environment-switch" }));
  await writeFile(path.join(pluginProject, "requirements.txt"), "six==1.15.0\n");
  const updatedRequirements = await projectPythonEnvironmentManager.inspect(pluginProject);
  assert.notEqual(updatedRequirements.sha256, pluginRequirements.sha256,
    "a requirements change must produce a distinct project environment generation");
  const updatedPluginEnvironment = await projectPythonEnvironmentManager.install(pluginProject, {
    expectedSha256: updatedRequirements.sha256,
  });
  assert.notEqual(updatedPluginEnvironment.venvDir, pluginEnvironment.venvDir,
    "changed requirements must publish a new isolated environment");
  await (await import("node:fs/promises")).access(pluginEnvironment.venvPython);
  let switchedBuildPython = null;
  const switchedBuild = await engine.executeCommand("build", ["debugtalk.py"], {
    cwd: pluginProject, timeoutMs: 120000,
    onState: state => { if (state.status === "running") switchedBuildPython = state.python; },
  });
  assert.equal(switchedBuild.status, "succeeded",
    "HttpRunner must rebuild the plugin after a dependency generation change: " + JSON.stringify(switchedBuild));
  assert.equal(switchedBuildPython?.executable, updatedPluginEnvironment.venvPython,
    "plugin rebuild must select the newly installed project Python environment");
  hookRequests.length = 0;
  let switchedRunPython = null;
  await executeOverlay(customFunctionPath, {}, true, 1, {
    cwd: pluginProject,
    onState: state => { if (state.status === "running") switchedRunPython = state.python; },
  });
  assert.equal(switchedRunPython?.executable, updatedPluginEnvironment.venvPython,
    "testcase execution must select the newly installed project Python environment");
  assert.deepEqual(hookRequests, [{ value: "42" }],
    "custom functions must continue to work after switching project dependency generations");
  const switchedInventory = await projectPythonEnvironmentManager.list(pluginProject);
  assert.equal(switchedInventory.environments.length, 2,
    "the previous project environment must remain available after a successful switch");
  assert.equal(switchedInventory.currentSha256, updatedRequirements.sha256,
    "the new requirements generation must become current");

  // A failed replacement must not damage the last successful generation.
  console.log(JSON.stringify({ integrationStage: "python-plugin-failed-replacement-recovery" }));
  await writeFile(path.join(pluginProject, "requirements.txt"), "six==1.14.0\n");
  const failingRequirements = await projectPythonEnvironmentManager.inspect(pluginProject);
  const failingEnvironmentManager = new ProjectPythonEnvironmentManager({
    appDataDir, pythonExecutable: testPythonExecutable, platform: runtimePlatform,
    spawnImpl: (executable, args, options) => args[0] === "-m" && args[1] === "pip"
      ? spawn(executable, ["-c", "import sys; sys.stderr.write('simulated plugin dependency failure'); sys.exit(1)"], options)
      : spawn(executable, args, options),
  });
  await assert.rejects(
    failingEnvironmentManager.install(pluginProject, { expectedSha256: failingRequirements.sha256 }),
    /simulated plugin dependency failure/,
    "a failed pip replacement must be surfaced to the caller",
  );
  await (await import("node:fs/promises")).access(updatedPluginEnvironment.venvPython);
  assert.equal(await projectPythonEnvironmentManager.resolve(pluginProject), null,
    "a failed replacement must not silently run with dependencies that do not match requirements.txt");
  await writeFile(path.join(pluginProject, "requirements.txt"), "six==1.15.0\n");
  const recoveredPluginEnvironment = await projectPythonEnvironmentManager.resolve(pluginProject);
  assert.equal(recoveredPluginEnvironment?.venvPython, updatedPluginEnvironment.venvPython,
    "restoring the last successful requirements must make its existing environment reusable");
  // Isolate the recovery execution from the prior dependency-generation run.
  hookRequests.length = 0;
  let recoveredRunPython = null;
  await executeOverlay(customFunctionPath, {}, true, 1, {
    cwd: pluginProject,
    onState: state => { if (state.status === "running") recoveredRunPython = state.python; },
  });
  assert.equal(recoveredRunPython?.executable, updatedPluginEnvironment.venvPython,
    "the real HttpRunner engine must resume using the preserved successful environment");
  assert.deepEqual(hookRequests, [{ value: "42" }],
    "custom Python plugin functions must still work after failed replacement recovery");

  console.log(JSON.stringify({ integrationStage: "python-plugin-environment-cleanup" }));
  const cleanupResult = await projectPythonEnvironmentManager.cleanup(pluginProject, { keep: 1 });
  assert.equal(cleanupResult.currentSha256, updatedRequirements.sha256,
    "cleanup must always retain the environment matching the current requirements");
  assert.equal(cleanupResult.removed.length, 1,
    "cleanup must remove the superseded generation when retention is one");
  await (await import("node:fs/promises")).access(updatedPluginEnvironment.venvPython);
  let postCleanupRunPython = null;
  await executeOverlay(customFunctionPath, {}, true, 1, {
    cwd: pluginProject,
    onState: state => { if (state.status === "running") postCleanupRunPython = state.python; },
  });
  assert.equal(postCleanupRunPython?.executable, updatedPluginEnvironment.venvPython,
    "the current plugin environment must remain executable after cleanup");
  assert.equal((await projectPythonEnvironmentManager.list(pluginProject)).environments.length, 1,
    "cleanup inventory must contain only the retained current generation");

  const loginPath = path.join(workspace, "workflow-login.json");
  const protectedPath = path.join(workspace, "workflow-protected.yaml");
  const loginTestcase = {
    config: { name: "real workflow login and token extraction", base_url: baseUrl },
    teststeps: [{
      name: "login and export access token",
      request: { method: "GET", url: "/login" },
      extract: { access_token: "body.token" },
      validate: [{ check: "status_code", assert: "equals", expect: 200 }],
    }],
  };
  await writeFile(loginPath, JSON.stringify(loginTestcase, null, 2));
  await writeFile(protectedPath, `config:
  name: real workflow protected request
  base_url: ${baseUrl}
  variables:
    access_token: original-token
teststeps:
  - name: use token from previous request
    request:
      method: GET
      url: /protected
      headers:
        X-Workflow-Token: "$access_token"
    validate:
      - check: status_code
        assert: equals
        expect: 200
      - check: body.token
        assert: equals
        expect: real-login-token
`);
  const workflowEvents = [];
  const workflowResult = await executeWorkflowSequence({
    preflight: { runnable: true, steps: [
      { nodeId: "login", type: "request", title: "Login", args: ["run", "workflow-login.json", "--log-json"] },
      { nodeId: "extract-token", type: "extract", title: "Extract token", config: { mappings: [
        { name: "access_token", fromNodeId: "login", path: "access_token" },
      ] } },
      { nodeId: "protected", type: "request", title: "Protected request", args: ["run", "workflow-protected.yaml", "--log-json"] },
    ] },
    engineService: engine,
    cwd: workspace,
    resolveTestcase: async relative => ({ relative, absolute: path.join(workspace, relative) }),
    onEvent: event => workflowEvents.push(event),
  });
  if (workflowResult.status !== "succeeded") {
    console.error(JSON.stringify({
      steps: workflowResult.steps,
      receivedTokens,
      engineLogs: workflowEvents.filter(event => event.type === "log").map(event => ({ nodeId: event.nodeId, stream: event.stream, text: event.text })),
    }, null, 2));
  }
  assert.equal(workflowResult.status, "succeeded", JSON.stringify(workflowResult.steps));
  assert.deepEqual(receivedTokens, ["real-login-token"]);
  assert.deepEqual(workflowResult.contextNames, ["access_token"]);
  assert.deepEqual(workflowResult.steps.map(step => step.status), ["succeeded", "succeeded", "succeeded"]);
  assert.equal((await readFile(protectedPath, "utf8")).includes("original-token"), true);

  const slowPath = path.join(workspace, "workflow-slow.yaml");
  await writeFile(slowPath, `config:
  name: real workflow cancellation and timeout cleanup
  base_url: ${baseUrl}
  variables:
    access_token: original-token
teststeps:
  - name: slow request
    request:
      method: GET
      url: /slow
      headers:
        X-Workflow-Token: "$access_token"
    validate:
      - check: status_code
        assert: equals
        expect: 200
`);
  const sequencePreflight = () => ({ runnable: true, steps: [
    { nodeId: "login", type: "request", title: "Login", args: ["run", "workflow-login.json", "--log-json"] },
    { nodeId: "extract-token", type: "extract", title: "Extract token", config: { mappings: [
      { name: "access_token", fromNodeId: "login", path: "access_token" },
    ] } },
    { nodeId: "slow", type: "request", title: "Slow request", args: ["run", "workflow-slow.yaml", "--log-json"] },
  ] });
  const cancelController = new AbortController();
  let cancelTimer;
  const cancelled = await executeWorkflowSequence({
    preflight: sequencePreflight(),
    engineService: engine,
    cwd: workspace,
    signal: cancelController.signal,
    resolveTestcase: async relative => ({ relative, absolute: path.join(workspace, relative) }),
    onEvent: event => {
      if (event.type === "step-start" && event.nodeId === "slow") {
        cancelTimer = setTimeout(() => cancelController.abort(), 150);
      }
    },
  });
  if (cancelTimer) clearTimeout(cancelTimer);
  assert.equal(cancelled.status, "cancelled", JSON.stringify(cancelled.steps));
  assert.equal(cancelled.steps.at(-1).status, "cancelled");
  assert.deepEqual((await (await import("node:fs/promises")).readdir(workspace)).filter(name => name.startsWith("harness-workflow-")), []);

  const timeoutEngine = new HttpRunnerEngineService({ runtimeManager, defaultTimeoutMs: 700 });
  const timedOut = await executeWorkflowSequence({
    preflight: sequencePreflight(),
    engineService: timeoutEngine,
    cwd: workspace,
    resolveTestcase: async relative => ({ relative, absolute: path.join(workspace, relative) }),
  });
  assert.equal(timedOut.status, "failed", JSON.stringify(timedOut.steps));
  assert.equal(timedOut.steps.at(-1).status, "timed_out", JSON.stringify(timedOut.steps));
  assert.deepEqual((await (await import("node:fs/promises")).readdir(workspace)).filter(name => name.startsWith("harness-workflow-")), []);

  const leftovers = (await (await import("node:fs/promises")).readdir(workspace)).filter(name => name.startsWith("harness-workflow-"));
  assert.deepEqual(leftovers, []);

  // Exercise the pinned upstream HttpRunner HTTP server through the managed
  // runtime. The upstream server exposes GET /ping and GET / as its ping API.
  console.log(JSON.stringify({ integrationStage: "native-server-start" }));
  const portProbe = net.createServer();
  await new Promise((resolve, reject) => {
    portProbe.once("error", reject);
    portProbe.listen(0, "127.0.0.1", resolve);
  });
  const serverPort = portProbe.address().port;
  await new Promise((resolve, reject) => portProbe.close(error => error ? reject(error) : resolve()));
  const serverOutput = [];
  const serverService = new HttpRunnerServerService({
    runtimeManager,
    command: "server",
    args: ["start", "--port", String(serverPort)],
    healthUrl: `http://localhost:${serverPort}/ping`,
    shutdownTimeoutMs: 5000,
    onOutput: event => { serverOutput.push(event); },
  });
  try {
    const serverStarted = await serverService.start({ cwd: workspace });
    assert.equal(serverStarted.state, "running", "managed HttpRunner server must start as a child process");
    assert.ok(serverStarted.pid, "managed HttpRunner server must expose its process id");
    let serverReadiness = null;
    const readinessDeadline = Date.now() + 15000;
    while (Date.now() < readinessDeadline) {
      serverReadiness = await serverService.checkReadiness({ timeoutMs: 1000 });
      if (serverReadiness.ready) break;
      if (!serverService.getStatus().running) break;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    assert.equal(serverReadiness?.ready, true,
      "real HttpRunner server /ping health check must return success: " + JSON.stringify({ readiness: serverReadiness, status: serverService.getStatus(), output: serverOutput }));
    const pingResponse = await fetch(`http://localhost:${serverPort}/ping`);
    assert.equal(pingResponse.status, 200, "real HttpRunner server /ping must return HTTP 200");
    const pingBody = await pingResponse.json();
    assert.equal(pingBody.result, true, "real HttpRunner server /ping must return the upstream success envelope");
    const rootResponse = await fetch(`http://localhost:${serverPort}/`);
    assert.equal(rootResponse.status, 200, "real HttpRunner server / must return HTTP 200");
    const rootBody = await rootResponse.json();
    assert.equal(rootBody.result, true, "real HttpRunner server / must return the upstream success envelope");
    const serverStopped = await serverService.stop();
    assert.equal(serverStopped.state, "stopped", "managed HttpRunner server must stop cleanly");
    assert.equal(serverStopped.running, false, "managed HttpRunner server process must be reaped");
    assert.equal(serverService.getStatus().state, "stopped");
    const afterStop = await serverService.checkReadiness();
    assert.equal(afterStop.ready, false, "HttpRunner server readiness must fail after shutdown");
    // A stopped child process must also release its listening socket. Checking
    // the service state alone can miss an orphaned server process or listener.
    const releasedSocket = await new Promise(resolve => {
      const probe = net.createConnection({ host: "127.0.0.1", port: serverPort });
      probe.once("connect", () => {
        probe.destroy();
        resolve(false);
      });
      probe.once("error", error => resolve(error.code === "ECONNREFUSED"));
    });
    assert.equal(releasedSocket, true,
      "stopping HttpRunner server must release its TCP port: " + JSON.stringify(serverService.getStatus()));
    // The same managed service must be restartable after a confirmed shutdown.
    const restarted = await serverService.start({ cwd: workspace });
    assert.equal(restarted.state, "running", "managed HttpRunner server must restart after shutdown");
    let restartedReadiness = null;
    const restartDeadline = Date.now() + 15000;
    while (Date.now() < restartDeadline) {
      restartedReadiness = await serverService.checkReadiness({ timeoutMs: 1000 });
      if (restartedReadiness.ready) break;
      if (!serverService.getStatus().running) break;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    assert.equal(restartedReadiness?.ready, true,
      "restarted HttpRunner server must become healthy: " + JSON.stringify(restartedReadiness));
    const restartedStop = await serverService.stop();
    assert.equal(restartedStop.state, "stopped", "restarted HttpRunner server must stop cleanly");
  } finally {
    if (serverService.getStatus().state !== "stopped") await serverService.stop();
  }

  // A port collision must be surfaced as a failed real hrp server process.
  // Keep a fixture listener on the selected port so the test is deterministic,
  // then verify the managed service does not report a healthy/running process.
  console.log(JSON.stringify({ integrationStage: "native-server-port-conflict" }));
  const occupiedPortServer = net.createServer();
  await new Promise((resolve, reject) => {
    occupiedPortServer.once("error", reject);
    occupiedPortServer.listen(0, "127.0.0.1", resolve);
  });
  const occupiedPort = occupiedPortServer.address().port;
  const conflictOutput = [];
  const conflictingServerService = new HttpRunnerServerService({
    runtimeManager,
    command: "server",
    args: ["start", "--port", String(occupiedPort)],
    healthUrl: `http://localhost:${occupiedPort}/ping`,
    shutdownTimeoutMs: 5000,
    onOutput: event => { conflictOutput.push(event); },
  });
  try {
    const conflictStarted = await conflictingServerService.start({ cwd: workspace });
    assert.equal(conflictStarted.state, "running",
      "managed service should expose the spawned process before its bind failure is observed");
    const conflictDeadline = Date.now() + 15000;
    while (Date.now() < conflictDeadline) {
      const status = conflictingServerService.getStatus();
      if (status.state === "failed" && !status.running) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const conflictStatus = conflictingServerService.getStatus();
    assert.equal(conflictStatus.state, "failed",
      "HttpRunner server must fail when its TCP port is already occupied: " + JSON.stringify({ status: conflictStatus, output: conflictOutput }));
    assert.equal(conflictStatus.running, false,
      "failed HttpRunner server must not leave a managed child process running");
    assert.match(String(conflictStatus.error || ""), /HTTP server failed to start|listen|bind|address/i,
      "port collision must preserve the fatal server startup diagnostic: " + JSON.stringify(conflictStatus));
    assert.match(conflictOutput.map(event => event.text).join("\n"), /listen|bind|address|port/i,
      "port collision must provide a useful bind/listen diagnostic");
    const fixtureStillOwnsPort = await new Promise(resolve => {
      const probe = net.createConnection({ host: "127.0.0.1", port: occupiedPort });
      probe.once("connect", () => { probe.destroy(); resolve(true); });
      probe.once("error", () => resolve(false));
    });
    assert.equal(fixtureStillOwnsPort, true,
      "HttpRunner port-collision handling must not disrupt the existing listener");
  } finally {
    if (conflictingServerService.getStatus().running) await conflictingServerService.stop();
    await new Promise((resolve, reject) => occupiedPortServer.close(error => error ? reject(error) : resolve()));
  }

  // Boomer is part of the pinned HttpRunner CLI. Verify both its help surface
  // and a bounded two-user load against the local fixture server; this must not
  // contact an external service or require a locally installed hrp command.
  console.log(JSON.stringify({ integrationStage: "boomer-cli-smoke" }));
  let boomerHelpOutput = "";
  const boomerHelp = await engine.executeCommand("boom", ["--help"], {
    cwd: workspace, timeoutMs: 30000,
    onOutput: event => { boomerHelpOutput = (boomerHelpOutput + event.text).slice(-128 * 1024); },
  });
  assert.equal(boomerHelp.status, "succeeded", "hrp boom --help must succeed: " + boomerHelpOutput.slice(-8000));
  for (const marker of ["Run an HttpRunner API testcase with Boomer load generation", "--spawn-count", "--spawn-rate", "--auto-start", "--run-time"]) {
    assert.ok(boomerHelpOutput.includes(marker), "hrp boom help must include " + marker + ": " + boomerHelpOutput.slice(-8000));
  }
  const boomerCase = path.join(workspace, "boomer-smoke.yaml");
  await writeFile(boomerCase, `config:
  name: bounded Boomer smoke test
  base_url: ${baseUrl}
teststeps:
  - name: send a load request
    request:
      method: GET
      url: /boomer-smoke
    validate:
      - check: status_code
        assert: eq
        expect: 200
`, "utf8");
  let boomerOutput = "";
  const boomerResult = await engine.executeCommand("boom", [
    "boomer-smoke.yaml", "--auto-start", "--spawn-count", "2", "--spawn-rate", "2", "--run-time", "4",
  ], {
    cwd: workspace, timeoutMs: 30000,
    onOutput: event => { boomerOutput = (boomerOutput + event.text).slice(-256 * 1024); },
  });
  assert.equal(boomerResult.status, "succeeded", "bounded Boomer load test must complete: " + boomerOutput.slice(-12000));
  assert.equal(boomerResult.exitCode, 0, "bounded Boomer load test must return exit code 0: " + boomerOutput.slice(-12000));
  assert.ok(boomerRequests.length > 0, "Boomer must send at least one request to the local mock API");
  assert.ok(boomerOutput.includes("HTTPRUNNER_BOOMER_METRICS "), "Boomer must emit structured performance metrics");
  assert.ok(boomerOutput.includes('"final":true'), "Boomer must emit complete final-run metrics after shutdown");
  console.log(JSON.stringify({ integrationStage: "boomer-cli-smoke-passed", requests: boomerRequests.length }));

  // Exercise the same SIGTERM cancellation path used by the workbench Stop action.
  console.log(JSON.stringify({ integrationStage: "boomer-cancellation-smoke" }));
  const requestsBeforeCancellation = boomerRequests.length;
  const boomerCancelController = new AbortController();
  let boomerCancelTimer;
  let cancelledBoomerOutput = "";
  const boomerCancelStartedAt = Date.now();
  let cancelledBoomerResult;
  try {
    const cancelledBoomerPromise = engine.executeCommand("boom", [
      "boomer-smoke.yaml", "--auto-start", "--spawn-count", "2", "--spawn-rate", "2", "--run-time", "60",
    ], {
      cwd: workspace, timeoutMs: 30000, signal: boomerCancelController.signal,
      onOutput: event => { cancelledBoomerOutput = (cancelledBoomerOutput + event.text).slice(-256 * 1024); },
    });
    boomerCancelTimer = setTimeout(() => boomerCancelController.abort(), 1500);
    cancelledBoomerResult = await cancelledBoomerPromise;
  } finally {
    if (boomerCancelTimer) clearTimeout(boomerCancelTimer);
  }
  const boomerCancelElapsedMs = Date.now() - boomerCancelStartedAt;
  assert.equal(cancelledBoomerResult.status, "cancelled", "stopping Boomer must terminate the native CLI: " + cancelledBoomerOutput.slice(-12000));
  assert.ok(boomerCancelElapsedMs < 15000, "stopping Boomer must not wait for the configured 60-second duration");
  assert.ok(boomerRequests.length > requestsBeforeCancellation, "the cancellable Boomer run must reach the local mock API before stopping");
  assert.ok(cancelledBoomerOutput.includes('"final":true'), "cancelled Boomer runs must emit their final cumulative metrics: " + cancelledBoomerOutput.slice(-12000));
  const finalBoomerLine = cancelledBoomerOutput.split(/\r?\n/).filter(line => line.startsWith("HTTPRUNNER_BOOMER_METRICS ") && line.includes('"final":true')).at(-1);
  const finalBoomerMetrics = JSON.parse(finalBoomerLine.slice("HTTPRUNNER_BOOMER_METRICS ".length));
  assert.equal(finalBoomerMetrics.stats_total.total_content_length, undefined, "final metrics must not claim response bytes that HttpRunner did not measure");
  console.log(JSON.stringify({ integrationStage: "boomer-cancellation-smoke-passed", elapsedMs: boomerCancelElapsedMs, requests: boomerRequests.length - requestsBeforeCancellation }));

  // Mobile CLI help is device-independent. Exercise the real pinned CLI parser
  // and ensure these commands remain discoverable without attached hardware.
  console.log(JSON.stringify({ integrationStage: "mobile-cli-help" }));
  const mobileHelpCases = [
    { command: "adb", args: ["--help"], markers: ["simple utils for android device management", "devices", "install", "screencap"] },
    { command: "adb", args: ["devices", "--help"], markers: ["help for devices"] },
    { command: "adb", args: ["install", "--help"], markers: ["--downgrade", "--grant", "--replace", "--serial"] },
    { command: "adb", args: ["screencap", "--help"], markers: ["--serial"] },
    { command: "ios", args: ["--help"], markers: ["simple utils for ios device management", "apps", "devices", "install", "mount", "ps", "reboot", "tunnel", "uninstall", "xctest"] },
    { command: "ios", args: ["apps", "--help"], markers: ["--type", "--udid", "user", "system", "internal", "all"] },
    { command: "ios", args: ["devices", "--help"], markers: ["help for devices"] },
    { command: "ios", args: ["install", "--help"], markers: ["PACKAGE", "--udid"] },
    { command: "ios", args: ["mount", "--help"], markers: ["--dir", "--list", "--reset", "--udid"] },
    { command: "ios", args: ["ps", "--help"], markers: ["--all", "--udid"] },
    { command: "ios", args: ["reboot", "--help"], markers: ["--udid"] },
    { command: "ios", args: ["tunnel", "--help"], markers: ["help for tunnel"] },
    { command: "ios", args: ["uninstall", "--help"], markers: ["--bundleId", "--udid", "PACKAGE"] },
    { command: "ios", args: ["xctest", "--help"], markers: ["--bundleID", "--testRunnerBundleID", "--udid", "--xctestConfig"] },
  ];
  for (const testCase of mobileHelpCases) {
    let output = "";
    const result = await engine.executeCommand(testCase.command, testCase.args, {
      cwd: workspace, timeoutMs: 30000,
      onOutput: event => { output = (output + event.text).slice(-128 * 1024); },
    });
    assert.equal(result.status, "succeeded",
      `hrp ${testCase.command} ${testCase.args.join(" ")} must succeed without a connected device; output: ${output.slice(-8000)}`);
    for (const marker of testCase.markers) {
      assert.ok(output.includes(marker),
        `hrp ${testCase.command} ${testCase.args.join(" ")} help must include ${marker}; output: ${output.slice(-8000)}`);
    }
  }
  console.log(JSON.stringify({ integrationStage: "mobile-cli-help-passed", cases: mobileHelpCases.length }));

  // Exercise the pinned upstream MCP server over its real stdio transport.
  // Listing tools is hardware-independent; no device action is invoked here.
  console.log(JSON.stringify({ integrationStage: "native-mcp-start" }));
  const mcpService = new HttpRunnerMcpService({ runtimeManager, autoRestart: false });
  try {
    const mcpStatus = await mcpService.start();
    assert.equal(mcpStatus.state, "ready", "real HttpRunner MCP server must complete initialize");
    assert.equal(mcpStatus.serverInfo.name, "uixt", "real MCP server identity must be preserved");
    assert.ok(mcpStatus.tools.length > 0, "real MCP server must publish its UIXT tools");
    assert.ok(mcpStatus.tools.some(tool => tool.name === "tap_xy"), "real MCP tool inventory must include tap_xy");
    assert.ok(mcpStatus.tools.every(tool => tool.inputSchema && typeof tool.inputSchema === "object"),
      "every discovered real MCP tool must expose a JSON input schema");
    // list_available_devices is hardware-independent: it exercises a real
    // tools/call round trip without selecting or manipulating a physical device.
    const deviceInventory = await mcpService.callTool("list_available_devices", {});
    assert.ok(deviceInventory && Array.isArray(deviceInventory.content),
      "real UIXT list_available_devices call must return an MCP content array");
    assert.notEqual(deviceInventory.isError, true,
      "real UIXT list_available_devices call must complete without an MCP tool error");
    const inventoryText = deviceInventory.content.find(item => item && item.type === "text")?.text;
    assert.ok(inventoryText, "real UIXT device discovery must return a text result");
    const inventoryResult = JSON.parse(inventoryText);
    assert.equal(inventoryResult.action, "list_available_devices");
    assert.equal(inventoryResult.success, true);
    assert.ok(typeof inventoryResult.message === "string" && inventoryResult.message.startsWith("Found ") && inventoryResult.message.includes(" available devices"));
    assert.ok(Number.isInteger(inventoryResult.totalCount) && inventoryResult.totalCount >= 0,
      "real UIXT device discovery must return a non-negative device count");
    const stopped = await mcpService.stop();
    assert.equal(stopped.state, "stopped", "managed MCP shutdown must reap the real upstream process");
    assert.equal(stopped.running, false);
  } finally {
    if (mcpService.getStatus().state !== "stopped") await mcpService.stop();
  }

  console.log(JSON.stringify({
    status: "passed",
    runtimeVersion: runtime.version,
    sourceCommit: runtime.sourceCommit,
    checks: [
      "signed manifest verification and managed runtime installation",
      "real hrp -v health check",
      "real hrp boom help and bounded two-user load test against local mock API",
      "real upstream root, convert and run CLI help/command-surface smoke checks",
      "real hrp run with JSON testcase variable injection",
      "real hrp run with YAML testcase variable injection",
      "real YAML-to-pytest conversion and hrp pytest execution with JUnit success assertions",
      "real HTTP/2 TLS/ALPN request with protocol, method, query, header and JSON-body assertions",
      "real hrp report HTML generation from an execution summary and rejection of empty result folders",
      "real hrp server occupied-port failure, non-zero exit, diagnostics and child-process cleanup",
      "Keploy native HTTP recording conversion and real HttpRunner execution with noise and transport-header filtering",
      "real two-step extraction and URL variable reuse against local HTTP server",
      "real HTTP 404 response validation without treating it as an engine crash",
      "real POST request serialization with query, custom header, cookie, JSON content type and exact JSON body",
      "real bearer and basic Authorization header transmission with variable interpolation",
      "real application/x-www-form-urlencoded submission with variable interpolation",
      "real multipart/form-data file upload with exact filename and file content",
      "real file-download response filename, content length, SHA-256 header and exact payload validation",
      "real response-header extraction and cross-step response-cookie persistence",
      "real native parameterization Cartesian product and sequential iteration limit",
      "real unique global mode with all parameter strategies overridden to random preserves the configured iteration limit",
      "parameter-over-config and step-over-parameter variable precedence",
      "real project-root .env loading and .env-over-environs-over-config variable precedence",
      "real custom Python function plugin evaluation using a dependency installed only in the isolated project environment",
      "real setup_hooks and teardown_hooks execution with observable ordering",
      "failed real hrp run still cleans temporary overlay",
      "real workflow extraction reads hrp_summary.json",
      "login token is injected into the next YAML testcase",
      "workflow temporary overlays are cleaned",
      "workflow overlays are cleaned after real process cancellation",
      "workflow overlays are cleaned after real process timeout",
      "source testcase files remain unchanged",
      "real --mcp-config stdio subprocess initialize handshake and testcase execution",
      "real --enable-auto-popup-handler CLI override of testcase auto_popup_handler: false",
      "real upstream UIXT MCP initialize and tools/list over stdio",
      "real upstream UIXT list_available_devices tools/call round trip without physical device dependency",
      "managed shutdown of the real upstream MCP process",
    ],
  }, null, 2));
} finally {
  for (const fixture of [http2Fixture, websocketFixture]) {
    if (fixture?.child && fixture.child.exitCode === null && fixture.child.signalCode === null) {
      fixture.child.kill();
      await new Promise(resolve => {
        if (fixture.child.exitCode !== null || fixture.child.signalCode !== null) resolve();
        else fixture.child.once("exit", resolve);
      });
    }
  }
  // HttpRunner's HTTP client may leave keep-alive sockets open after the final
  // assertion. Stop accepting requests, force-close remaining connections, and
  // wait for the fixture server to finish before removing its workspace.
  const proxyClosed = new Promise(resolve => proxyServer.close(resolve));
  proxyServer.closeAllConnections?.();
  await proxyClosed;
  const serverClosed = new Promise(resolve => server.close(resolve));
  server.closeAllConnections?.();
  await serverClosed;
  // Windows can briefly retain handles to pytest cache/bytecode files after the CLI exits.
  // Use Node's bounded recursive-removal retries instead of turning successful
  // integration checks into a spurious EBUSY cleanup failure.
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
}