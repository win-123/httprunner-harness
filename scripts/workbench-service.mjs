import { spawn, spawnSync } from "node:child_process";
import { access, mkdir, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getServicePaths, validateServiceConfig } from "./workbench-service-config.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const paths = getServicePaths({ root: ROOT });
const command = process.argv[2] || "status";
async function exists(file) { try { await access(file); return true; } catch { return false; } }
function isManagedCommand(commandLine) {
  if (process.platform === "win32") return commandLine.toLowerCase().includes(paths.serverFile.toLowerCase());
  return commandLine.includes(paths.serverFile);
}
function processCommand(pid) {
  if (process.platform === "win32") {
    const result = spawnSync("powershell.exe", ["-NoProfile", "-Command", '(Get-CimInstance Win32_Process -Filter "ProcessId = ' + pid + '").CommandLine'], { encoding: "utf8", windowsHide: true });
    return result.status === 0 ? result.stdout.trim() : "";
  }
  const result = spawnSync("ps", ["-p", String(pid), "-o", "args="], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
}
async function readManagedPid() {
  if (!(await exists(paths.pidFile))) return null;
  try {
    const data = JSON.parse(await readFile(paths.pidFile, "utf8"));
    if (!Number.isInteger(data.pid) || data.pid <= 0) return null;
    return isManagedCommand(processCommand(data.pid)) ? data.pid : null;
  } catch { return null; }
}
async function portAvailable(port) {
  return await new Promise(resolve => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}
async function health() {
  try {
    const response = await fetch(paths.url + "/api/health", { signal: AbortSignal.timeout(1200) });
    if (!response.ok) return null;
    const payload = await response.json();
    return payload && payload.status === "ok" && payload.service === "httprunner-harness-workbench" ? payload : null;
  } catch { return null; }
}
async function preflight() {
  validateServiceConfig({ port: paths.port });
  if (!(await exists(paths.workspace))) throw new Error("Workspace does not exist: " + paths.workspace);
  if (!(await stat(paths.workspace)).isDirectory()) throw new Error("Workspace path is not a directory: " + paths.workspace);
  if (!(await exists(paths.serverFile))) throw new Error("Workbench server entry was not found: " + paths.serverFile);
  if (!(await exists(path.join(ROOT, "node_modules")))) throw new Error("Dependencies are missing. Run npm ci before starting the workbench.");
  await mkdir(paths.dataRoot, { recursive: true });
}
async function start() {
  await preflight();
  const current = await readManagedPid();
  if (current && await health()) { console.log("Already running (pid " + current + "): " + paths.url); return; }
  if (!(await portAvailable(paths.port))) throw new Error("Port " + paths.port + " is already in use by another process; stop it or set HTTPRUNNER_HARNESS_PORT.");
  const log = await open(paths.logFile, "a");
  const child = spawn(process.execPath, [paths.serverFile], {
    cwd: ROOT, detached: true, stdio: ["ignore", log.fd, log.fd],
    env: { ...process.env, HTTPRUNNER_HARNESS_PORT: String(paths.port) },
    windowsHide: true,
  });
  await log.close();
  if (!child.pid) throw new Error("Failed to launch the workbench process.");
  await writeFile(paths.pidFile, JSON.stringify({ pid: child.pid, startedAt: new Date().toISOString(), serverFile: paths.serverFile }, null, 2) + "\n", { mode: 0o600 });
  child.unref();
  for (let attempt = 0; attempt < 30; attempt++) {
    if (await health()) { console.log("Started (pid " + child.pid + "): " + paths.url); return; }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  if (isManagedCommand(processCommand(child.pid))) { try { process.kill(child.pid, "SIGTERM"); } catch {} }
  await rm(paths.pidFile, { force: true });
  throw new Error("Workbench did not become healthy within 15 seconds. Inspect log: " + paths.logFile);
}
async function stop() {
  const pid = await readManagedPid();
  if (!pid) { await rm(paths.pidFile, { force: true }); console.log("Workbench is not running (no verified managed process)."); return; }
  process.kill(pid, "SIGTERM");
  for (let attempt = 0; attempt < 30; attempt++) {
    if (!isManagedCommand(processCommand(pid))) {
      await rm(paths.pidFile, { force: true });
      console.log("Workbench stopped.");
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  throw new Error("Workbench process " + pid + " did not stop within 9 seconds; inspect " + paths.logFile);
}
async function status() {
  const pid = await readManagedPid();
  const payload = await health();
  if (payload) { console.log("RUNNING " + (pid ? "(pid " + pid + ") " : "(unmanaged process) ") + paths.url); return; }
  console.log("STOPPED");
  process.exitCode = 1;
}
try {
  if (command === "check") {
    await preflight();
    if (!(await portAvailable(paths.port))) throw new Error("Port " + paths.port + " is already in use.");
    console.log("Workbench deployment preflight: OK");
  } else if (command === "start") await start();
  else if (command === "stop") await stop();
  else if (command === "status") await status();
  else throw new Error("Usage: node scripts/workbench-service.mjs <check|start|stop|status>");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
