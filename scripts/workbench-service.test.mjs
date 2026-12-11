import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { getServicePaths, validateServiceConfig } from "./workbench-service-config.mjs";

test("validates supported Node.js and workbench port values", () => {
  assert.deepEqual(validateServiceConfig({ nodeMajor: 20, port: 4317 }), { nodeMajor: 20, port: 4317 });
  assert.throws(() => validateServiceConfig({ nodeMajor: 18, port: 4317 }), /Node.js 20/);
  for (const port of [0, -1, 65536, 1.5, NaN]) assert.throws(() => validateServiceConfig({ nodeMajor: 20, port }), /PORT/);
});

test("uses platform-specific persistent data directories", () => {
  const linux = getServicePaths({ platform: "linux", env: { XDG_DATA_HOME: "/tmp/data" }, home: "/home/test", root: "/app" });
  assert.equal(linux.dataRoot, "/tmp/data/httprunner-harness");
  assert.equal(linux.pidFile, "/tmp/data/httprunner-harness/workbench.pid");
  const mac = getServicePaths({ platform: "darwin", env: {}, home: "/Users/test", root: "/app" });
  assert.equal(mac.dataRoot, "/Users/test/Library/Application Support/HttpRunner Harness");
  const win = getServicePaths({ platform: "win32", env: { APPDATA: "C:\\Users\\test\\AppData\\Roaming" }, home: "C:\\Users\\test", root: "C:\\app" });
  assert.equal(win.dataRoot, path.join("C:\\Users\\test\\AppData\\Roaming", "HttpRunner Harness"));
});

test("supports explicit workspace, data directory, and port overrides", () => {
  const paths = getServicePaths({ platform: "linux", env: { HTTPRUNNER_HARNESS_WORKSPACE: "/projects/demo", HTTPRUNNER_HARNESS_DATA_DIR: "/var/lib/httprunner", HTTPRUNNER_HARNESS_PORT: "4400" }, home: "/home/test", root: "/app" });
  assert.equal(paths.workspace, "/projects/demo");
  assert.equal(paths.dataRoot, "/var/lib/httprunner");
  assert.equal(paths.port, 4400);
  assert.equal(paths.url, "http://127.0.0.1:4400");
});

