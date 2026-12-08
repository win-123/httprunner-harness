import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile, access } from "node:fs/promises";
import { Readable } from "node:stream";
import { HttpRunnerRuntimeManager } from "../../packages/httprunner-runtime/src/index.mjs";
import { HttpRunnerEngineService } from "../../packages/engine-service/src/index.mjs";
import { createWorkflowTestcaseOverlay } from "../../apps/workbench/src/workflow-testcase-overlay.mjs";

const binaryPath = process.env.HTTPRUNNER_HRP_BINARY;
const version = process.env.HTTPRUNNER_RUNTIME_VERSION;
const sourceCommit = process.env.HTTPRUNNER_SOURCE_COMMIT || "47996ed22fb19dd911e382002cceb898a2897f06";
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
    "darwin-x64": {
      url: "https://runtime-test.invalid/hrp",
      sha256: crypto.createHash("sha256").update(binary).digest("hex"),
      size: binary.length,
      fileName: "hrp",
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

const workspace = await mkdtemp(path.join(os.tmpdir(), "httprunner-harness-e2e-"));
const appDataDir = path.join(workspace, "app-data");
const server = http.createServer((req, res) => {
  const body = JSON.stringify({ token: req.headers["x-workflow-token"] || null });
  res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const address = server.address();
const baseUrl = `http://127.0.0.1:${address.port}`;
const runtimeManager = new HttpRunnerRuntimeManager({
  appDataDir,
  manifestUrl: "https://runtime-test.invalid/manifest",
  publicKeyPem,
  fetchImpl,
  spawnImpl: spawn,
  // CI executes the native Linux test binary while selecting a supported manifest slot.
  platform: "darwin",
  arch: "x64",
});
const engine = new HttpRunnerEngineService({ runtimeManager, defaultTimeoutMs: 120000 });

async function executeOverlay(testcasePath, variables, expectedSuccess) {
  const original = await readFile(testcasePath, "utf8");
  const overlay = await createWorkflowTestcaseOverlay({ testcasePath, workspaceRoot: workspace, variables });
  assert.ok(overlay, "workflow variables must produce an overlay");
  try {
    const result = await engine.executeCommand("run", [overlay.relative, "--log-json"], { cwd: workspace, timeoutMs: 120000 });
    assert.equal(result.status === "succeeded", expectedSuccess, `Unexpected HttpRunner result for ${path.basename(testcasePath)}: ${result.status} (exit ${result.exitCode})`);
  } finally {
    await overlay.cleanup();
  }
  assert.equal(await readFile(testcasePath, "utf8"), original, "the source testcase must remain unchanged");
  await assert.rejects(access(overlay.absolutePath), { code: "ENOENT" }, "the temporary overlay must be removed");
}

try {
  const runtime = await runtimeManager.initialize();
  assert.equal(runtime.version, version);
  assert.equal(runtimeManager.getSnapshot().phase, "ready");
  const jsonPath = path.join(workspace, "injection.json");
  const yamlPath = path.join(workspace, "injection.yaml");
  const failurePath = path.join(workspace, "failure.yaml");
  const jsonTestcase = {
    config: { name: "real HttpRunner JSON variable injection", base_url: baseUrl, variables: { workflow_token: "original-json" } },
    teststeps: [{
      name: "assert injected request header",
      request: { method: "GET", url: "/echo", headers: { "X-Workflow-Token": "$workflow_token" } },
      validate: [
        { check: "status_code", assert: "equals", expect: 200 },
        { check: "body.token", assert: "equals", expect: "injected-json" },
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
  await writeFile(failurePath, yaml("intentionally-wrong-value"));

  await executeOverlay(jsonPath, { workflow_token: "injected-json" }, true);
  await executeOverlay(yamlPath, { workflow_token: "injected-yaml" }, true);
  await executeOverlay(failurePath, { workflow_token: "injected-yaml" }, false);

  console.log(JSON.stringify({
    status: "passed",
    runtimeVersion: runtime.version,
    sourceCommit: runtime.sourceCommit,
    checks: [
      "signed manifest verification and managed runtime installation",
      "real hrp -v health check",
      "real hrp run with JSON testcase variable injection",
      "real hrp run with YAML testcase variable injection",
      "failed real hrp run still cleans temporary overlay",
      "source testcase files remain unchanged",
    ],
  }, null, 2));
} finally {
  await new Promise(resolve => server.close(resolve));
  await rm(workspace, { recursive: true, force: true });
}
