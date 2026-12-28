import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { HttpRunnerEngineService } from "../../../packages/engine-service/src/index.mjs";
import { createHttpRunnerRuntimeManager, PythonRuntimeManager } from "../../../packages/httprunner-runtime/src/index.mjs";

const runtimeManifestUrl = process.env.HTTPRUNNER_RUNTIME_MANIFEST_URL;
const runtimePublicKey = process.env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY;
const supportedHost = ["darwin", "win32"].includes(process.platform) && ["x64", "arm64"].includes(process.arch);
const runtimeConfigured = Boolean(runtimeManifestUrl && runtimePublicKey);

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve(server.address());
    });
  });
}
function close(server) {
  return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
async function writeCase(directory, name, testcase) {
  const filename = name + ".json";
  await writeFile(path.join(directory, filename), JSON.stringify(testcase, null, 2) + "\n", "utf8");
  return filename;
}
async function writeYamlCase(directory, name, yaml) {
  const filename = name + ".yaml";
  await writeFile(path.join(directory, filename), yaml.trimStart() + "\n", "utf8");
  return filename;
}
async function runCase(engine, cwd, filename) {
  let stdout = "", stderr = "";
  const result = await engine.executeCommand("run", [filename], {
    cwd, timeoutMs: 60_000,
    onOutput: event => { if (event.stream === "stdout") stdout += event.text; else stderr += event.text; },
  });
  return { ...result, stdout, stderr };
}

test("real HttpRunner executes mock API assertions, extracts a token into the next request, and fails a negative assertion", {
  skip: !supportedHost ? "The managed runtime currently publishes Windows and macOS targets only." : !runtimeConfigured ? "Set HTTPRUNNER_RUNTIME_MANIFEST_URL and HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY to enable managed-runtime acceptance." : false,
}, async () => {
  const seen = { login: 0, profileAuthorization: null, profileEnvironment: null, profileConfigVariable: null, profileCustomFunction: null, reject: 0 };
  const mock = createServer((request, response) => {
    if (request.url === "/login" && request.method === "POST") {
      seen.login += 1; request.resume();
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ token: "mock-token-359" })); return;
    }
    if (request.url === "/profile" && request.method === "GET") {
      seen.profileAuthorization = request.headers.authorization ?? null;
      seen.profileEnvironment = request.headers["x-environment"] ?? null;
      seen.profileConfigVariable = request.headers["x-config-variable"] ?? null;
      seen.profileCustomFunction = request.headers["x-custom-function"] ?? null;
      const authenticated = seen.profileAuthorization === "Bearer mock-token-359";
      response.writeHead(authenticated ? 200 : 401, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: 359, authenticated })); return;
    }
    if (request.url === "/reject") {
      seen.reject += 1; response.writeHead(503, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "expected test failure" })); return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "not found" }));
  });
  const address = await listen(mock);
  const workspace = await mkdtemp(path.join(os.tmpdir(), "httprunner-api-acceptance-"));
  const appDataDir = path.join(workspace, "managed-runtime");
  const runtimeManager = createHttpRunnerRuntimeManager({
    appDataDir,
    manifestUrl: runtimeManifestUrl,
    publicKeyPem: runtimePublicKey,
  });
  const pythonRuntimeManager = new PythonRuntimeManager({ appDataDir: path.join(workspace, "managed-python") });
  const baseUrl = "http://127.0.0.1:" + address.port;
  try {
    const installedRuntime = await runtimeManager.initialize();
    assert.ok(installedRuntime.executable, "managed runtime must return the installed hrp executable");
    const engine = new HttpRunnerEngineService({ runtimeManager, pythonRuntimeManager });
    const boomCase = await writeCase(workspace, "api-boom-smoke", {
      config: { name: "Boomer local load smoke", base_url: baseUrl },
      teststeps: [{
        name: "load smoke request",
        request: { method: "POST", url: "/login", json: {} },
        validate: [{ check: "status_code", assert: "eq", expect: 200 }],
      }],
    });
    const loginCountBeforeBoom = seen.login;
    let boomOutput = "", boomError = "";
    const boom = await engine.executeCommand("boom", [
      boomCase, "--auto-start", "--spawn-count", "2", "--spawn-rate", "2", "--run-time", "2",
    ], {
      cwd: workspace,
      timeoutMs: 30_000,
      onOutput: event => { if (event.stream === "stdout") boomOutput += event.text; else boomError += event.text; },
    });
    assert.equal(boom.status, "succeeded", "Boomer local load smoke failed:\\n" + boomOutput + "\\n" + boomError);
    assert.equal(boom.exitCode, 0, "Boomer local load smoke returned a nonzero exit code");
    assert.ok(seen.login > loginCountBeforeBoom, "Boomer did not send any requests to the local mock API");

    const positiveCase = await writeCase(workspace, "api-positive", {
      config: { name: "API positive assertion and extraction", base_url: baseUrl },
      teststeps: [
        {
          name: "login and extract token",
          request: { method: "POST", url: "/login", json: {} },
          extract: { token: "body.token" },
          validate: [
            { check: "status_code", assert: "eq", expect: 200 },
            { check: "body.token", assert: "eq", expect: "mock-token-359" },
          ],
        },
        {
          name: "reuse extracted token",
          request: { method: "GET", url: "/profile", headers: { Authorization: "Bearer $token" } },
          validate: [
            { check: "status_code", assert: "eq", expect: 200 },
            { check: "body.authenticated", assert: "eq", expect: true },
            { check: "body.id", assert: "eq", expect: 359 },
          ],
        },
      ],
    });
    const positive = await runCase(engine, workspace, positiveCase);
    assert.equal(positive.status, "succeeded", "positive case failed:\n" + positive.stdout + "\n" + positive.stderr);
    assert.equal(positive.exitCode, 0);
    assert.equal(seen.login, 1);
    assert.equal(seen.profileAuthorization, "Bearer mock-token-359", "extract variable was not interpolated into the next request");

    // HttpRunner v5 loads Python plugin functions from project-root debugtalk.py.
    await writeFile(path.join(workspace, "debugtalk.py"), [
      "import funppy",
      "",
      "def sum_two(a, b):",
      "    return a + b",
      "",
      "if __name__ == '__main__':",
      "    funppy.register('sum_two', sum_two)",
      "    funppy.serve()",
      "",
    ].join("\n"), "utf8");
    // HttpRunner resolves project .env values and config.variables while loading YAML.
    await writeFile(path.join(workspace, ".env"), "HTTPRUNNER_TEST_ENV=env-value-361\n", "utf8");
    const yamlCase = await writeYamlCase(workspace, "api-yaml", `
config:
  name: YAML API assertions and extraction
  base_url: ${baseUrl}
  variables:
    api_label: config-value-361
teststeps:
  - name: login and extract token from YAML
    request:
      method: POST
      url: /login
      json: {}
    extract:
      token: body.token
    validate:
      - check: status_code
        assert: eq
        expect: 200
      - check: body.token
        assert: eq
        expect: mock-token-359
  - name: reuse YAML extracted token
    request:
      method: GET
      url: /profile
      headers:
        Authorization: "Bearer $token"
        X-Environment: "\${ENV(HTTPRUNNER_TEST_ENV)}"
        X-Config-Variable: "$api_label"
        X-Custom-Function: "\${sum_two(20, 22)}"
    validate:
      - check: status_code
        assert: eq
        expect: 200
      - check: body.authenticated
        assert: eq
        expect: true
`);
    const yamlResult = await runCase(engine, workspace, yamlCase);
    assert.equal(yamlResult.status, "succeeded", "YAML testcase failed:\\n" + yamlResult.stdout + "\\n" + yamlResult.stderr);
    assert.equal(yamlResult.exitCode, 0);
    assert.equal(seen.login, 2, "YAML testcase did not issue its login request");
    assert.equal(seen.profileAuthorization, "Bearer mock-token-359", "YAML extraction was not interpolated into the next request");
    assert.equal(seen.profileEnvironment, "env-value-361", ".env value was not resolved by HttpRunner ENV()");
    assert.equal(seen.profileConfigVariable, "config-value-361", "config.variables value was not interpolated into the request");
    assert.equal(seen.profileCustomFunction, "42", "debugtalk.py custom function was not registered and evaluated");

    const negativeCase = await writeCase(workspace, "api-negative", {
      config: { name: "API negative assertion", base_url: baseUrl },
      teststeps: [{
        name: "assert deliberately wrong status",
        request: { method: "GET", url: "/reject" },
        validate: [{ check: "status_code", assert: "eq", expect: 200 }],
      }],
    });
    const negative = await runCase(engine, workspace, negativeCase);
    assert.equal(negative.status, "failed", "negative assertion unexpectedly succeeded");
    assert.notEqual(negative.exitCode, 0);
    assert.equal(seen.reject, 1);
  } finally {
    await close(mock);
    await rm(workspace, { recursive: true, force: true });
  }
});
