export function createApplicationServiceLifecycle({
  runtimeController,
  mcpService,
  onError = error => console.error("[HttpRunner services] initialization failed:", error.message),
} = {}) {
  if (!runtimeController || typeof runtimeController.start !== "function"
    || typeof runtimeController.getSnapshot !== "function") {
    throw new TypeError("A runtime initialization controller is required.");
  }
  if (!mcpService || typeof mcpService.start !== "function" || typeof mcpService.stop !== "function") {
    throw new TypeError("An MCP service is required.");
  }

  let startupPromise = null;
  let startupError = null;
  let stopRequested = false;

  function getStatus() {
    return {
      state: stopRequested ? "stopping" : startupError ? "failed"
        : mcpService.getStatus().state === "ready" ? "ready"
          : startupPromise ? "starting" : "idle",
      runtime: runtimeController.getSnapshot(),
      mcp: mcpService.getStatus(),
      error: startupError,
    };
  }

  function start() {
    if (startupPromise) return startupPromise;
    if (stopRequested) return Promise.resolve(getStatus());
    startupError = null;
    runtimeController.start();
    const runtimePromise = runtimeController.promise || Promise.resolve();
    const operation = Promise.resolve(runtimePromise).then(async () => {
      if (stopRequested) return getStatus();
      const runtime = runtimeController.getSnapshot();
      if (runtime.phase !== "ready") {
        throw new Error(runtime.message || runtime.error || "HttpRunner runtime is not ready; MCP startup was skipped.");
      }
      return mcpService.start();
    }).then(() => getStatus()).catch(error => {
      startupError = error?.message || String(error);
      onError(error);
      return getStatus();
    }).finally(() => {
      if (startupPromise === operation) startupPromise = null;
    });
    startupPromise = operation;
    return operation;
  }

  async function retry() {
    if (startupPromise) return { accepted: false, status: getStatus(), error: "Application services are already initializing." };
    if (stopRequested) return { accepted: false, status: getStatus(), error: "Application services are shutting down." };
    startupError = null;
    const runtime = runtimeController.getSnapshot();
    if (runtime.phase !== "ready") {
      const result = runtimeController.retry();
      if (!result.accepted && result.status?.phase !== "ready") {
        return { accepted: false, status: getStatus(), error: result.error || "Runtime retry was not accepted." };
      }
    }
    const status = await start();
    return { accepted: status.state === "ready", status, ...(status.error ? { error: status.error } : {}) };
  }

  async function stop() {
    stopRequested = true;
    if (startupPromise) await startupPromise;
    return mcpService.stop();
  }

  return { start, retry, stop, getStatus, get promise() { return startupPromise; } };
}
