import { spawn } from "node:child_process";
import { access, mkdir, readFile } from "node:fs/promises";
import path from "node:path";

export const MANAGED_PNPM_VERSION = "11.29.1";
const PROCESS_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 64 * 1024;

async function resolveNpmCli(nodeExecutable, platform) {
  const nodeDirectory = path.dirname(nodeExecutable);
  const candidates = platform === "win32"
    ? [
        path.join(nodeDirectory, "node_modules", "npm", "bin", "npm-cli.js"),
        path.join(nodeDirectory, "lib", "node_modules", "npm", "bin", "npm-cli.js"),
      ]
    : [
        path.resolve(nodeDirectory, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
        path.join(nodeDirectory, "node_modules", "npm", "bin", "npm-cli.js"),
      ];
  for (const candidate of candidates) {
    try { await access(candidate); return candidate; } catch {}
  }
  throw new Error("The managed Node.js runtime does not include its npm CLI; plugin package management cannot be initialized.");
}

function runNodeScript({ spawnImpl, nodeExecutable, scriptPath, args, cwd, env, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(nodeExecutable, [scriptPath, ...args], {
      cwd, env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
    if (!child || !child.stdout || !child.stderr || typeof child.once !== "function") {
      reject(new Error("Managed package-manager bootstrap did not create process output pipes."));
      return;
    }
    let output = "";
    let settled = false;
    const append = chunk => {
      output += chunk.toString("utf8");
      if (Buffer.byteLength(output, "utf8") > MAX_OUTPUT_BYTES) output = output.slice(-MAX_OUTPUT_BYTES);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGTERM"); } catch {}
      reject(new Error("Managed pnpm bootstrap timed out after " + timeoutMs + " ms."));
    }, timeoutMs);
    child.once("error", error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve(output.trim());
      else reject(new Error("Managed pnpm bootstrap failed (" + String(code) + ", " + String(signal) + "): " + output.trim().slice(-4000)));
    });
  });
}

function createBootstrapEnvironment(environment, npmCache) {
  const result = {};
  for (const [key, value] of Object.entries(environment || {})) {
    if (/token|password|secret|api[_-]?key|private[_-]?key|credential/i.test(key)) continue;
    result[key] = value;
  }
  result.npm_config_cache = npmCache;
  result.npm_config_audit = "false";
  result.npm_config_fund = "false";
  return result;
}

async function resolvePnpmExecutable(packageRoot) {
  const manifestPath = path.join(packageRoot, "package.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (manifest.version !== MANAGED_PNPM_VERSION) {
    const error = new Error("Managed pnpm version mismatch: expected " + MANAGED_PNPM_VERSION + ", received " + String(manifest.version));
    error.code = "PNPM_VERSION_MISMATCH";
    throw error;
  }
  const bin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.pnpm;
  if (typeof bin !== "string" || !bin.trim()) {
    const error = new Error("Managed pnpm package does not declare its pnpm executable.");
    error.code = "PNPM_INVALID_MANIFEST";
    throw error;
  }
  const executable = path.resolve(packageRoot, bin);
  const relative = path.relative(packageRoot, executable);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    const error = new Error("Managed pnpm executable resolves outside its package directory.");
    error.code = "PNPM_INVALID_MANIFEST";
    throw error;
  }
  await access(executable);
  return executable;
}

/** Installs a pinned pnpm into app-owned data using the app-managed Node/npm runtime. */
export async function prepareManagedPnpm({
  nodeExecutable,
  appDataDir,
  platform = process.platform,
  spawnImpl = spawn,
  timeoutMs = PROCESS_TIMEOUT_MS,
} = {}) {
  if (typeof nodeExecutable !== "string" || !path.isAbsolute(nodeExecutable)) throw new TypeError("Managed Node executable must be an absolute path.");
  if (typeof appDataDir !== "string" || !path.isAbsolute(appDataDir)) throw new TypeError("Application data directory must be an absolute path.");
  if (typeof spawnImpl !== "function") throw new TypeError("A process spawn implementation is required.");
  const installRoot = path.join(appDataDir, "agent-tools");
  const packageRoot = path.join(installRoot, "node_modules", "pnpm");
  const npmCache = path.join(installRoot, "npm-cache");
  const bootstrapEnv = createBootstrapEnvironment(process.env, npmCache);
  const binDirectory = path.join(installRoot, "node_modules", ".bin");
  await mkdir(installRoot, { recursive: true });

  let executable;
  try {
    executable = await resolvePnpmExecutable(packageRoot);
    const version = await runNodeScript({ spawnImpl, nodeExecutable, scriptPath: executable, args: ["--version"], cwd: installRoot, env: bootstrapEnv, timeoutMs });
    await access(binDirectory);
    if (version !== MANAGED_PNPM_VERSION) throw new Error("Managed pnpm executable reported an unexpected version: " + version);
  } catch (error) {
    if (error.code && !["ENOENT", "PNPM_VERSION_MISMATCH"].includes(error.code)) throw error;
    const npmCli = await resolveNpmCli(nodeExecutable, platform);
    await runNodeScript({
      spawnImpl, nodeExecutable, scriptPath: npmCli,
      args: [
        "install", "--prefix", installRoot, "--no-save", "--package-lock=false",
        "--ignore-scripts", "--no-audit", "--no-fund", "--no-progress",
        "--cache", npmCache, "pnpm@" + MANAGED_PNPM_VERSION,
      ],
      cwd: installRoot, env: bootstrapEnv, timeoutMs,
    });
    executable = await resolvePnpmExecutable(packageRoot);
    const version = await runNodeScript({
      spawnImpl, nodeExecutable, scriptPath: executable, args: ["--version"],
      cwd: installRoot, env: bootstrapEnv, timeoutMs,
    });
    await access(binDirectory);
    if (version !== MANAGED_PNPM_VERSION) throw new Error("Managed pnpm reported an unexpected version: " + version);
  }

  return Object.freeze({
    version: MANAGED_PNPM_VERSION,
    executable,
    binDirectory,
    installRoot,
  });
}

/** Return only the PATH variable to merge into a child environment. */
export function createManagedToolPathEnvironment(environment, directories) {
  if (!environment || typeof environment !== "object" || !Array.isArray(directories)) {
    throw new TypeError("Environment and managed tool directories are required.");
  }
  const key = Object.keys(environment).find(name => name.toLowerCase() === "path") || "PATH";
  const existing = typeof environment[key] === "string" ? environment[key].split(path.delimiter).filter(Boolean) : [];
  const entries = directories.filter(item => typeof item === "string" && path.isAbsolute(item));
  const merged = [...new Set([...entries, ...existing])];
  return { [key]: merged.join(path.delimiter) };
}
