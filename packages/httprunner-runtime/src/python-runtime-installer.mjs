import crypto from "node:crypto";
import path from "node:path";
import os from "node:os";
import { createWriteStream } from "node:fs";
import { access, chmod, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { spawn } from "node:child_process";
import { getPythonRuntimeArtifact } from "./python-runtime.mjs";

const FUNPPY_VERSION = "0.4.3";
const MAX_REDIRECTS = 5;

export function resolveManagedPythonPaths(runtimeDir, platform = process.platform) {
  const join = platform === "win32" ? path.win32.join : path.join;
  const root = join(runtimeDir, "python");
  return {
    root,
    executable: platform === "win32" ? path.win32.join(root, "python.exe") : path.join(root, "bin", "python3"),
    binDir: platform === "win32" ? root : path.join(root, "bin"),
  };
}

export function createManagedPythonEnvironment(baseEnv = process.env, paths, platform = process.platform) {
  const separator = platform === "win32" ? ";" : ":";
  return {
    ...baseEnv,
    PATH: [paths.binDir, baseEnv.PATH || ""].filter(Boolean).join(separator),
    HTTPRUNNER_MANAGED_PYTHON: paths.executable,
  };
}

async function requestWithRedirects(url, fetchImpl) {
  let current = new URL(url);
  if (current.protocol !== "https:" || current.hostname !== "github.com") throw new Error("Managed Python downloads must start from the pinned GitHub HTTPS host.");
  for (let count = 0; count <= MAX_REDIRECTS; count++) {
    const response = await fetchImpl(current.href, { redirect: "manual", signal: AbortSignal.timeout(120000) });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers?.get?.("location");
    await response.body?.cancel?.().catch(() => {});
    if (!location || count === MAX_REDIRECTS) throw new Error("Managed Python download exceeded redirect limits.");
    current = new URL(location, current);
    if (current.protocol !== "https:" || current.username || current.password) throw new Error("Managed Python download redirects must remain on HTTPS without credentials.");
  }
  throw new Error("Managed Python download exceeded redirect limits.");
}

async function downloadArtifact(artifact, destination, fetchImpl, onProgress) {
  const response = await requestWithRedirects(artifact.url, fetchImpl);
  if (!response.ok || !response.body) throw new Error(`Python runtime download failed (HTTP ${response.status}).`);
  const headerLength = response.headers?.get?.("content-length");
  if (headerLength !== null && headerLength !== undefined && (!/^\d+$/.test(headerLength) || Number(headerLength) !== artifact.size)) {
    throw new Error("Python runtime download length does not match the pinned manifest.");
  }
  let received = 0;
  const hash = crypto.createHash("sha256");
  const meter = new Transform({
    transform(chunk, encoding, callback) {
      received += chunk.length;
      if (received > artifact.size) return callback(new Error("Python runtime download exceeds the pinned size."));
      hash.update(chunk);
      onProgress({ phase: "download", received, total: artifact.size });
      callback(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(destination, { flags: "wx", mode: 0o600 }));
  if (received !== artifact.size || hash.digest("hex") !== artifact.sha256.toLowerCase()) throw new Error("Python runtime SHA-256 or size verification failed.");
}


async function acquirePythonInstallLock(lockPath, waitMs = 150000) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    let handle;
    try {
      handle = await open(lockPath, "wx", 0o600);
      const token = crypto.randomUUID();
      await handle.writeFile(JSON.stringify({ pid: process.pid, token }));
      const info = await handle.stat();
      return async () => {
        try {
          const latest = await stat(lockPath);
          if (latest.dev !== info.dev || latest.ino !== info.ino) return;
          const record = JSON.parse(await readFile(lockPath, "utf8"));
          if (record.pid === process.pid && record.token === token) await rm(lockPath, { force: true });
        } finally { await handle.close(); }
      };
    } catch (error) {
      if (handle) await handle.close().catch(() => {});
      if (error.code !== "EEXIST") throw error;
      const info = await stat(lockPath).catch(e => e.code === "ENOENT" ? null : Promise.reject(e));
      if (!info) continue;
      let owner;
      try { owner = JSON.parse(await readFile(lockPath, "utf8")); } catch {}
      if (owner && Number.isSafeInteger(owner.pid) && owner.pid > 0 && typeof owner.token === "string") {
        let alive = true;
        try { process.kill(owner.pid, 0); } catch (e) { if (e.code === "ESRCH") alive = false; else throw e; }
        if (!alive) {
          const latest = await stat(lockPath).catch(() => null);
          if (latest?.dev === info.dev && latest?.ino === info.ino) {
            let current;
            try { current = JSON.parse(await readFile(lockPath, "utf8")); } catch {}
            if (current?.pid === owner.pid && current?.token === owner.token) { await rm(lockPath, { force: true }); continue; }
          }
        }
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("Timed out waiting for another Python runtime installation to finish.");
      await new Promise(resolve => setTimeout(resolve, Math.min(100, remaining)));
    }
  }
}

async function readBundledExecutable(runtimeRoot, executablePath) {
  const [root, resolved] = await Promise.all([realpath(runtimeRoot), realpath(executablePath)]);
  const relative = path.relative(root, resolved);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Bundled CPython executable resolves outside its managed runtime directory.");
  }
  const info = await lstat(resolved);
  if (!info.isFile() || info.isSymbolicLink() || info.size <= 0) {
    throw new Error("Bundled CPython executable target is not a non-empty regular file.");
  }
  return readFile(resolved);
}

function runProcess(executable, args, options, spawnImpl) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(executable, args, { ...options, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout?.on("data", chunk => { stdout += chunk.toString(); });
    child.stderr?.on("data", chunk => { stderr += chunk.toString(); });
    child.once("error", reject);
    child.once("close", (code, signal) => code === 0
      ? resolve({ stdout: stdout.trim(), stderr: stderr.trim() })
      : reject(new Error(`Managed Python command failed (code ${code}, signal ${signal}): ${stderr.trim()}`)));
  });
}

export class PythonRuntimeManager {
  constructor({
    appDataDir = process.env.HTTPRUNNER_HARNESS_DATA_DIR || defaultAppDataDir(),
    platform = process.platform, arch = process.arch, fetchImpl = fetch, spawnImpl = spawn,
    extractImpl, downloadImpl = downloadArtifact, onProgress = () => {},
    bundledRuntimeDir = process.env.HTTPRUNNER_BUNDLED_PYTHON_DIR,
    wheelhouseDir = process.env.HTTPRUNNER_BUNDLED_PYTHON_WHEELHOUSE,
    bundledRuntimeTarget = process.env.HTTPRUNNER_BUNDLED_PYTHON_TARGET,
  } = {}) {
    this.appDataDir = path.resolve(appDataDir);
    this.platform = platform;
    this.arch = arch;
    this.fetchImpl = fetchImpl;
    this.spawnImpl = spawnImpl;
    this.downloadImpl = downloadImpl;
    this.bundledRuntimeDir = bundledRuntimeDir ? path.resolve(bundledRuntimeDir) : null;
    this.wheelhouseDir = wheelhouseDir ? path.resolve(wheelhouseDir) : null;
    this.bundledRuntimeTarget = bundledRuntimeTarget || `${platform}-${arch}`;
    if (this.bundledRuntimeDir && !this.wheelhouseDir) {
      throw new Error("Bundled Python runtime requires a bundled offline wheelhouse; network package installation is disabled.");
    }
    this.extractImpl = extractImpl || (async (archive, destination) => {
      // Extraction occurs only after the immutable artifact's size and SHA-256 are verified.
      await runProcess(platform === "win32" ? "tar.exe" : "tar", ["-xzf", archive, "-C", destination], { cwd: destination }, spawnImpl);
    });
    this.onProgress = onProgress;
    this.initialization = null;
  }

  get runtimeDir() { return path.join(this.appDataDir, "runtime", "python-runtime", "3.11.18"); }
  get venvDir() { return path.join(this.appDataDir, "runtime", "python-venv"); }

  async initialize() {
    if (this.initialization) return this.initialization;
    this.initialization = this.#initializeWithLock().catch(error => { this.initialization = null; throw error; });
    return this.initialization;
  }

  async #initializeWithLock() {
    const parent = path.dirname(this.runtimeDir);
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const release = await acquirePythonInstallLock(path.join(parent, ".python.install.lock"));
    try { return await this.#initialize(); } finally { await release(); }
  }

  async #initialize() {
    const artifact = getPythonRuntimeArtifact(this.platform, this.arch);
    const runtimeParent = path.dirname(this.runtimeDir);
    await mkdir(runtimeParent, { recursive: true, mode: 0o700 });
    // The bundled interpreter is read-only under process.resourcesPath, but
    // every subprocess still uses this app-private directory as its cwd.
    // Create it explicitly on clean installs before the first spawn.
    await mkdir(this.runtimeDir, { recursive: true, mode: 0o700 });
    const selectedRuntimeDir = this.bundledRuntimeDir || this.runtimeDir;
    const paths = resolveManagedPythonPaths(selectedRuntimeDir, this.platform);
    try { await access(paths.executable); }
    catch (error) {
      if (this.bundledRuntimeDir) {
        throw new Error(`Bundled Python runtime is missing or inaccessible at ${paths.executable}; refusing an implicit network download.`, { cause: error });
      }
      const stage = path.join(runtimeParent, `.python-staging-${process.pid}-${crypto.randomUUID()}`);
      const archive = path.join(runtimeParent, `.python-${process.pid}-${crypto.randomUUID()}.tar.gz`);
      try {
        await mkdir(stage, { recursive: false, mode: 0o700 });
        this.onProgress({ phase: "downloading", percent: 0, version: artifact.version });
        await this.downloadImpl(artifact, archive, this.fetchImpl, this.onProgress);
        this.onProgress({ phase: "extracting", percent: 100, version: artifact.version });
        await this.extractImpl(archive, stage);
        const stagedPython = resolveManagedPythonPaths(stage, this.platform);
        await runProcess(stagedPython.executable, ["--version"], { cwd: stage }, this.spawnImpl);
        if (this.platform !== "win32") await chmod(stagedPython.executable, 0o700);
        await rm(this.runtimeDir, { recursive: true, force: true });
        await rename(stage, this.runtimeDir);
      } finally {
        await rm(stage, { recursive: true, force: true });
        await rm(archive, { force: true });
      }
    }

    const installedPaths = resolveManagedPythonPaths(selectedRuntimeDir, this.platform);
    if (this.bundledRuntimeDir) {
      let runtimeMetadata;
      let executableBytes;
      try {
        runtimeMetadata = JSON.parse(await readFile(path.join(this.bundledRuntimeDir, "runtime.json"), "utf8"));
      } catch (error) {
        throw new Error(`Bundled CPython runtime metadata is missing or invalid at ${this.bundledRuntimeDir}.`, { cause: error });
      }
      // CPython distributions may expose python3 as an internal symlink to
      // the versioned executable. Resolve it, but never permit escape from
      // the packaged managed-runtime directory.
      executableBytes = await readBundledExecutable(installedPaths.root, installedPaths.executable);
      if (!runtimeMetadata || typeof runtimeMetadata !== "object" || Array.isArray(runtimeMetadata) ||
          runtimeMetadata.runtime !== "CPython" ||
          runtimeMetadata.version !== artifact.version ||
          runtimeMetadata.target !== this.bundledRuntimeTarget ||
          typeof runtimeMetadata.executableSha256 !== "string" ||
          !/^[a-f0-9]{64}$/i.test(runtimeMetadata.executableSha256)) {
        throw new Error(`Bundled CPython runtime metadata does not match target ${this.bundledRuntimeTarget}.`);
      }
      const executableHash = crypto.createHash("sha256").update(executableBytes).digest("hex");
      if (executableHash !== runtimeMetadata.executableSha256.toLowerCase()) {
        throw new Error("Bundled CPython executable SHA-256 verification failed.");
      }
    }
    if (this.bundledRuntimeDir) {
      let wheels = [];
      let wheelhouseMetadata;
      try {
        const entries = await readdir(this.wheelhouseDir);
        wheels = entries.filter(name => name.toLowerCase().endsWith(".whl")).sort();
        wheelhouseMetadata = JSON.parse(await readFile(path.join(this.wheelhouseDir, "wheelhouse.json"), "utf8"));
      } catch (error) { throw new Error(`Bundled Python wheelhouse is missing or unreadable at ${this.wheelhouseDir}.`, { cause: error }); }
      if (wheels.length === 0) throw new Error("Bundled Python wheelhouse contains no wheels; refusing any network package installation.");
      const expectedTarget = `${this.platform}-${this.arch}`;
      if (wheelhouseMetadata.product !== "httprunner-harness" ||
          wheelhouseMetadata.python !== "3.11.18" ||
          wheelhouseMetadata.target !== expectedTarget ||
          wheelhouseMetadata.package !== `funppy==${FUNPPY_VERSION}` ||
          wheelhouseMetadata.wheelCount !== wheels.length ||
          !Array.isArray(wheelhouseMetadata.wheels) ||
          JSON.stringify([...wheelhouseMetadata.wheels].sort()) !== JSON.stringify(wheels)) {
        throw new Error(`Bundled Python wheelhouse metadata does not match the current target (${expectedTarget}).`);
      }
      if (!wheelhouseMetadata.wheelHashes || typeof wheelhouseMetadata.wheelHashes !== "object" ||
          Array.isArray(wheelhouseMetadata.wheelHashes) ||
          JSON.stringify(Object.keys(wheelhouseMetadata.wheelHashes).sort()) !== JSON.stringify(wheels)) {
        throw new Error(`Bundled Python wheelhouse SHA-256 manifest is incomplete for ${expectedTarget}.`);
      }
      for (const wheel of wheels) {
        const expectedHash = wheelhouseMetadata.wheelHashes[wheel];
        if (typeof expectedHash !== "string" || !/^[a-f0-9]{64}$/.test(expectedHash)) {
          throw new Error(`Bundled Python wheelhouse has an invalid SHA-256 entry for ${wheel}.`);
        }
        const actualHash = crypto.createHash("sha256")
          .update(await readFile(path.join(this.wheelhouseDir, wheel)))
          .digest("hex");
        if (actualHash !== expectedHash) {
          throw new Error(`Bundled Python wheel SHA-256 verification failed for ${wheel}.`);
        }
      }
    }
    const version = await runProcess(installedPaths.executable, ["--version"], { cwd: this.runtimeDir }, this.spawnImpl);
    if (!version.stdout.includes("3.11.18") && !version.stderr.includes("3.11.18")) throw new Error(`Unexpected managed Python version: ${version.stdout || version.stderr}`);

    const venvPython = this.platform === "win32" ? path.join(this.venvDir, "Scripts", "python.exe") : path.join(this.venvDir, "bin", "python");
    try { await access(venvPython); }
    catch {
      const venvStage = `${this.venvDir}.staging-${process.pid}-${crypto.randomUUID()}`;
      try {
        await rm(venvStage, { recursive: true, force: true });
        const env = createManagedPythonEnvironment(process.env, installedPaths, this.platform);
        await runProcess(installedPaths.executable, ["-m", "venv", venvStage], { cwd: this.runtimeDir, env }, this.spawnImpl);
        const stagedVenvPython = this.platform === "win32" ? path.join(venvStage, "Scripts", "python.exe") : path.join(venvStage, "bin", "python");
        const pipArgs = ["-m", "pip", "install", "--disable-pip-version-check", "--no-input"];
        if (this.wheelhouseDir) pipArgs.push("--no-index", "--find-links", this.wheelhouseDir);
        pipArgs.push(`funppy==${FUNPPY_VERSION}`);
        await runProcess(stagedVenvPython, pipArgs, { cwd: selectedRuntimeDir, env }, this.spawnImpl);
        await rm(this.venvDir, { recursive: true, force: true });
        await rename(venvStage, this.venvDir);
        // Refresh launchers that may embed the temporary staging path.
        await runProcess(installedPaths.executable, ["-m", "venv", "--upgrade", this.venvDir], { cwd: this.runtimeDir, env }, this.spawnImpl);
      } finally { await rm(venvStage, { recursive: true, force: true }); }
    }
    // A leftover venv may contain Python but lack funppy after an interrupted install.
    // Verify the exact pinned distribution on every initialization; repair it if incomplete.
    const verifyFunppy = `import importlib.metadata as metadata; assert metadata.version("funppy") == "${FUNPPY_VERSION}"`;
    try {
      await runProcess(venvPython, ["-c", verifyFunppy], { cwd: this.runtimeDir }, this.spawnImpl);
    } catch {
      const env = createManagedPythonEnvironment(process.env, installedPaths, this.platform);
      const repairArgs = ["-m", "pip", "install", "--disable-pip-version-check", "--no-input", "--upgrade"];
      if (this.wheelhouseDir) repairArgs.push("--no-index", "--find-links", this.wheelhouseDir);
      repairArgs.push("funppy==" + FUNPPY_VERSION);
      await runProcess(venvPython, repairArgs, { cwd: selectedRuntimeDir, env }, this.spawnImpl);
      await runProcess(venvPython, ["-c", verifyFunppy], { cwd: this.runtimeDir }, this.spawnImpl);
    }
    this.onProgress({ phase: "ready", percent: 100, version: artifact.version });
    return { version: artifact.version, executable: installedPaths.executable, pythonRoot: installedPaths.root, binDir: installedPaths.binDir, venvDir: this.venvDir, venvPython };
  }

  async status() {
    try { const result = await this.initialize(); return { available: true, managed: true, version: result.version, message: "" }; }
    catch (error) { return { available: false, managed: true, message: error.message }; }
  }
}

function defaultAppDataDir(platform = process.platform, env = process.env, home = os.homedir()) {
  if (platform === "win32") return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, "AppData", "Local"), "HttpRunner Harness");
  if (platform === "darwin") return path.posix.join(home, "Library", "Application Support", "HttpRunner Harness");
  return path.join(env.XDG_DATA_HOME || path.join(home, ".local", "share"), "HttpRunner Harness");
}
