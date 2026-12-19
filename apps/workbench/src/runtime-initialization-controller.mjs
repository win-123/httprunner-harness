export function createRuntimeInitializationController(manager, { onError = error => console.error("[HttpRunner runtime] initialization failed:", error.message) } = {}) {
  let started = false;
  let initializationPromise = null;
  let initializationError = null;
  const activePhases = new Set(["checking", "manifest", "download", "downloading", "verifying", "installing"]);

  function start() {
    if (started) return false;
    started = true;
    initializationError = null;
    initializationPromise = manager.initialize().catch(error => {
      initializationError = error?.message || String(error);
      onError(error);
    });
    return true;
  }

  function retry() {
    const snapshot = manager.getSnapshot();
    if (activePhases.has(snapshot.phase)) {
      return { statusCode: 409, accepted: false, status: snapshot, error: "HttpRunner runtime initialization is already in progress." };
    }
    if (snapshot.phase === "ready") return { statusCode: 200, accepted: false, status: snapshot };
    if (started && snapshot.phase === "idle") {
      return { statusCode: 409, accepted: false, status: snapshot, error: "HttpRunner runtime initialization is already being scheduled." };
    }
    started = false;
    initializationError = null;
    start();
    return { statusCode: 202, accepted: true, status: manager.getSnapshot() };
  }

  function getSnapshot() {
    const snapshot = manager.getSnapshot();
    return initializationError ? { ...snapshot, message: initializationError } : snapshot;
  }

  return {
    start,
    retry,
    getSnapshot,
    get promise() { return initializationPromise; },
    get error() { return initializationError; },
  };
}
