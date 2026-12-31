import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";

async function reservePort() {
  return await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const selected = probe.address().port;
      probe.close(error => error ? reject(error) : resolve(selected));
    });
  });
}

async function runCase(baseURL, testcase) {
  const started = await fetch(`${baseURL}/api/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ testcase, genHtmlReport: false, saveTests: false, continueOnFailure: false, httpStat: false })
  });
  const payload = await started.json();
  assert.equal(started.status, 202, `Workbench rejected ${testcase}: ${payload.error || started.status}`);
  const stream = await fetch(`${baseURL}/api/runs/${payload.id}/events`);
  assert.ok(stream.ok && stream.body, `Cannot subscribe to ${testcase} run events`);
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let complete;
  const runEvents = [];
  const timeout = setTimeout(() => reader.cancel("desktop smoke timeout").catch(() => {}), 60000);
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
        runEvents.push(event);
        if (event.type === "complete") {
          complete = event;
          await reader.cancel();
          break;
        }
      }
      if (complete) break;
    }
  } finally {
    clearTimeout(timeout);
    await reader.cancel().catch(() => {});
  }
  assert.ok(complete, `No completion event for ${testcase}`);
  assert.equal(complete.status, "succeeded", `${testcase} status: ${complete.status}; exit=${complete.exitCode}; events=${JSON.stringify(runEvents).slice(-12000)}`);
  assert.equal(complete.exitCode, 0, `${testcase} exit code: ${complete.exitCode}; events=${JSON.stringify(runEvents).slice(-12000)}`);
  process.stdout.write(`PASS packaged desktop executed ${testcase}\n`);
}

const root = path.resolve("release");
const appBinary = process.platform === "win32"
  ? path.join(root, "win-unpacked", "httprunner-harness.exe")
  : path.join(root, process.arch === "arm64" ? "mac-arm64" : "mac", "httprunner-harness.app", "Contents", "MacOS", "httprunner-harness");
const workspace = await mkdtemp(path.join(os.tmpdir(), "httprunner-harness-desktop-smoke-"));
const port = await reservePort();
const fixturePaths = [];
const fixture = http.createServer((req, res) => {
  if (!["/health-yaml", "/health-yaml/", "/health-json", "/health-json/"].includes(req.url)) {
    res.writeHead(404, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: "not found" }));
  }
  fixturePaths.push(req.url);
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ status: "ok" }));
});
let child;
let exited = false;
let exitCode = null;
let exitSignal = null;
const output = [];

try {
  await new Promise((resolve, reject) => {
    fixture.once("error", reject);
    fixture.listen(0, "127.0.0.1", resolve);
  });
  const fixtureURL = `http://127.0.0.1:${fixture.address().port}`;
  const yaml = `config:
  name: packaged desktop YAML smoke
  base_url: ${fixtureURL}
teststeps:
  - name: health endpoint
    request:
      method: GET
      url: /health-yaml
    validate:
      - check: status_code
        assert: equals
        expect: 200
      - check: body.status
        assert: equals
        expect: ok
`;
  const json = {
    config: { name: "packaged desktop JSON smoke", base_url: fixtureURL },
    teststeps: [{
      name: "health endpoint",
      request: { method: "GET", url: "/health-json" },
      validate: [
        { check: "status_code", assert: "equals", expect: 200 },
        { check: "body.status", assert: "equals", expect: "ok" }
      ]
    }]
  };
  await writeFile(path.join(workspace, "smoke.yaml"), yaml);
  await writeFile(path.join(workspace, "smoke.json"), JSON.stringify(json, null, 2));

  child = spawn(appBinary, [], {
    env: {
      ...process.env,
      HTTPRUNNER_HARNESS_PORT: String(port),
      HTTPRUNNER_HARNESS_WORKSPACE: workspace,
      ELECTRON_DISABLE_GPU: "1"
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32"
  });
  child.stdout.on("data", chunk => output.push(chunk.toString("utf8")));
  child.stderr.on("data", chunk => output.push(chunk.toString("utf8")));
  child.once("error", error => { exited = true; output.push(error.stack || error.message); });
  child.once("exit", (code, signal) => { exited = true; exitCode = code; exitSignal = signal; });

  const baseURL = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30000;
  let status;
  while (Date.now() < deadline && !exited) {
    try {
      const response = await fetch(`${baseURL}/api/status`);
      if (response.ok) {
        status = await response.json();
        break;
      }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.ok(status, `packaged desktop app did not start its local Workbench API; exit=${exitCode}/${exitSignal}; output=${output.join("").slice(-5000)}`);
  assert.equal(status.hrp.available, true, status.hrp.message || "bundled hrp is unavailable");
  assert.equal(status.hrp.bundled, true);
  assert.equal(path.resolve(status.workspace), path.resolve(workspace));
  assert.ok(status.files.includes("smoke.yaml") && status.files.includes("smoke.json"), "Workbench did not discover both testcase formats");
  const page = await fetch(`${baseURL}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /选择 YAML \/ JSON 用例/);

  await runCase(baseURL, "smoke.yaml");
  await runCase(baseURL, "smoke.json");
  const normalizedFixturePaths = fixturePaths.map(value => value.replace(/\/$/, ""));
  assert.ok(normalizedFixturePaths.includes("/health-yaml") && normalizedFixturePaths.includes("/health-json"),
    `both packaged testcases must call their dedicated API endpoints; received: ${fixturePaths.join(", ")}`);
  process.stdout.write(`PASS packaged ${process.platform}-${process.arch} desktop startup and bundled hrp ${status.hrp.version}\n`);
} finally {
  if (child && !exited) {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    } else {
      try { process.kill(-child.pid, "SIGTERM"); } catch {}
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
    if (!exited) {
      if (process.platform === "win32") child.kill();
      else { try { process.kill(-child.pid, "SIGKILL"); } catch {} }
    }
  }
  await new Promise(resolve => fixture.close(resolve));
  await rm(workspace, { recursive: true, force: true });
}
