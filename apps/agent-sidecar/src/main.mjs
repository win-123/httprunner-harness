import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { createHarnessApprovalRequestHandler } from "../../../packages/engine-service/src/harness-approval-broker.mjs";

const MAX_FRAME_BYTES = 1024 * 1024;
const validId = value => typeof value === "string" || Number.isSafeInteger(value);
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);

export function createAgentSidecar({
  input = process.stdin,
  output = process.stdout,
  errorOutput = process.stderr,
  sdkLoader = () => import("@deepseek-ai/dsh-sdk-client"),
  runtimeVersion = process.versions.node,
  approvalTimeoutMs = 65_000,
} = {}) {
  let harness;
  let state = "stopped";
  let initialization;
  let closed = false;
  let requestSequence = 0;
  const pendingHostRequests = new Map();

  function writeFrame(frame) {
    const line = JSON.stringify(frame);
    if (Buffer.byteLength(line, "utf8") > MAX_FRAME_BYTES) throw new RangeError("Agent sidecar frame exceeds the maximum size.");
    output.write(line + "\n");
  }

  function logError(error) {
    errorOutput.write("[agent-sidecar] " + (error instanceof Error ? error.message : String(error)) + "\n");
  }

  function notify(method, params = {}) {
    writeFrame({ jsonrpc: "2.0", method, params });
  }

  function requestHost(method, params) {
    const id = "host-" + (++requestSequence);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        const pending = pendingHostRequests.get(id);
        if (!pending) return;
        pendingHostRequests.delete(id);
        pending.reject(new Error("Host approval timed out; request was rejected."));
      }, Math.max(1, Number.isFinite(approvalTimeoutMs) ? approvalTimeoutMs : 65_000));
      pendingHostRequests.set(id, { resolve, reject, timeout });
      try { writeFrame({ jsonrpc: "2.0", id, method, params }); }
      catch (error) {
        clearTimeout(timeout);
        pendingHostRequests.delete(id);
        reject(error);
      }
    });
  }

  async function initialize(params) {
    if (closed) throw new Error("Agent sidecar is closed.");
    if (initialization) return initialization;
    if (harness) return { state, serverInfo: { name: "httprunner-harness-agent-sidecar" } };
    if (!isRecord(params) || typeof params.workspace !== "string" || !params.workspace
      || typeof params.dshHome !== "string" || !params.dshHome
      || typeof params.provider !== "string" || !params.provider
      || typeof params.model !== "string" || !params.model
      || (params.patches !== undefined && (!Array.isArray(params.patches)
        || params.patches.some(item => typeof item !== "string" || !item)))) {
      throw new TypeError("initialize requires workspace, dshHome, provider, model, and optional patch paths.");
    }
    const [major, minor, patch] = String(runtimeVersion).split(".").map(Number);
    if (!(major === 24 && (minor > 22 || minor === 22 && patch >= 3)
      || major >= 26 && (major > 26 || minor > 13 || minor === 13 && patch >= 1))) {
      throw new Error("DeepSeek Harness requires managed Node.js ^24.22.3 or >=26.13.1.");
    }
    state = "starting";
    notify("runtime/state", { state });
    initialization = (async () => {
      try {
        const sdk = await sdkLoader();
        if (closed) throw new Error("Agent sidecar closed during SDK loading.");
        if (typeof sdk.DeepSeekHarness !== "function") throw new Error("The pinned SDK does not export DeepSeekHarness.");
        harness = new sdk.DeepSeekHarness({
          profile: "sdk",
          cwd: params.workspace,
          dshHome: params.dshHome,
          provider: params.provider,
          model: params.model,
          approvalRequests: true,
          ...(params.patches === undefined ? {} : { patches: params.patches }),
        });
        harness.client.start();
        harness.client.onRequest(createHarnessApprovalRequestHandler({
          requestApproval: async approval => {
            const result = await requestHost("approval/request", approval);
            return result?.outcome === "allowed-once" ? true
              : result?.outcome === "cancelled" ? "cancelled" : false;
          },
        }));
        await harness.start();
        if (closed) throw new Error("Agent sidecar closed during runtime initialization.");
        state = "ready";
        notify("runtime/state", { state });
        return { state, serverInfo: { name: "httprunner-harness-agent-sidecar" } };
      } catch (error) {
        state = "failed";
        const failedHarness = harness;
        harness = undefined;
        if (failedHarness) {
          try { await failedHarness.close(); } catch (cleanupError) { logError(cleanupError); }
        }
        notify("runtime/state", { state, error: error.message });
        throw error;
      } finally {
        initialization = undefined;
      }
    })();
    return initialization;
  }

  async function prompt(params) {
    if (state !== "ready" || !harness) throw new Error("Agent runtime is not ready.");
    if (!isRecord(params) || !(typeof params.input === "string" && params.input.trim()
      || Array.isArray(params.input) && params.input.length > 0)
      || (params.sessionId !== undefined && (typeof params.sessionId !== "string" || !params.sessionId))) {
      throw new TypeError("prompt requires non-empty input and an optional sessionId.");
    }
    return harness.run(params.input, {
      ...(params.sessionId === undefined ? {} : { sessionId: params.sessionId }),
      onNotification: notification => notify("session/notification", notification),
    });
  }

  async function close() {
    if (closed && !harness && !initialization) return { state: "closed" };
    closed = true;
    state = "stopping";
    notify("runtime/state", { state });
    for (const [id, pending] of pendingHostRequests) {
      clearTimeout(pending.timeout);
      pending.reject(new Error("Agent sidecar is shutting down."));
      pendingHostRequests.delete(id);
    }
    if (initialization) {
      try { await initialization; } catch {}
    }
    const current = harness;
    if (current) {
      try {
        await current.close();
        harness = undefined;
      } catch (error) {
        state = "failed";
        notify("runtime/state", { state, error: error.message });
        throw error;
      }
    }
    state = "closed";
    notify("runtime/state", { state });
    return { state };
  }

  async function handleFrame(frame) {
    if (!isRecord(frame) || frame.jsonrpc !== "2.0") return;
    if (Object.hasOwn(frame, "method")) {
      if (!validId(frame.id)) return;
      try {
        let result;
        if (frame.method === "initialize") result = await initialize(frame.params);
        else if (frame.method === "prompt") result = await prompt(frame.params);
        else if (frame.method === "close") result = await close();
        else throw Object.assign(new Error("Unsupported sidecar method: " + String(frame.method)), { code: -32601 });
        writeFrame({ jsonrpc: "2.0", id: frame.id, result });
      } catch (error) {
        writeFrame({ jsonrpc: "2.0", id: frame.id, error: { code: error.code ?? -32000, message: error.message } });
      }
      return;
    }
    if (Object.hasOwn(frame, "id") && (Object.hasOwn(frame, "result") || Object.hasOwn(frame, "error"))) {
      const pending = pendingHostRequests.get(frame.id);
      if (!pending) return;
      pendingHostRequests.delete(frame.id);
      clearTimeout(pending.timeout);
      if (frame.error) pending.reject(new Error(typeof frame.error.message === "string" ? frame.error.message : "Host approval failed."));
      else pending.resolve(frame.result);
    }
  }

  const reader = createInterface({ input, crlfDelay: Infinity });
  reader.on("line", line => {
    if (Buffer.byteLength(line, "utf8") > MAX_FRAME_BYTES) { logError(new Error("Ignoring oversized host frame.")); return; }
    let frame;
    try { frame = JSON.parse(line); }
    catch { logError(new Error("Ignoring malformed host JSON-RPC frame.")); return; }
    void handleFrame(frame).catch(logError);
  });
  reader.on("close", () => { if (!closed) void close().catch(logError); });

  return Object.freeze({ handleFrame, close, getState: () => state });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) createAgentSidecar();
