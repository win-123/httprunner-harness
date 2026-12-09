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
  let startupGeneration = 0;
  let mcpStopPromise = null;

  function getStatus() {
    const runtime = runtimeController.getSnapshot();
    const mcp = mcpService.getStatus();
    const state = stopRequested ? "stopping"
      : mcp.state === "ready" ? "ready"
        : mcp.state === "restarting" ? "restarting"
          : startupError || mcp.state === "failed" ? "failed"
            : mcp.state === "starting" || startupPromise ? "starting" : "idle";
    return {
      state,
      runtime,
      mcp,
      error: mcp.state === "ready" ? null : startupError || mcp.error || null,
    };
  }

  function start() {
    if (mcpStopPromise) return mcpStopPromise.then(() => start());
    if (startupPromise) return startupPromise;
    if (stopRequested) return Promise.resolve(getStatus());
    startupError = null;
    const generation = startupGeneration;
    runtimeController.start();
    const runtimePromise = runtimeController.promise || Promise.resolve();
    const operation = Promise.resolve(runtimePromise).then(async () => {
      if (stopRequested || generation !== startupGeneration) return getStatus();
      const runtime = runtimeController.getSnapshot();
      if (runtime.phase !== "ready") {
        throw new Error(runtime.message || runtime.error || "HttpRunner runtime is not ready; MCP startup was skipped.");
      }
      return mcpService.start();
    }).then(() => {
      startupError = null;
      return getStatus();
    }).catch(error => {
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
    if (mcpStopPromise) return { accepted: false, status: getStatus(), error: "MCP is stopping; retry after it has stopped." };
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

  function stopMcp() {
    startupGeneration += 1;
    if (mcpStopPromise) return mcpStopPromise;
    const operation = (async () => {
      if (startupPromise) await startupPromise;
      return mcpService.stop();
    })();
    mcpStopPromise = operation.finally(() => {
      if (mcpStopPromise === tracked) mcpStopPromise = null;
    });
    const tracked = mcpStopPromise;
    return tracked;
  }

  async function stop() {
    stopRequested = true;
    startupGeneration += 1;
    if (startupPromise) await startupPromise;
    if (mcpStopPromise) return mcpStopPromise;
    return mcpService.stop();
  }

  return { start, retry, stopMcp, stop, getStatus, get promise() { return startupPromise; } };
}
