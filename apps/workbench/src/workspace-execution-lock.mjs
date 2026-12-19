import lockfile from "proper-lockfile";
import { realpath, stat } from "node:fs/promises";

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_STALE_MS = 30 * 1000;
const DEFAULT_UPDATE_MS = 10 * 1000;
const RETRY_INTERVAL_MS = 50;

async function isExistingLockDirectory(workspaceRoot) {
  try { return (await stat(workspaceRoot + ".lock")).isDirectory(); }
  catch { return false; }
}

function abortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error("Workspace execution lock acquisition was aborted.");
  error.name = "AbortError";
  error.code = "ABORT_ERR";
  return error;
}

function waitForRetry(ms, signal) {
  if (signal?.aborted) return Promise.reject(abortError(signal));
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const timer = setTimeout(() => { finish(); resolve(); }, ms);
    const onAbort = () => { finish(); reject(abortError(signal)); };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function combineSignals(signals) {
  const active = signals.filter(Boolean);
  if (!active.length) return { signal: undefined, dispose() {} };
  if (active.length === 1) return { signal: active[0], dispose() {} };
  const controller = new AbortController();
  const listeners = new Map();
  const abort = signal => { if (!controller.signal.aborted) controller.abort(signal.reason); };
  for (const signal of active) {
    if (signal.aborted) { abort(signal); break; }
    const listener = () => abort(signal);
    listeners.set(signal, listener);
    signal.addEventListener("abort", listener, { once: true });
  }
  return {
    signal: controller.signal,
    dispose() {
      for (const [signal, listener] of listeners) signal.removeEventListener("abort", listener);
      listeners.clear();
    },
  };
}

export async function acquireWorkspaceExecutionLock(workspaceRoot, {
  signal, timeoutMs = DEFAULT_TIMEOUT_MS, staleMs = DEFAULT_STALE_MS, updateMs = DEFAULT_UPDATE_MS,
} = {}) {
  if (signal?.aborted) throw abortError(signal);
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw new TypeError("Workspace lock timeout must be non-negative.");
  if (!Number.isFinite(staleMs) || staleMs < 2000) throw new TypeError("Workspace lock stale interval must be at least 2000 ms.");
  if (!Number.isFinite(updateMs) || updateMs < 1000 || updateMs * 2 >= staleMs) {
    throw new TypeError("Workspace lock heartbeat must be at least 1000 ms and less than half the stale interval.");
  }

  const canonicalRoot = await realpath(workspaceRoot);
  const deadline = Date.now() + timeoutMs;
  const compromisedController = new AbortController();
  let compromisedError = null;
  let unlock;

  while (!unlock) {
    if (signal?.aborted) throw abortError(signal);
    try {
      unlock = await lockfile.lock(canonicalRoot, {
        realpath: false,
        stale: staleMs,
        update: updateMs,
        retries: { retries: 0 },
        onCompromised(error) {
          compromisedError = error;
          compromisedController.abort(error);
        },
      });
    } catch (error) {
      const lockDirectoryExists = (error?.code === "EPERM" || error?.code === "EACCES")
        && await isExistingLockDirectory(canonicalRoot);
      if (error?.code !== "ELOCKED" && !lockDirectoryExists) throw error;
      if (Date.now() >= deadline) {
        const timeout = new Error("Timed out waiting for another HttpRunner execution in this workspace.");
        timeout.code = "ERR_WORKSPACE_EXECUTION_LOCK_TIMEOUT";
        throw timeout;
      }
      await waitForRetry(Math.min(RETRY_INTERVAL_MS, Math.max(1, deadline - Date.now())), signal);
    }
  }

  if (signal?.aborted) { await unlock(); throw abortError(signal); }
  let released = false;
  const combined = combineSignals([signal, compromisedController.signal]);
  return {
    signal: combined.signal,
    get compromisedError() { return compromisedError; },
    async release() {
      if (released) return;
      released = true;
      try {
        await unlock();
      } catch (error) {
        if (!compromisedError) throw error;
      } finally {
        combined.dispose();
      }
    },
  };
}