test("service command entrypoint has valid Node.js syntax", () => {
  const script = fileURLToPath(new URL("./workbench-service.mjs", import.meta.url));
  const result = spawnSync(process.execPath, ["--check", script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

function reservePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address.port;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

function runService(script, command, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, command], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", code => resolve({ code, stdout, stderr }));
  });
}

test("starts, reports healthy, stops, and restarts a real workbench process", { timeout: 45000 }, async t => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const script = fileURLToPath(new URL("./workbench-service.mjs", import.meta.url));
  const temp = await mkdtemp(path.join(os.tmpdir(), "httprunner-workbench-lifecycle-"));
  const port = await reservePort();
  const env = {
    ...process.env,
    HTTPRUNNER_HARNESS_DATA_DIR: path.join(temp, "data"),
    HTTPRUNNER_HARNESS_WORKSPACE: root,
    HTTPRUNNER_HARNESS_PORT: String(port),
  };
  const url = "http://127.0.0.1:" + port;
  async function waitHealthy(expected) {
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        const response = await fetch(url + "/api/health", { signal: AbortSignal.timeout(500) });
        if (response.ok && (await response.json()).status === expected) return true;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return false;
  }
  async function waitUnavailable() {
    for (let attempt = 0; attempt < 30; attempt++) {
      try { await fetch(url + "/api/health", { signal: AbortSignal.timeout(200) }); }
      catch { return true; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return false;
  }
  try {
    const started = await runService(script, "start", env);
    assert.equal(started.code, 0, started.stderr || started.stdout);
    assert.match(started.stdout, /Started/);
    assert.equal(await waitHealthy("ok"), true, "health endpoint did not become ready");

    const status = await runService(script, "status", env);
    assert.equal(status.code, 0, status.stderr || status.stdout);
    assert.match(status.stdout, /RUNNING/);

    const stopped = await runService(script, "stop", env);
    assert.equal(stopped.code, 0, stopped.stderr || stopped.stdout);
    assert.match(stopped.stdout, /stopped/i);
    assert.equal(await waitUnavailable(), true, "health endpoint remained available after stop");

    const restarted = await runService(script, "start", env);
    assert.equal(restarted.code, 0, restarted.stderr || restarted.stdout);
    assert.match(restarted.stdout, /Started/);
    assert.equal(await waitHealthy("ok"), true, "health endpoint did not recover after restart");

    const stoppedAgain = await runService(script, "stop", env);
    assert.equal(stoppedAgain.code, 0, stoppedAgain.stderr || stoppedAgain.stdout);
    assert.equal(await waitUnavailable(), true);
  } finally {
    await runService(script, "stop", env).catch(() => {});
    await rm(temp, { recursive: true, force: true });
  }
});

test("refuses an occupied port without disturbing the existing listener", { timeout: 15000 }, async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const script = fileURLToPath(new URL("./workbench-service.mjs", import.meta.url));
  const temp = await mkdtemp(path.join(os.tmpdir(), "httprunner-workbench-conflict-"));
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const port = listener.address().port;
  const env = {
    ...process.env,
    HTTPRUNNER_HARNESS_DATA_DIR: path.join(temp, "data"),
    HTTPRUNNER_HARNESS_WORKSPACE: root,
    HTTPRUNNER_HARNESS_PORT: String(port),
  };
  try {
    const result = await runService(script, "start", env);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /already in use/i);
    assert.equal(await new Promise(resolve => listener.listening ? resolve(true) : resolve(false)), true);
    const pidFile = path.join(temp, "data", "workbench.pid");
    await assert.rejects(import("node:fs/promises").then(fs => fs.access(pidFile)));
  } finally {
    await new Promise(resolve => listener.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
});

test("stale PID file never signals an unrelated live process", { timeout: 10000 }, async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const script = fileURLToPath(new URL("./workbench-service.mjs", import.meta.url));
  const temp = await mkdtemp(path.join(os.tmpdir(), "httprunner-workbench-stale-pid-"));
  const port = await reservePort();
  const dataRoot = path.join(temp, "data");
  const env = {
    ...process.env,
    HTTPRUNNER_HARNESS_DATA_DIR: dataRoot,
    HTTPRUNNER_HARNESS_WORKSPACE: root,
    HTTPRUNNER_HARNESS_PORT: String(port),
  };
  await (await import("node:fs/promises")).mkdir(dataRoot, { recursive: true });
  await (await import("node:fs/promises")).writeFile(path.join(dataRoot, "workbench.pid"), JSON.stringify({ pid: process.pid }));
  try {
    const result = await runService(script, "stop", env);
    assert.equal(result.code, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /not running/i);
    process.kill(process.pid, 0);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});


test("recovers from an unexpectedly terminated workbench process and replaces its stale PID", { timeout: 30000 }, async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const script = fileURLToPath(new URL("./workbench-service.mjs", import.meta.url));
  const temp = await mkdtemp(path.join(os.tmpdir(), "httprunner-workbench-crash-recovery-"));
  const port = await reservePort();
  const dataRoot = path.join(temp, "data");
  const pidFile = path.join(dataRoot, "workbench.pid");
  const env = {
    ...process.env,
    HTTPRUNNER_HARNESS_DATA_DIR: dataRoot,
    HTTPRUNNER_HARNESS_WORKSPACE: root,
    HTTPRUNNER_HARNESS_PORT: String(port),
  };
  const url = "http://127.0.0.1:" + port;
  async function waitForUnavailable() {
    for (let attempt = 0; attempt < 40; attempt++) {
      try { await fetch(url + "/api/health", { signal: AbortSignal.timeout(200) }); }
      catch { return true; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return false;
  }
  async function waitForHealthy() {
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        const response = await fetch(url + "/api/health", { signal: AbortSignal.timeout(300) });
        if (response.ok && (await response.json()).status === "ok") return true;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    return false;
  }
  try {
    const firstStart = await runService(script, "start", env);
    assert.equal(firstStart.code, 0, firstStart.stderr || firstStart.stdout);
    const { readFile } = await import("node:fs/promises");
    const firstPid = JSON.parse(await readFile(pidFile, "utf8")).pid;
    assert.ok(Number.isInteger(firstPid) && firstPid > 0);
    assert.equal(await waitForHealthy(), true);

    // Simulate a crash: terminate the managed server without invoking its stop command.
    process.kill(firstPid, process.platform === "win32" ? "SIGTERM" : "SIGKILL");
    assert.equal(await waitForUnavailable(), true, "crashed workbench still serves health requests");

    const recoveredStart = await runService(script, "start", env);
    assert.equal(recoveredStart.code, 0, recoveredStart.stderr || recoveredStart.stdout);
    assert.match(recoveredStart.stdout, /Started/);
    const secondPid = JSON.parse(await readFile(pidFile, "utf8")).pid;
    assert.notEqual(secondPid, firstPid, "recovery must replace the stale process identity");
    assert.equal(await waitForHealthy(), true, "workbench did not recover after an unexpected exit");

    const stopped = await runService(script, "stop", env);
    assert.equal(stopped.code, 0, stopped.stderr || stopped.stdout);
    assert.equal(await waitForUnavailable(), true);
  } finally {
    const pid = await import("node:fs/promises").then(fs => fs.readFile(pidFile, "utf8").then(value => JSON.parse(value).pid).catch(() => null));
    if (pid) { try { process.kill(pid, "SIGTERM"); } catch {} }
    await rm(temp, { recursive: true, force: true });
  }
});
