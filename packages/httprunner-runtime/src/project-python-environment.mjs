import crypto from "node:crypto";
import path from "node:path";
import { access, mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { inspectProjectPythonRequirements } from "./project-python-dependencies.mjs";

const installationLocks = new Map();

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

function run(executable, args, { cwd, env } = {}, spawnImpl) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(executable, args, { cwd, env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr?.on("data", chunk => { stderr += chunk.toString(); });
    child.once("error", reject);
    child.once("close", code => code === 0
      ? resolve()
      : reject(new Error("Project Python dependency command failed (exit " + code + "): " + stderr.trim())));
  });
}

export class ProjectPythonEnvironmentManager {
  constructor({ appDataDir, pythonExecutable, platform = process.platform, spawnImpl = spawn } = {}) {
    if (typeof appDataDir !== "string" || !path.isAbsolute(appDataDir)) throw new TypeError("An absolute application data directory is required.");
    if (typeof pythonExecutable !== "string" || !path.isAbsolute(pythonExecutable)) throw new TypeError("An absolute managed Python executable is required.");
    this.appDataDir = path.resolve(appDataDir);
    this.pythonExecutable = pythonExecutable;
    this.platform = platform;
    this.spawnImpl = spawnImpl;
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
    const venvDir = path.join(this.appDataDir, "runtime", "project-python-envs", projectId, inspection.sha256);
    const venvPython = path.join(venvDir, this.platform === "win32" ? path.join("Scripts", "python.exe") : path.join("bin", "python"));
    try { await access(venvPython); return { ...inspection, venvDir, venvPython }; }
    catch { return null; }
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
    const parent = path.join(this.appDataDir, "runtime", "project-python-envs", projectId);
    const target = path.join(parent, inspection.sha256);
    const pythonRelative = this.platform === "win32" ? path.join("Scripts", "python.exe") : path.join("bin", "python");
    const targetPython = path.join(target, pythonRelative);
    return withInstallationLock(target, async () => {
      try {
        await access(targetPython);
        return { installed: true, reused: true, ...inspection, venvDir: target, venvPython: targetPython };
      } catch {}

      await mkdir(parent, { recursive: true, mode: 0o700 });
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
      await run(this.pythonExecutable, ["-m", "venv", stageEnv], { cwd: root, env }, this.spawnImpl);
      const stagedPython = path.join(stageEnv, pythonRelative);
      await run(stagedPython, ["-m", "pip", "install", "--disable-pip-version-check", "--no-input", "funppy==0.4.3", "--requirement", requirementsFile], { cwd: root, env }, this.spawnImpl);
      try {
        await rename(stageEnv, target);
        // Virtual environments are not generally relocatable: refresh script launchers
        // after the staging directory has been atomically moved to its final location.
        try {
          await run(this.pythonExecutable, ["-m", "venv", "--upgrade", target], { cwd: root, env }, this.spawnImpl);
        } catch (error) {
          await rm(target, { recursive: true, force: true });
          throw error;
        }
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
        await access(targetPython);
      }
      await access(targetPython);
      return { installed: true, reused: false, ...inspection, venvDir: target, venvPython: targetPython };
      } finally {
        await rm(stage, { recursive: true, force: true });
      }
    });
  }
}
