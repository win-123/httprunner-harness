export class HttpRunnerEngineService {
  constructor({ runtimeManager, defaultTimeoutMs = 30 * 60 * 1000 } = {}) {
    if (!runtimeManager || typeof runtimeManager.spawnHrp !== "function") {
      throw new TypeError("A managed HttpRunner runtime manager is required.");
    }
    this.runtimeManager = runtimeManager;
    this.defaultTimeoutMs = defaultTimeoutMs;
  }

  async execute(args, {
    cwd,
    signal,
    timeoutMs = this.defaultTimeoutMs,
    onOutput = () => {},
    onState = () => {},
  } = {}) {
    if (!Array.isArray(args) || args.length === 0 || args.some(value => typeof value !== "string" || value.includes("\0"))) {
      throw new TypeError("HttpRunner command arguments must be a non-empty string array.");
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1) throw new RangeError("timeoutMs must be a positive finite number.");
    if (signal?.aborted) return { status: "cancelled", exitCode: null, signal: null };

    const child = await this.runtimeManager.spawnHrp(args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let settled = false;
    let timedOut = false;
    let abortListener;
    let timer;

    return await new Promise((resolve, reject) => {
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (signal && abortListener) signal.removeEventListener("abort", abortListener);
      };
      const finish = result => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      };
      const fail = error => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const stop = () => {
        if (!child.killed) child.kill();
      };

      onState({ status: "running", pid: child.pid ?? null });
      for (const [stream, source] of [["stdout", child.stdout], ["stderr", child.stderr]]) {
        source?.on("data", chunk => onOutput({ stream, text: chunk.toString("utf8") }));
      }
      child.once("error", fail);
      child.once("close", (code, childSignal) => {
        const status = timedOut ? "timed_out" : signal?.aborted ? "cancelled" : code === 0 ? "succeeded" : "failed";
        finish({ status, exitCode: code, signal: childSignal });
      });
      abortListener = stop;
      signal?.addEventListener("abort", abortListener, { once: true });
      if (signal?.aborted) stop();
      timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, timeoutMs);
    });
  }
}
