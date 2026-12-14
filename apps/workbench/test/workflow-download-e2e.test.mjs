import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createWorkflow, createWorkflowNode } from "../../../packages/workflow-model/src/index.mjs";

async function reservePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}
async function startWorkbench(port, workspace, dataRoot, t) {
  const child = spawn(process.execPath, ["apps/workbench/src/server.mjs"], {
    cwd: process.cwd(),
    env: { ...process.env, HTTPRUNNER_HARNESS_PORT: String(port), HTTPRUNNER_HARNESS_WORKSPACE: workspace,
      HTTPRUNNER_HARNESS_DATA_DIR: dataRoot, HTTPRUNNER_RUNTIME_MANIFEST_URL: "" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr += chunk; });
  const origin = "http://127.0.0.1:" + port;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error("Workbench exited during startup: " + stderr);
    try { const response = await fetch(origin + "/api/health"); if (response.ok) return { child, origin }; } catch {}
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  child.kill("SIGTERM");
  throw new Error("Workbench did not become ready: " + stderr);
}
async function stopWorkbench(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Workbench did not stop cleanly.")), 5000);
    child.once("exit", () => { clearTimeout(timer); resolve(); });
  });
}
function downloadWorkflow(id, name, url, outputPath, expectedSha256) {
  const workflow = createWorkflow({ id, name });
  workflow.nodes.push(createWorkflowNode({ id: "download-1", type: "download", title: "下载验收文件",
    config: { url, outputPath, expectedSha256, maxBytes: 4096, timeoutMs: 5000 } }));
  return workflow;
}
async function waitForRun(origin, id) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const response = await fetch(origin + "/api/runs");
    assert.equal(response.status, 200);
    const body = await response.json();
    const run = body.runs.find(item => item.id === id);
    if (run?.finishedAt) return run;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("Workflow run did not finish before timeout.");
}

test("download workflow survives workbench restart, executes through HTTP, and exposes durable artifact metadata", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-download-e2e-"));
  const workspace = path.join(root, "workspace");
  const dataRoot = path.join(root, "user-data");
  const payload = Buffer.from("httprunner-harness-download-e2e\n");
  const { createHash } = await import("node:crypto");
  const digest = createHash("sha256").update(payload).digest("hex");
  const assetServer = createServer((req, res) => { res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(payload.length) }); res.end(payload); });
  await new Promise((resolve, reject) => assetServer.listen(0, "127.0.0.1", resolve).once("error", reject));
  const assetUrl = "http://127.0.0.1:" + assetServer.address().port + "/fixture.bin";
  await mkdir(workspace, { recursive: true });
  const port = await reservePort();
  let processHandle;
  t.after(async () => {
    await stopWorkbench(processHandle);
    await new Promise(resolve => assetServer.close(resolve));
    await rm(root, { recursive: true, force: true });
  });

  processHandle = (await startWorkbench(port, workspace, dataRoot, t)).child;
  let origin = "http://127.0.0.1:" + port;
  const workflow = downloadWorkflow("download-e2e", "Download E2E", assetUrl, "artifacts/fixture.bin", digest);
  const saveResponse = await fetch(origin + "/api/workflows", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workflow }) });
  assert.equal(saveResponse.status, 201);
  assert.equal((await saveResponse.json()).workflow.nodes[0].config.expectedSha256, digest);

  await stopWorkbench(processHandle);
  processHandle = null;
  processHandle = (await startWorkbench(port, workspace, dataRoot, t)).child;
  origin = "http://127.0.0.1:" + port;

  const listResponse = await fetch(origin + "/api/workflows");
  assert.equal(listResponse.status, 200);
  assert.ok((await listResponse.json()).workflows.some(item => item.id === "download-e2e"));
  const loadResponse = await fetch(origin + "/api/workflows/download-e2e");
  assert.equal(loadResponse.status, 200);
  const loaded = (await loadResponse.json()).workflow;
  assert.equal(loaded.nodes[0].type, "download");
  assert.deepEqual(loaded.nodes[0].config, workflow.nodes[0].config);

  const preflightResponse = await fetch(origin + "/api/workflows/preflight", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workflow: loaded }) });
  assert.equal(preflightResponse.status, 200);
  assert.equal((await preflightResponse.json()).preflight.runnable, true);

  const runResponse = await fetch(origin + "/api/workflows/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workflowId: "download-e2e" }) });
  assert.equal(runResponse.status, 202);
  const accepted = await runResponse.json();
  const completed = await waitForRun(origin, accepted.id);
  assert.equal(completed.status, "succeeded", "download workflow failed: " + JSON.stringify({ error: completed.error, workflowResults: completed.workflowResults }));
  assert.equal(completed.workflowResults[0].nodeType, "download");
  assert.equal(completed.workflowResults[0].status, "succeeded");
  assert.deepEqual(completed.workflowResults[0].artifact, {
    path: "artifacts/fixture.bin", bytes: payload.length, sha256: digest,
    contentType: "application/octet-stream", contentDisposition: null,
  });
  assert.deepEqual(await readFile(path.join(workspace, "artifacts", "fixture.bin")), payload);

  const workspaceListResponse = await fetch(origin + "/api/workspace/files?path=artifacts");
  assert.equal(workspaceListResponse.status, 200);
  const workspaceList = await workspaceListResponse.json();
  assert.equal(workspaceList.items[0].path, "artifacts/fixture.bin");
  assert.equal(workspaceList.items[0].bytes, payload.length);
  const workspaceFileResponse = await fetch(origin + "/api/workspace/file?path=" + encodeURIComponent("artifacts/fixture.bin"));
  assert.equal(workspaceFileResponse.status, 200);
  const workspaceFile = await workspaceFileResponse.json();
  assert.equal(workspaceFile.path, "artifacts/fixture.bin");
  assert.equal(workspaceFile.sha256, digest);
  assert.equal(workspaceFile.preview, null, "binary downloads must not be previewed");
  assert.equal(workspaceFile.contentType, "application/octet-stream");
  const missingWorkspaceFile = await fetch(origin + "/api/workspace/file?path=artifacts%2Fmissing.bin");
  assert.equal(missingWorkspaceFile.status, 404);
  const traversalWorkspaceFile = await fetch(origin + "/api/workspace/file?path=..%2Foutside.txt");
  assert.equal(traversalWorkspaceFile.status, 400);
  await writeFile(path.join(root, "outside.txt"), "outside");
  await symlink(root, path.join(workspace, "escape"), "dir");
  const symlinkWorkspaceFile = await fetch(origin + "/api/workspace/file?path=escape%2Foutside.txt");
  assert.equal(symlinkWorkspaceFile.status, 400);

  const failedWorkflow = downloadWorkflow("download-e2e-bad-hash", "Download E2E bad digest", assetUrl, "artifacts/rejected.bin", "0".repeat(64));
  const failedSave = await fetch(origin + "/api/workflows", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workflow: failedWorkflow }) });
  assert.equal(failedSave.status, 201);
  const failedStart = await fetch(origin + "/api/workflows/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workflowId: failedWorkflow.id }) });
  assert.equal(failedStart.status, 202);
  const failedAccepted = await failedStart.json();
  const failedRun = await waitForRun(origin, failedAccepted.id);
  assert.equal(failedRun.status, "failed");
  assert.equal(failedRun.workflowResults[0].status, "failed");
  assert.match(failedRun.workflowResults[0].error, /SHA-256/);
  assert.deepEqual(await readdir(path.join(workspace, "artifacts")), ["fixture.bin"]);
});
