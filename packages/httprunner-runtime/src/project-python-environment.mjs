import crypto from "node:crypto";
import path from "node:path";
import { access, mkdir, readFile, realpath, rename, rm, stat, lstat, readdir, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { inspectProjectPythonRequirements } from "./project-python-dependencies.mjs";

const installationLocks = new Map();

function environmentPathKey(value, platform) {
  // Windows native extensions such as grpc may fail to load when the venv path
  // exceeds the legacy MAX_PATH boundary. Keep 128 bits of each SHA-256 key.
  return platform === "win32" ? value.slice(0, 32) : value;
}



async function acquireCrossProcessLock(target, { timeoutMs = 10 * 60 * 1000, staleMs = 30_000 } = {}) {
  const lockDir = target + ".lock";
  const ownerPath = path.join(lockDir, "owner.json");
  const token = crypto.randomUUID();
  const startedAt = Date.now();
  while (true) {
    try {
      await mkdir(lockDir, { recursive: false, mode: 0o700 });
      await writeFile(ownerPath, JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }), { flag: "wx", mode: 0o600 });
      return async () => {
        try {
          const owner = JSON.parse(await readFile(ownerPath, "utf8"));
          if (owner.token === token && owner.pid === process.pid) {
            await rm(lockDir, { recursive: true, force: true });
          }
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      };
    } catch (error) {
      if (error.code !== "EEXIST") {
        await rm(lockDir, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
    }

    let owner;
    try { owner = JSON.parse(await readFile(ownerPath, "utf8")); }
    catch { owner = null; }
    let stale = false;
    if (owner && Number.isInteger(owner.pid) && owner.pid > 0) {
      try { process.kill(owner.pid, 0); }
      catch (error) { if (error.code === "ESRCH") stale = true; }
    } else {
      try { stale = Date.now() - (await stat(lockDir)).mtimeMs > staleMs; }
      catch (error) { if (error.code === "ENOENT") continue; }
    }
    if (stale) {
      const abandonedDir = lockDir + ".stale-" + crypto.randomUUID();
      try {
        await rename(lockDir, abandonedDir);
        await rm(abandonedDir, { recursive: true, force: true });
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      continue;
    }
    if (Date.now() - startedAt > timeoutMs) {
      const error = new Error("Timed out waiting for another process to install this project's Python dependencies.");
      error.code = "PROJECT_ENVIRONMENT_LOCK_TIMEOUT";
      throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

async function withInstallationLock(key, task) {
  const previous = installationLocks.get(key) ?? Promise.resolve();
  let release;
  const current = new Promise(resolve => { release = resolve; });
  installationLocks.set(key, current);
  await previous;
  try {
    return await task();
  } finally {
    release();
    if (installationLocks.get(key) === current) installationLocks.delete(key);
  }
}

function run(executable, args, { cwd, env, timeoutMs = 5 * 60 * 1000 } = {}, spawnImpl) {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const child = spawnImpl(executable, args, {
      cwd, env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      signal: controller.signal,
    });
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const finish = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    child.stderr?.on("data", chunk => { stderr += chunk.toString(); });
    child.once("error", error => finish(timedOut
      ? new Error("Project Python dependency command timed out after " + timeoutMs + " ms.")
      : error));
    child.once("close", code => finish(timedOut
      ? new Error("Project Python dependency command timed out after " + timeoutMs + " ms.")
      : code === 0
        ? null
        : new Error("Project Python dependency command failed (exit " + code + "): " + stderr.trim())));
  });
}

export class ProjectPythonEnvironmentManager {
  constructor({ appDataDir, pythonExecutable, wheelhouseDir = null, platform = process.platform, spawnImpl = spawn, commandTimeoutMs = 5 * 60 * 1000 } = {}) {
    if (typeof appDataDir !== "string" || !path.isAbsolute(appDataDir)) throw new TypeError("An absolute application data directory is required.");
    if (typeof pythonExecutable !== "string" || !path.isAbsolute(pythonExecutable)) throw new TypeError("An absolute managed Python executable is required.");
    if (wheelhouseDir !== null && (typeof wheelhouseDir !== "string" || !path.isAbsolute(wheelhouseDir))) throw new TypeError("The bundled Python wheelhouse path must be absolute.");
    this.appDataDir = path.resolve(appDataDir);
    this.pythonExecutable = pythonExecutable;
    this.wheelhouseDir = wheelhouseDir ? path.resolve(wheelhouseDir) : null;
    this.platform = platform;
    if (!Number.isFinite(commandTimeoutMs) || commandTimeoutMs <= 0) throw new TypeError("A positive project dependency command timeout is required.");
    this.spawnImpl = spawnImpl;
    this.commandTimeoutMs = commandTimeoutMs;
  }

  async inspect(projectRoot, relativePath = "requirements.txt") {
    return inspectProjectPythonRequirements(projectRoot, relativePath);
  }

  async resolve(projectRoot, relativePath = "requirements.txt") {
    let inspection;
    try { inspection = await inspectProjectPythonRequirements(projectRoot, relativePath); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
    if (!inspection.count) return null;
    const root = await realpath(projectRoot);
    const projectId = crypto.createHash("sha256").update(root).digest("hex");
    const venvDir = path.join(this.appDataDir, "runtime", "project-python-envs", environmentPathKey(projectId, this.platform), environmentPathKey(inspection.sha256, this.platform));
    const venvPython = path.join(venvDir, this.platform === "win32" ? path.join("Scripts", "python.exe") : path.join("bin", "python"));
    try { await access(venvPython); return { ...inspection, venvDir, venvPython }; }
    catch { return null; }
  }


  async acquireUsageLease(projectRoot, relativePath = "requirements.txt") {
    // Cleanup may win the race after resolve() but before the lease lock is
    // acquired. Re-resolve after observing a removed generation so callers can
    // lease the newly installed current environment instead of failing on a
    // stale path.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const environment = await this.resolve(projectRoot, relativePath);
      if (!environment) return null;
      const releaseLock = await acquireCrossProcessLock(environment.venvDir);
      let retry = false;
      let leasePath = null;
      try {
        try {
          await access(environment.venvPython);
        } catch (error) {
          if (error.code === "ENOENT") {
            retry = true;
          } else {
            throw error;
          }
        }
        if (!retry) {
          leasePath = path.join(environment.venvDir, ".usage-lease-" + process.pid + "-" + crypto.randomUUID() + ".json");
          await writeFile(leasePath, JSON.stringify({
            pid: process.pid,
            token: crypto.randomUUID(),
            createdAt: Date.now(),
          }), { flag: "wx", mode: 0o600 });
        }
      } finally {
        await releaseLock();
      }
      if (retry) continue;
      let released = false;
      return {
        ...environment,
        release: async () => {
          if (released) return;
          released = true;
          await rm(leasePath, { force: true });
        },
      };
    }
    return null;
  }

  async list(projectRoot, relativePath = "requirements.txt") {
    const root = await realpath(projectRoot);
    const projectId = crypto.createHash("sha256").update(root).digest("hex");
    const parent = path.join(this.appDataDir, "runtime", "project-python-envs", environmentPathKey(projectId, this.platform));
    let entries;
    try { entries = await readdir(parent, { withFileTypes: true }); }
    catch (error) { if (error.code === "ENOENT") return { environments: [], currentSha256: null }; throw error; }
    let currentSha256 = null;
    try {
      const inspection = await inspectProjectPythonRequirements(root, relativePath);
      if (inspection.count) currentSha256 = inspection.sha256;
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    const environments = [];
    for (const entry of entries) {
      if (!/^(?:[a-f0-9]{64}|[a-f0-9]{32})$/.test(entry.name) || !entry.isDirectory()) continue;
      const dir = path.join(parent, entry.name);
      try {
        const info = await lstat(dir);
        if (!info.isDirectory() || info.isSymbolicLink()) continue;
        const python = path.join(dir, this.platform === "win32" ? path.join("Scripts", "python.exe") : path.join("bin", "python"));
        await access(python);
        // Usage lease files are created inside the environment directory. Prefer
        // an immutable install marker so lease creation/removal cannot change the
        // retention order. Fall back to directory mtime for older environments.
        let installedInfo;
        try { installedInfo = await stat(path.join(dir, ".httprunner-installed-at")); }
        catch (error) { if (error.code !== "ENOENT") throw error; installedInfo = info; }
        const storageKey = entry.name;
        const isCurrent = storageKey === environmentPathKey(currentSha256 || "", this.platform);
        environments.push({
          // Windows stores only a 128-bit prefix to keep native extension paths short.
          // Never expose that storage key as if it were the full requirements SHA-256.
          sha256: /^[a-f0-9]{64}$/.test(storageKey) ? storageKey : (isCurrent ? currentSha256 : null),
          storageKey,
          venvDir: dir,
          current: isCurrent,
          modifiedAt: installedInfo.mtime.toISOString(),
        });
      } catch {}
    }
    environments.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    return { environments, currentSha256 };
  }

  async cleanup(projectRoot, { keep = 2, relativePath = "requirements.txt" } = {}) {
    if (!Number.isInteger(keep) || keep < 1 || keep > 20) throw new TypeError("Environment retention must be an integer from 1 to 20.");
    const root = await realpath(projectRoot);
    const projectId = crypto.createHash("sha256").update(root).digest("hex");
    const parent = path.join(this.appDataDir, "runtime", "project-python-envs", environmentPathKey(projectId, this.platform));
    const inventory = await this.list(root, relativePath);
    const retained = new Set(inventory.environments.slice(0, keep).map(item => item.storageKey));
    if (inventory.currentSha256) retained.add(environmentPathKey(inventory.currentSha256, this.platform));
    const removed = [];
    for (const item of inventory.environments) {
      if (retained.has(item.storageKey)) continue;
      const target = path.join(parent, item.storageKey);
      const release = await acquireCrossProcessLock(target);
      try {
        const info = await lstat(target);
        if (!info.isDirectory() || info.isSymbolicLink()) continue;
        const entries = await readdir(target);
        let inUse = false;
        for (const name of entries.filter(value => value.startsWith(".usage-lease-") && value.endsWith(".json"))) {
          const leasePath = path.join(target, name);
          let lease;
          try { lease = JSON.parse(await readFile(leasePath, "utf8")); }
          catch { inUse = true; continue; }
          if (!Number.isInteger(lease.pid) || lease.pid < 1) { inUse = true; continue; }
          try { process.kill(lease.pid, 0); inUse = true; }
          catch (error) {
            if (error.code === "ESRCH") await rm(leasePath, { force: true });
            else inUse = true;
          }
        }
        if (inUse) {
          retained.add(item.storageKey);
          continue;
        }
        await rm(target, { recursive: true, force: false });
        removed.push(item.storageKey);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      } finally {
        await release();
      }
    }
    return { removed, retained: [...retained], currentSha256: inventory.currentSha256 };
  }

  async install(projectRoot, { relativePath = "requirements.txt", expectedSha256 } = {}) {
    if (typeof expectedSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(expectedSha256)) {
      throw new TypeError("Explicit dependency confirmation with the inspected SHA-256 is required.");
    }
    const root = await realpath(projectRoot);
    const inspection = await inspectProjectPythonRequirements(root, relativePath);
    if (inspection.sha256 !== expectedSha256.toLowerCase()) {
      const error = new Error("The requirements file changed after review. Inspect it again before installation.");
      error.code = "PROJECT_DEPENDENCIES_CHANGED";
      throw error;
    }
    if (!inspection.count) return { installed: false, reused: false, ...inspection, venvDir: null, venvPython: null };

    const projectId = crypto.createHash("sha256").update(root).digest("hex");
    const parent = path.join(this.appDataDir, "runtime", "project-python-envs", environmentPathKey(projectId, this.platform));
    const target = path.join(parent, environmentPathKey(inspection.sha256, this.platform));
    const pythonRelative = this.platform === "win32" ? path.join("Scripts", "python.exe") : path.join("bin", "python");
    const targetPython = path.join(target, pythonRelative);
    return withInstallationLock(target, async () => {
      try {
        await access(targetPython);
        return { installed: true, reused: true, ...inspection, venvDir: target, venvPython: targetPython };
      } catch {}

      await mkdir(parent, { recursive: true, mode: 0o700 });
      const releaseFileLock = await acquireCrossProcessLock(target);
      try {
        try {
          await access(targetPython);
          return { installed: true, reused: true, ...inspection, venvDir: target, venvPython: targetPython };
        } catch {}
        // A previous interrupted install may leave the hash directory without its
        // interpreter. Remove that incomplete generation while holding both locks.
        try {
          await lstat(target);
          await rm(target, { recursive: true, force: true });
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
    const stage = path.join(parent, ".staging-" + process.pid + "-" + crypto.randomUUID());
    const stageEnv = path.join(stage, "venv");
    const requirementsFile = path.join(stage, "requirements.txt");
    const env = {
      ...process.env,
      PATH: [path.dirname(this.pythonExecutable), process.env.PATH || ""].filter(Boolean).join(path.delimiter),
      HTTPRUNNER_MANAGED_PYTHON: this.pythonExecutable,
    };
    try {
      await mkdir(stage, { recursive: false, mode: 0o700 });
      await writeFile(requirementsFile, inspection.requirements.join("\n") + "\n", { mode: 0o600, flag: "wx" });
      await run(this.pythonExecutable, ["-m", "venv", stageEnv], { cwd: root, env, timeoutMs: this.commandTimeoutMs }, this.spawnImpl);
      const stagedPython = path.join(stageEnv, pythonRelative);
      if (this.wheelhouseDir) {
        // The HttpRunner plugin bridge is an application dependency, not a
        // project-supplied package. Install it only from the verified bundled
        // wheelhouse; project requirements may still resolve from their index.
        await run(stagedPython, [
          "-m", "pip", "install", "--disable-pip-version-check", "--no-input",
          "--no-index", "--find-links", this.wheelhouseDir, "funppy==0.4.3",
        ], { cwd: root, env, timeoutMs: this.commandTimeoutMs }, this.spawnImpl);
        await run(stagedPython, [
          "-m", "pip", "install", "--disable-pip-version-check", "--no-input",
          "--requirement", requirementsFile,
        ], { cwd: root, env, timeoutMs: this.commandTimeoutMs }, this.spawnImpl);
      } else {
        await run(stagedPython, ["-m", "pip", "install", "--disable-pip-version-check", "--no-input", "funppy==0.4.3", "--requirement", requirementsFile], { cwd: root, env, timeoutMs: this.commandTimeoutMs }, this.spawnImpl);
      }
      try {
        await rename(stageEnv, target);
        // Virtual environments are not generally relocatable: refresh script launchers
        // after the staging directory has been atomically moved to its final location.
        try {
          await run(this.pythonExecutable, ["-m", "venv", "--upgrade", target], { cwd: root, env, timeoutMs: this.commandTimeoutMs }, this.spawnImpl);
        } catch (error) {
          await rm(target, { recursive: true, force: true });
          throw error;
        }
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
        await access(targetPython);
      }
      await access(targetPython);
      // Persist the install timestamp independently of directory activity and
      // interpreter symlink metadata. Cleanup uses this immutable marker to rank
      // generations even while usage leases are being created and released.
      await writeFile(path.join(target, ".httprunner-installed-at"), String(Date.now()), { flag: "wx", mode: 0o600 });
      return { installed: true, reused: false, ...inspection, venvDir: target, venvPython: targetPython };
      } finally {
        await rm(stage, { recursive: true, force: true });
      }
      } finally {
        await releaseFileLock();
      }
    });
  }
}
