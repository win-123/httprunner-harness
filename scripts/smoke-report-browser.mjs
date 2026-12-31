import http from "node:http";
import { spawn } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const executable = process.argv[2];
if (!executable) throw new Error("Usage: node scripts/smoke-report-browser.mjs <hrp-binary>");
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workspace = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-smoke-"));
const appResources = path.join(workspace, "app-resources");
const runtimeDir = path.join(appResources, "runtime", `${process.platform}-${process.arch}`);
const api = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ status: "ok" }));
});
let app;
let appOutput = "";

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
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return response.json();
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error("Workbench did not become ready.\n" + appOutput);
}

async function readRunEvents(baseURL, runId) {
  const response = await fetch(`${baseURL}/api/runs/${runId}/events`);
  if (!response.ok || !response.body) throw new Error("Cannot subscribe to run events.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + 60000;
  try {
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const line = frame.split("\n").find(item => item.startsWith("data: "));
        if (!line) continue;
        const event = JSON.parse(line.slice(6));
        if (event.type === "complete") {
          if (event.status !== "succeeded" || event.exitCode !== 0) {
            throw new Error(`HttpRunner run failed: ${event.status}/${event.exitCode}\n${appOutput}`);
          }
          return;
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  throw new Error("HttpRunner run did not complete before timeout.\n" + appOutput);
}

try {
  await mkdir(runtimeDir, { recursive: true });
  const sourceRuntimeDir = path.dirname(executable);
  const runtimeFiles = await readdir(sourceRuntimeDir);
  await Promise.all(runtimeFiles.map(name => copyFile(path.join(sourceRuntimeDir, name), path.join(runtimeDir, name))));
  const runtimeBinary = path.join(runtimeDir, process.platform === "win32" ? "hrp.exe" : "hrp");
  await chmod(runtimeBinary, 0o755);

  await new Promise((resolve, reject) => {
    api.once("error", reject);
    api.listen(0, "127.0.0.1", resolve);
  });
  const apiURL = `http://127.0.0.1:${api.address().port}`;
  const testcase = `config:
  name: report browser real runtime smoke
  base_url: ${apiURL}
teststeps:
  - name: successful API request
    request:
      method: GET
      url: /
    validate:
      - check: status_code
        assert: equals
        expect: 200
      - check: body.status
        assert: equals
        expect: ok
`;
  await writeFile(path.join(workspace, "report-smoke.yaml"), testcase);

  const port = await reservePort();
  const baseURL = `http://127.0.0.1:${port}`;
  app = spawn(process.execPath, [path.join(repoRoot, "apps/workbench/src/server.mjs")], {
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

  const status = await waitForWorkbench(`${baseURL}/api/status`);
  if (!status.hrp?.available) throw new Error("Bundled hrp runtime unavailable: " + JSON.stringify(status.hrp));

  const started = await fetch(`${baseURL}/api/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ testcase: "report-smoke.yaml", genHtmlReport: true, saveTests: true })
  });
  const run = await started.json();
  if (!started.ok || !run.id) throw new Error("Workbench rejected report smoke run: " + JSON.stringify(run));
  await readRunEvents(baseURL, run.id);

  let discovered = null;
  let reportsPayload = null;
  const reportDeadline = Date.now() + 15000;
  while (Date.now() < reportDeadline) {
    const reportsResponse = await fetch(`${baseURL}/api/reports`);
    reportsPayload = await reportsResponse.json();
    if (!reportsResponse.ok) throw new Error("Report discovery API failed: " + JSON.stringify(reportsPayload));
    discovered = (reportsPayload.runs || []).find(item => item.success === true);
    if (discovered) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  if (!discovered) throw new Error(`Completed HttpRunner run ${run.id} was not discovered in results/. Latest report list: ${JSON.stringify(reportsPayload)}`);
  if (discovered.success !== true) throw new Error("Report summary did not mark the successful testcase as passed: " + JSON.stringify(discovered));
  const artifactPaths = new Set((discovered.artifacts || []).map(item => item.path));
  for (const required of ["hrp_summary.json", "report.html", "hrp.log"]) {
    if (!artifactPaths.has(required)) throw new Error(`Expected report artifact ${required}; discovered: ${[...artifactPaths].join(", ")}`);
  }

  const summaryResponse = await fetch(`${baseURL}/api/reports/${discovered.id}/artifacts/hrp_summary.json`);
  if (!summaryResponse.ok) throw new Error("Summary artifact endpoint returned HTTP " + summaryResponse.status);
  const summary = await summaryResponse.json();
  if (summary.success !== true) throw new Error("Fetched summary does not report success: " + JSON.stringify(summary));

  const htmlResponse = await fetch(`${baseURL}/api/reports/${discovered.id}/artifacts/report.html`);
  const html = await htmlResponse.text();
  if (!htmlResponse.ok || !html.toLowerCase().includes("<html")) throw new Error("HTML report could not be fetched from Workbench.");
  if (!htmlResponse.headers.get("content-security-policy")?.includes("sandbox")) throw new Error("HTML report response is missing sandbox CSP.");

  const logResponse = await fetch(`${baseURL}/api/reports/${discovered.id}/artifacts/hrp.log`);
  if (!logResponse.ok) throw new Error("HttpRunner log artifact could not be fetched.");

  const traversalResponse = await fetch(`${baseURL}/api/reports/${discovered.id}/artifacts/%2e%2e%2f%2e%2e%2foutside.txt`);
  if (traversalResponse.ok) {
    throw new Error("Report artifact endpoint did not reject a traversal path: HTTP " + traversalResponse.status);
  }
  console.log(`PASS real bundled hrp run ${run.id} (report ${discovered.id}): report discovery, summary parsing, HTML report with sandbox CSP, log retrieval, and traversal rejection.`);
} finally {
  if (app && app.exitCode === null) {
    app.kill("SIGTERM");
    await new Promise(resolve => {
      const timer = setTimeout(() => { app.kill("SIGKILL"); resolve(); }, 3000);
      app.once("exit", () => { clearTimeout(timer); resolve(); });
    });
  }
  if (api.listening) await new Promise(resolve => api.close(resolve));
  await rm(workspace, { recursive: true, force: true });
}
