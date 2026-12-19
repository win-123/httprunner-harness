import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";

const MAX_FRAME_BYTES = 1024 * 1024;
const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000;

function isSupportedNodeVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value);
  if (!match) return false;
  const [major, minor, patch] = match.slice(1).map(Number);
  if (major === 24) return minor > 22 || minor === 22 && patch >= 3;
  return major > 26 || major === 26 && (minor > 13 || minor === 13 && patch >= 1);
}

function validateTimeout(value, label) {
  if (!Number.isSafeInteger(value) || value < 100 || value > 120_000) {
    throw new TypeError(label + " must be between 100 and 120000 milliseconds.");
  }
}

export function createAgentSidecarSupervisor({
  resolveNodeRuntime,
  sidecarEntrypoint,
  spawnImpl = spawn,
  onApprovalRequest = async () => ({ outcome: "rejected" }),
  onNotification = () => {},
  startupTimeoutMs = DEFAULT_STARTUP_TIMEOUT_MS,
  shutdownTimeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
} = {}) {
  if (typeof resolveNodeRuntime !== "function") throw new TypeError("A managed Node runtime resolver is required.");
  if (typeof sidecarEntrypoint !== "string" || !path.isAbsolute(sidecarEntrypoint)) {
    throw new TypeError("Agent sidecar entrypoint must be an absolute trusted path.");
  }
  if (typeof spawnImpl !== "function" || typeof onApprovalRequest !== "function" || typeof onNotification !== "function") {
    throw new TypeError("Invalid Agent sidecar supervisor dependencies.");
  }
  validateTimeout(startupTimeoutMs, "Startup timeout");
  validateTimeout(shutdownTimeoutMs, "Shutdown timeout");

  let child;
  let reader;
  let state = "stopped";
  let startPromise;
  let closePromise;
  let sequence = 0;
  let stdoutBuffer = "";
  const pending = new Map();
  let closeResolve;
  let closeReject;
  let childClosed = Promise.resolve(false);

  function send(frame) {
    if (!child?.stdin || child.stdin.destroyed || !child.stdin.writable) {
      throw new Error("Agent sidecar input pipe is not writable.");
    }
    const line = JSON.stringify(frame);
    if (Buffer.byteLength(line, "utf8") > MAX_FRAME_BYTES) throw new RangeError("Agent sidecar frame exceeds 1 MiB.");
    child.stdin.write(line + "\n");
  }

  function rejectPending(error) {
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    pending.clear();
  }

  function request(method, params, timeoutMs = startupTimeoutMs) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Agent sidecar request timed out: " + method));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try { send({ jsonrpc: "2.0", id, method, params }); }
      catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
  }

  async function handleFrame(frame) {
    if (!frame || typeof frame !== "object" || Array.isArray(frame) || frame.jsonrpc !== "2.0") return;
    if (typeof frame.method === "string") {
      if (frame.method === "approval/request") {
        if (typeof frame.id !== "string" && !Number.isSafeInteger(frame.id)) {
          if (frame.id !== undefined) {
            try { send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }); }
            catch (error) { rejectPending(error); }
          }
          return;
        }
        let result;
        try { result = await onApprovalRequest(frame.params); }
        catch { result = { outcome: "rejected" }; }
        try { send({ jsonrpc: "2.0", id: frame.id, result: result ?? { outcome: "rejected" } }); }
        catch (error) { rejectPending(error); }
      } else if (frame.id === undefined) {
        try { onNotification(frame.method, frame.params); } catch {}
      } else {
        try { send({ jsonrpc: "2.0", id: frame.id, error: { code: -32601, message: "Method not found" } }); }
        catch (error) { rejectPending(error); }
      }
      return;
    }
    if (Object.hasOwn(frame, "id")) {
      const item = pending.get(frame.id);
      if (!item) return;
      pending.delete(frame.id);
      clearTimeout(item.timer);
      if (frame.error) item.reject(new Error(typeof frame.error.message === "string" ? frame.error.message : "Agent sidecar request failed."));
      else item.resolve(frame.result);
    }
  }

  function fail(error) {
    if (state === "closed") return;
    state = "failed";
    rejectPending(error);
    closeReject?.(error);
  }

  function onData(chunk) {
    stdoutBuffer += chunk.toString("utf8");
    if (Buffer.byteLength(stdoutBuffer, "utf8") > MAX_FRAME_BYTES && !stdoutBuffer.includes("\n")) {
      fail(new Error("Agent sidecar emitted an oversized JSON-RPC frame."));
      try { child?.kill(); } catch {}
      return;
    }
    for (;;) {
      const newline = stdoutBuffer.indexOf("\n");
      if (newline < 0) break;
      const line = stdoutBuffer.slice(0, newline);
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (!line) continue;
      if (Buffer.byteLength(line, "utf8") > MAX_FRAME_BYTES) {
        fail(new Error("Agent sidecar emitted an oversized JSON-RPC frame."));
        try { child?.kill(); } catch {}
        return;
      }
      let frame;
      try { frame = JSON.parse(line); }
      catch {
        fail(new Error("Agent sidecar emitted malformed JSON-RPC."));
        try { child?.kill(); } catch {}
        return;
      }
      void handleFrame(frame);
    }
  }

  function waitForClose(timeoutMs) {
    let timer;
    return Promise.race([
      childClosed,
      new Promise(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); }),
    ]).finally(() => clearTimeout(timer));
  }

  async function start(config) {
    if (state === "ready") return { state };
    if (startPromise) return startPromise;
    if (state === "closing" || state === "closed") throw new Error("Agent sidecar supervisor is closed.");
    if (!config || typeof config.workspace !== "string" || !path.isAbsolute(config.workspace)
      || typeof config.dshHome !== "string" || !path.isAbsolute(config.dshHome)
      || typeof config.provider !== "string" || !config.provider
      || typeof config.model !== "string" || !config.model) {
      throw new TypeError("Agent sidecar startup requires absolute workspace and dshHome paths, provider, and model.");
    }
    state = "starting";
    startPromise = (async () => {
      try {
        const runtime = await resolveNodeRuntime();
        if (state !== "starting") throw new Error("Agent sidecar startup was cancelled.");
        if (!runtime || typeof runtime.executable !== "string" || !path.isAbsolute(runtime.executable)) {
          throw new Error("Managed Node runtime did not provide an absolute executable path.");
        }
        if (typeof runtime.version !== "string" || !isSupportedNodeVersion(runtime.version)) {
          throw new Error("Managed Node runtime version is not supported by the Agent SDK.");
        }
        child = spawnImpl(runtime.executable, [sidecarEntrypoint], {
          cwd: config.workspace,
          env: { ...process.env, ...(config.env || {}), DSH_HOME: config.dshHome },
          shell: false,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
        if (!child?.stdin || !child?.stdout || typeof child.once !== "function" || typeof child.kill !== "function") {
          throw new Error("Managed Node runtime did not create the required sidecar pipes.");
        }
        childClosed = new Promise((resolve, reject) => {
          closeResolve = resolve;
          closeReject = reject;
          child.once("error", error => fail(error));
          child.once("close", (code, signal) => {
            reader?.close();
            const error = code === 0 ? null : new Error("Agent sidecar exited unexpectedly (" + String(code) + ", " + String(signal) + ").");
            state = error ? "failed" : "closed";
            rejectPending(error || new Error("Agent sidecar exited."));
            closeResolve?.(true);
            if (error) closeReject?.(error);
          });
        });
        reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
        reader.on("line", line => {
          if (Buffer.byteLength(line, "utf8") > MAX_FRAME_BYTES) {
            fail(new Error("Agent sidecar emitted an oversized JSON-RPC frame."));
            try { child.kill(); } catch {}
            return;
          }
          let frame;
          try { frame = JSON.parse(line); }
          catch {
            fail(new Error("Agent sidecar emitted malformed JSON-RPC."));
            try { child.kill(); } catch {}
            return;
          }
          void handleFrame(frame);
        });
        child.stderr?.on("data", chunk => {
          // Keep stderr drained; diagnostics are intentionally not forwarded to the renderer.
          onNotification("runtime/log", { message: chunk.toString("utf8").slice(0, 4096) });
        });
        if (child.pid === undefined) await new Promise((resolve, reject) => {
          child.once("spawn", resolve);
          child.once("error", reject);
        });
        const result = await request("initialize", {
          workspace: config.workspace,
          dshHome: config.dshHome,
          provider: config.provider,
          model: config.model,
          ...(config.patches === undefined ? {} : { patches: config.patches }),
        });
        if (state !== "starting") throw new Error("Agent sidecar startup was cancelled during initialization.");
        if (result?.state !== "ready") throw new Error("Agent sidecar did not report ready after initialization.");
        state = "ready";
        return { state, serverInfo: result.serverInfo ?? null };
      } catch (error) {
        if (state !== "closing" && state !== "closed") state = "failed";
        rejectPending(error);
        if (state !== "closing" && state !== "closed") {
          try { child?.kill(); } catch {}
        }
        throw error;
      } finally {
        startPromise = null;
      }
    })();
    return startPromise;
  }

  async function prompt(input, sessionId) {
    if (state !== "ready") throw new Error("Agent sidecar is not ready.");
    if (!(typeof input === "string" && input.trim() || Array.isArray(input) && input.length)) {
      throw new TypeError("Agent prompt input must not be empty.");
    }
    return request("prompt", { input, ...(sessionId ? { sessionId } : {}) }, 120_000);
  }

  async function close() {
    if (closePromise) return closePromise;
    if (!child) { state = "closed"; return { state }; }
    state = "closing";
    closePromise = (async () => {
      try {
        if (child.exitCode === null && child.signalCode === null && state === "closing") {
          try { await request("close", {}, shutdownTimeoutMs); } catch {}
          try { child.stdin.end(); } catch {}
          if (!await waitForClose(shutdownTimeoutMs)) {
            try { child.kill("SIGTERM"); } catch {}
            if (!await waitForClose(shutdownTimeoutMs)) {
              try { child.kill("SIGKILL"); } catch {}
              if (!await waitForClose(shutdownTimeoutMs)) throw new Error("Agent sidecar did not confirm process exit.");
            }
          }
        }
        state = "closed";
        return { state };
      } finally {
        rejectPending(new Error("Agent sidecar supervisor closed."));
      }
    })();
    return closePromise;
  }

  return Object.freeze({ start, prompt, close, getStatus: () => ({ state, pid: child?.pid ?? null }) });
}
