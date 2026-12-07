export const HTTPRUNNER_COMMANDS = Object.freeze([
  { name: "build", category: "project", execution: "oneshot", description: "Build HttpRunner project assets." },
  { name: "convert", category: "conversion", execution: "oneshot", description: "Convert supported testcase formats." },
  { name: "pytest", category: "testing", execution: "oneshot", description: "Run HttpRunner through the pytest integration." },
  { name: "report", category: "reporting", execution: "oneshot", description: "Generate a report from execution data." },
  { name: "run", category: "testing", execution: "oneshot", description: "Run API and supported automation testcases." },
  { name: "scaffold", category: "project", execution: "oneshot", description: "Generate HttpRunner project scaffolding." },
  { name: "wiki", category: "documentation", execution: "oneshot", description: "Use HttpRunner documentation commands." },
  { name: "server", category: "service", execution: "managed-service", description: "Requires managed service lifecycle support." },
  { name: "mcp-host", category: "mcp", execution: "managed-service", description: "Requires validated transport and lifecycle integration." },
  { name: "mcp-server", category: "mcp", execution: "managed-service", description: "Requires validated transport and lifecycle integration." },
  { name: "ios", category: "mobile", execution: "platform-pending", description: "Native prerequisites and permissions are not yet integrated." },
  { name: "android", category: "mobile", execution: "platform-pending", description: "Native prerequisites and permissions are not yet integrated." },
]);
const ONE_SHOT_COMMANDS = new Set(["build", "convert", "pytest", "report", "run", "scaffold", "wiki"]);
export function listHttpRunnerCommands() { return HTTPRUNNER_COMMANDS.map(command => ({ ...command, available: ONE_SHOT_COMMANDS.has(command.name) })); }
export class HttpRunnerEngineService {
  constructor({ runtimeManager, defaultTimeoutMs = 30 * 60 * 1000 } = {}) {
    if (!runtimeManager || typeof runtimeManager.spawnHrp !== "function") throw new TypeError("A managed HttpRunner runtime manager is required.");
    this.runtimeManager = runtimeManager; this.defaultTimeoutMs = defaultTimeoutMs;
  }
  async executeCommand(command, args = [], options = {}) {
    if (!ONE_SHOT_COMMANDS.has(command)) {
      const entry = HTTPRUNNER_COMMANDS.find(item => item.name === command);
      if (!entry) throw new Error("Unknown HttpRunner command: " + command);
      throw new Error("HttpRunner command \"" + command + "\" is not available through one-shot execution (" + entry.execution + ").");
    }
    if (!Array.isArray(args) || args.length > 128 || args.some(value => typeof value !== "string" || value.includes("\0") || value.length > 8192)) throw new TypeError("HttpRunner command arguments must be an array of at most 128 safe strings.");
    return this.execute([command, ...args], options);
  }
  async execute(args, { cwd, signal, timeoutMs = this.defaultTimeoutMs, onOutput = () => {}, onState = () => {} } = {}) {
    if (!Array.isArray(args) || args.length === 0 || args.some(value => typeof value !== "string" || value.includes("\0"))) throw new TypeError("HttpRunner command arguments must be a non-empty string array.");
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1) throw new RangeError("timeoutMs must be a positive finite number.");
    if (signal?.aborted) return { status: "cancelled", exitCode: null, signal: null };
    const child = await this.runtimeManager.spawnHrp(args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let settled = false, timedOut = false, abortListener, timer;
    return await new Promise((resolve, reject) => {
      const cleanup = () => { if (timer) clearTimeout(timer); if (signal && abortListener) signal.removeEventListener("abort", abortListener); };
      const finish = result => { if (settled) return; settled = true; cleanup(); resolve(result); };
      const fail = error => { if (settled) return; settled = true; cleanup(); reject(error); };
      const stop = () => { if (!child.killed) child.kill(); };
      onState({ status: "running", pid: child.pid ?? null });
      for (const [stream, source] of [["stdout", child.stdout], ["stderr", child.stderr]]) source?.on("data", chunk => onOutput({ stream, text: chunk.toString("utf8") }));
      child.once("error", fail);
      child.once("close", (code, childSignal) => { const status = timedOut ? "timed_out" : signal?.aborted ? "cancelled" : code === 0 ? "succeeded" : "failed"; finish({ status, exitCode: code, signal: childSignal }); });
      abortListener = stop; signal?.addEventListener("abort", abortListener, { once: true }); if (signal?.aborted) stop();
      timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    });
  }
}
