import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { access, readFile, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";

const TOOL_SPECS = Object.freeze({
  python: { binaries: ["python", "python3", "python.exe"] },
  go: { binaries: ["go", "go.exe"] },
});

function targetName(platform, arch) {
  const normalizedArch = arch === "x64" ? "x64" : arch;
  return `${platform}-${normalizedArch}`;
}

function parseChecksums(text) {
  const entries = new Map();
  for (const line of text.split(/\\r?\\n/)) {
    if (!line.trim()) continue;
    const match = line.trim().match(/^([a-f0-9]{64})\\s+\\*?(.+)$/i);
    if (!match) throw new Error("Invalid toolchain SHA256SUMS entry.");
    entries.set(match[2].trim(), match[1].toLowerCase());
  }
  return entries;
}

export async function resolveManagedTool(name, {
  resourcesPath,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const spec = TOOL_SPECS[name];
  if (!spec) throw new Error(`Unsupported managed tool: ${name}`);
  if (typeof resourcesPath !== "string" || !resourcesPath) {
    throw new Error("Application resources path is required to resolve managed toolchains.");
  }

  const root = path.join(resourcesPath, "toolchains", targetName(platform, arch), name);
  try {
    const rootReal = await realpath(root);
    const manifestPath = path.join(rootReal, "toolchain.json");
    const checksumsPath = path.join(rootReal, "SHA256SUMS");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const checksums = parseChecksums(await readFile(checksumsPath, "utf8"));
    if (manifest.schemaVersion !== 1 || manifest.tool !== name ||
        manifest.platform !== platform || manifest.arch !== arch ||
        typeof manifest.version !== "string" || !manifest.version.trim() ||
        typeof manifest.binary !== "string" || manifest.binary.includes("\\\\") ||
        path.posix.isAbsolute(manifest.binary) || manifest.binary.split("/").some(part => !part || part === "." || part === "..") ||
        !spec.binaries.includes(path.posix.basename(manifest.binary))) return null;

    const executable = path.join(rootReal, ...manifest.binary.split("/"));
    const executableReal = await realpath(executable);
    if (!executableReal.startsWith(rootReal + path.sep)) return null;
    await access(executableReal, platform === "win32" ? undefined : constants.X_OK);
    const expectedHash = checksums.get(manifest.binary);
    if (!/^[a-f0-9]{64}$/.test(expectedHash || "")) return null;
    const actualHash = createHash("sha256").update(await readFile(executableReal)).digest("hex");
    if (actualHash !== expectedHash) return null;

    return {
      name,
      version: manifest.version,
      executable: executableReal,
      root: rootReal,
      binDir: path.dirname(executableReal),
      manifest,
    };
  } catch {
    return null;
  }
}

export function createManagedToolchainEnv(toolchains, {
  baseEnv = process.env,
  cacheRoot,
} = {}) {
  const entries = Array.isArray(toolchains) ? toolchains : [];
  const paths = [];
  for (const toolchain of entries) {
    if (!toolchain || typeof toolchain.executable !== "string" ||
        typeof toolchain.binDir !== "string") {
      throw new Error("Invalid managed toolchain descriptor.");
    }
    paths.push(toolchain.binDir);
  }
  const env = { ...baseEnv, PATH: [...paths, baseEnv.PATH || ""].filter(Boolean).join(path.delimiter) };
  const go = entries.find(item => item.name === "go");
  if (go) {
    if (!cacheRoot) throw new Error("An isolated cache root is required when using the managed Go SDK.");
    env.GOROOT = go.root;
    env.GOPATH = path.join(cacheRoot, "go");
    env.GOMODCACHE = path.join(env.GOPATH, "pkg", "mod");
    env.GOCACHE = path.join(cacheRoot, "go-build");
  }
  return env;
}

export function runManagedCommand(executable, args, {
  cwd,
  env = process.env,
  timeoutMs = 120000,
  maxOutputBytes = 256 * 1024,
  signal,
} = {}) {
  if (typeof executable !== "string" || !executable || !Array.isArray(args) ||
      args.some(arg => typeof arg !== "string")) {
    return Promise.reject(new Error("Managed command requires an executable and string arguments."));
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 ||
      !Number.isFinite(maxOutputBytes) || maxOutputBytes < 1024) {
    return Promise.reject(new Error("Invalid managed command limits."));
  }
  if (signal?.aborted) return Promise.reject(new Error("Managed command cancelled."));
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let outputBytes = 0;
    let settled = false;
    let timedOut = false;
    let outputExceeded = false;
    const child = spawn(executable, args, {
      cwd, env, shell: false, windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve(result);
    };
    const onAbort = () => child.kill();
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    const append = (stream, chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > maxOutputBytes) {
        outputExceeded = true;
        child.kill();
        return;
      }
      if (stream === "stdout") stdout += chunk.toString("utf8");
      else stderr += chunk.toString("utf8");
    };
    child.stdout.on("data", chunk => append("stdout", chunk));
    child.stderr.on("data", chunk => append("stderr", chunk));
    child.once("error", error => finish(error));
    child.once("close", (code, childSignal) => {
      if (signal?.aborted) return finish(new Error("Managed command cancelled."));
      if (timedOut) return finish(new Error(`Managed command timed out after ${timeoutMs} ms.`));
      if (outputExceeded) return finish(new Error(`Managed command exceeded the ${maxOutputBytes}-byte output limit.`));
      if (code !== 0) return finish(new Error(`Managed command failed (exit ${code ?? childSignal}): ${stderr || stdout}`));
      finish(null, { code, stdout, stderr });
    });
  });
}

export function managedToolchainCachePath(userDataPath) {
  if (typeof userDataPath !== "string" || !userDataPath) {
    throw new Error("Application user-data path is required for the toolchain cache.");
  }
  return path.join(userDataPath, "toolchain-cache");
}
