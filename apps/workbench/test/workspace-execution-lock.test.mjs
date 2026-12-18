import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { acquireWorkspaceExecutionLock } from "../src/workspace-execution-lock.mjs";

const moduleUrl = new URL("../src/workspace-execution-lock.mjs", import.meta.url).href;

function worker(root, id, events, holdMs = 80) {
  const source = "import { acquireWorkspaceExecutionLock } from " + JSON.stringify(moduleUrl) + ";" +
    "const [root,id,holdMs]=process.argv.slice(1);" +
    "const lock=await acquireWorkspaceExecutionLock(root);" +
    "process.stdout.write('START '+id+'\\n');" +
    "await new Promise(resolve=>setTimeout(resolve,Number(holdMs)));" +
    "process.stdout.write('END '+id+'\\n');" +
    "await lock.release();";
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", source, root, id, String(holdMs)], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", pending = "", stderr = "";
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; pending += chunk; let i; while ((i = pending.indexOf("\n")) >= 0) { events.push(pending.slice(0, i).replace(/\r$/, "")); pending = pending.slice(i + 1); } });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code, signal) => { if (pending.trim()) events.push(pending.trim()); code === 0 ? resolve() : reject(new Error("Lock worker " + id + " failed (" + code + ", " + signal + "): " + stderr)); });
  });
}

test("independent Node.js processes serialize the same workspace", { timeout: 30000 }, async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "httprunner-workspace-lock-process-"));
  const root = path.join(parent, "workspace"); await mkdir(root);
  try {
    const events = [];
    await Promise.all(Array.from({ length: 6 }, (_, i) => worker(root, "worker-" + i, events)));
    assert.equal(events.length, 12);
    for (let i = 0; i < events.length; i += 2) {
      assert.match(events[i], /^START worker-\d+$/);
      assert.match(events[i + 1], /^END worker-\d+$/);
      assert.equal(events[i].slice(6), events[i + 1].slice(4));
    }
    assert.equal(await stat(root + ".lock").then(() => true, e => e.code === "ENOENT" ? false : Promise.reject(e)), false);
  } finally { await rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test("waiting for a workspace lock is abortable and preserves the active lock", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "httprunner-workspace-lock-abort-"));
  const root = path.join(parent, "workspace"); await mkdir(root);
  const active = await acquireWorkspaceExecutionLock(root);
  const controller = new AbortController();
  try {
    const waiting = acquireWorkspaceExecutionLock(root, { signal: controller.signal, timeoutMs: 5000 });
    controller.abort();
    await assert.rejects(waiting, e => e.name === "AbortError" || e.code === "ABORT_ERR");
    assert.equal((await stat(root + ".lock")).isDirectory(), true);
  } finally { await active.release(); await rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test("workspace lock wait has a bounded timeout", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "httprunner-workspace-lock-timeout-"));
  const root = path.join(parent, "workspace"); await mkdir(root);
  const active = await acquireWorkspaceExecutionLock(root);
  try {
    await assert.rejects(acquireWorkspaceExecutionLock(root, { timeoutMs: 120 }),
      e => e.code === "ERR_WORKSPACE_EXECUTION_LOCK_TIMEOUT");
    assert.equal((await stat(root + ".lock")).isDirectory(), true);
  } finally { await active.release(); await rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test("a crashed process lock is reclaimed after the heartbeat expires", { timeout: 15000 }, async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "httprunner-workspace-lock-crash-"));
  const root = path.join(parent, "workspace"); await mkdir(root);
  const source = "import { acquireWorkspaceExecutionLock } from " + JSON.stringify(moduleUrl) + ";" +
    "const [root]=process.argv.slice(1);" +
    "await acquireWorkspaceExecutionLock(root,{staleMs:3000,updateMs:1000});" +
    "process.stdout.write('LOCKED\\n');await new Promise(()=>{});";
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", source, root], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "", err = "", killed = false;
      child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
      child.stdout.on("data", chunk => {
        out += chunk;
        if (!killed && out.includes("LOCKED")) { killed = true; try { child.kill("SIGKILL"); } catch (error) { reject(error); } }
      });
      child.stderr.on("data", chunk => { err += chunk; });
      child.once("error", reject);
      child.once("close", () => killed ? resolve() : reject(new Error("Crash-lock worker did not acquire its lock: " + err)));
    });
    const recovered = await acquireWorkspaceExecutionLock(root, { staleMs: 2000, updateMs: 1000, timeoutMs: 10000 });
    await recovered.release();
    assert.equal(await stat(root + ".lock").then(() => true, e => e.code === "ENOENT" ? false : Promise.reject(e)), false);
  } finally { await rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
