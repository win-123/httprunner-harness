import { spawn } from "node:child_process";

const MAX_OUTPUT_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 180_000;
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;

export function validateDshBundlePackageName(value) {
  return typeof value === "string" && value.length <= 214
    && value === value.trim() && PACKAGE_NAME.test(value);
}

export function runDshPluginRemove({
  nodeExecutable,
  cliEntrypoint,
  target,
  workspace,
  dshHome,
  env = {},
  spawnImpl = spawn,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (typeof nodeExecutable !== "string" || !nodeExecutable) throw new TypeError("Managed Node executable is required.");
  if (typeof cliEntrypoint !== "string" || !cliEntrypoint) throw new TypeError("Trusted DSH CLI entrypoint is required.");
  if (!validateDshBundlePackageName(target)) throw new TypeError("Bundle target must be an exact npm package name without a version or URL.");
  if (typeof workspace !== "string" || !workspace || typeof dshHome !== "string" || !dshHome) {
    throw new TypeError("Workspace and DSH home are required.");
  }
  if (typeof spawnImpl !== "function") throw new TypeError("A process launcher is required.");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600_000) {
    throw new TypeError("DSH CLI timeout must be between 1000 and 600000 milliseconds.");
  }

  return new Promise((resolve, reject) => {
    let child;
    let settled = false;
    let outputBytes = 0;
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try { child?.kill(); } catch {}
      finish(new Error("DSH Bundle removal command timed out."));
    }, timeoutMs);

    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    }

    try {
      child = spawnImpl(nodeExecutable, [
        cliEntrypoint, "plugin", "--profile", "sdk", "remove", target,
      ], {
        cwd: workspace,
        env: { ...process.env, ...env, DSH_HOME: dshHome },
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      finish(error);
      return;
    }
    if (!child || typeof child.once !== "function" || !child.stdout || !child.stderr || typeof child.kill !== "function") {
      finish(new Error("DSH CLI process did not expose the expected pipes."));
      return;
    }
    const collect = (stream, value) => {
      outputBytes += Buffer.byteLength(value, "utf8");
      if (outputBytes > MAX_OUTPUT_BYTES) {
        try { child.kill(); } catch {}
        finish(new Error("DSH CLI output exceeded the 1 MiB safety limit."));
        return;
      }
      if (stream === "stdout") stdout += value;
      else stderr += value;
    };
    child.stdout.on("data", chunk => collect("stdout", chunk.toString("utf8")));
    child.stderr.on("data", chunk => collect("stderr", chunk.toString("utf8")));
    child.once("error", error => finish(error));
    child.once("close", (code, signal) => finish(null, {
      exitCode: Number.isInteger(code) ? code : null,
      signal: signal ?? null,
      stdout,
      stderr,
    }));
  });
}

export function createDshPluginBundleRemover({
  getSupervisor,
  setSupervisor,
  createSupervisor,
  getStartConfig,
  runRemove,
} = {}) {
  if (typeof getSupervisor !== "function" || typeof setSupervisor !== "function"
    || typeof createSupervisor !== "function" || typeof getStartConfig !== "function"
    || typeof runRemove !== "function") {
    throw new TypeError("DSH Bundle remover dependencies are required.");
  }
  let operation;
  async function remove(target) {
    if (!validateDshBundlePackageName(target)) {
      throw new TypeError("Bundle target must be an exact npm package name without a version or URL.");
    }
    if (operation) throw new Error("A DSH Bundle removal is already in progress.");
    const supervisor = getSupervisor();
    if (!supervisor || supervisor.getStatus()?.state !== "ready") {
      throw new Error("The DSH SDK Profile must be running before it can be safely stopped and managed.");
    }
    const config = getStartConfig();
    if (!config || typeof config.workspace !== "string" || typeof config.dshHome !== "string") {
      throw new Error("The active DSH SDK Profile configuration is unavailable.");
    }
    operation = (async () => {
      await supervisor.close();
      setSupervisor(null);
      let command;
      let commandError;
      try { command = await runRemove(target, config); }
      catch (error) { commandError = error; }
      let restart;
      let restartError;
      try {
        const next = createSupervisor();
        setSupervisor(next);
        restart = await next.start(config);
      } catch (error) {
        restartError = error;
        setSupervisor(null);
      }
      if (commandError) {
        const error = new Error("DSH Bundle removal command could not be completed: " + commandError.message);
        error.cause = commandError;
        if (restartError) error.restartError = restartError;
        throw error;
      }
      return {
        target,
        application: command?.exitCode === 0 && !restartError ? "removed-awaiting-verification" : "failed",
        command,
        restart: restartError ? { state: "error", message: restartError.message } : restart ?? { state: "ready" },
      };
    })();
    try { return await operation; }
    finally { operation = undefined; }
  }
  return Object.freeze({ remove });
}
