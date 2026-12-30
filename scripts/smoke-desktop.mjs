import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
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

const root = path.resolve("release");
const appBinary = process.platform === "win32"
  ? path.join(root, "win-unpacked", "httprunner-harness.exe")
  : path.join(root, process.arch === "arm64" ? "mac-arm64" : "mac", "httprunner-harness.app", "Contents", "MacOS", "httprunner-harness");
const workspace = await mkdtemp(path.join(os.tmpdir(), "httprunner-harness-desktop-smoke-"));
const port = await reservePort();
const child = spawn(appBinary, [], {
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
let exited = false;
let exitCode = null;
let exitSignal = null;
const output = [];
child.stdout.on("data", chunk => output.push(chunk.toString("utf8")));
child.stderr.on("data", chunk => output.push(chunk.toString("utf8")));
child.once("error", error => { exited = true; output.push(error.stack || error.message); });
child.once("exit", (code, signal) => { exited = true; exitCode = code; exitSignal = signal; });

try {
  const deadline = Date.now() + 30000;
  let status;
  while (Date.now() < deadline && !exited) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/status`);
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
  const page = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /选择 YAML \/ JSON 用例/);
  process.stdout.write(`PASS packaged ${process.platform}-${process.arch} desktop startup; ${status.hrp.version}\n`);
} finally {
  if (!exited) {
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
  await rm(workspace, { recursive: true, force: true });
}
