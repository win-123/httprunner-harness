import { spawn } from "node:child_process";
import path from "node:path";

const MAX_RESPONSE_BYTES = 4096;
const DEFAULT_TIMEOUT_MS = 1500;
const TERMINATION_GRACE_MS = 500;
const RESULT_STATES = new Set(["ALIVE_MATCH", "DEAD", "UNKNOWN"]);

function unknown(reason) {
  return { status: "UNKNOWN", reason };
}

function validateCommon({ helperPath, pid, platform, timeoutMs }) {
  if (!Number.isSafeInteger(pid) || pid < 1) {
    throw new TypeError("Process identity operation requires a positive safe-integer PID.");
  }
  if (typeof helperPath !== "string" || !path.isAbsolute(helperPath)) {
    throw new TypeError("Native helper path must be an absolute trusted path.");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 10000) {
    throw new TypeError("Native helper timeout must be between 50 and 10000 ms.");
  }
  if (platform !== "win32" && platform !== "darwin") {
    return false;
  }
  return true;
}

function runHelper({ helperPath, request, platform, timeoutMs, spawnImpl }) {
  if (platform !== "win32" && platform !== "darwin") {
    return Promise.resolve(unknown("unsupported-platform"));
  }
  return new Promise(resolve => {
    let child;
    let settled = false;
    let stdout = Buffer.alloc(0);
    let timer;
    let terminationTimer;
    let terminationReason;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(terminationTimer);
      resolve(result);
    };
    const stop = () => { try { child?.kill(); } catch {} };
    const terminate = reason => {
      if (settled || terminationReason) return;
      terminationReason = reason;
      clearTimeout(timer);
      terminationTimer = setTimeout(() => {
        finish(unknown(`${reason}-termination-unconfirmed`));
      }, TERMINATION_GRACE_MS);
      stop();
    };
    try {
      child = spawnImpl(helperPath, [], {
        cwd: path.dirname(helperPath),
        env: {},
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch {
      finish(unknown("helper-spawn-failed"));
      return;
    }
    if (!child?.stdout || typeof child.stdout.on !== "function" ||
        !child?.stdin || typeof child.stdin.once !== "function" ||
        typeof child.stdin.end !== "function" || typeof child.once !== "function" ||
        typeof child.kill !== "function") {
      stop();
      finish(unknown("invalid-helper-process"));
      return;
    }
    child.stdout.on("data", chunk => {
      if (settled || terminationReason) return;
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (stdout.length + bytes.length > MAX_RESPONSE_BYTES) {
        terminate("response-too-large");
        return;
      }
      stdout = Buffer.concat([stdout, bytes]);
    });
    child.once("error", () => {
      // A ChildProcess error can occur after a process was created. Request
      // termination and wait for close instead of assuming the child is gone.
      terminate("helper-execution-failed");
    });
    // Pipe failures are distinct from process exit failures. Observe both so
    // an EPIPE/read error cannot become an unhandled EventEmitter error.
    child.stdin.once("error", () => {
      terminate("helper-request-failed");
    });
    child.stdout.once("error", () => {
      terminate("helper-output-failed");
    });
    child.once("close", code => {
      if (settled) return;
      if (terminationReason) {
        finish(unknown(terminationReason));
        return;
      }
      if (code !== 0) {
        finish(unknown("helper-exited-with-error"));
        return;
      }
      try {
        const response = JSON.parse(stdout.toString("utf8"));
        finish(request.validateResponse(response));
      } catch {
        finish(unknown("invalid-helper-response"));
      }
    });
    timer = setTimeout(() => {
      terminate("helper-timeout");
    }, timeoutMs);
    try {
      child.stdin.end(JSON.stringify(request.body));
    } catch {
      terminate("helper-request-failed");
    }
  });
}

/**
 * Compare a PID's current kernel start identity with a previously captured identity.
 * UNKNOWN is deliberately fail-closed and must never authorize lease cleanup.
 */
export function queryProcessIdentityWithSidecar({
  helperPath, pid, expectedStartIdentity, platform = process.platform,
  timeoutMs = DEFAULT_TIMEOUT_MS, spawnImpl = spawn,
}) {
  if (typeof expectedStartIdentity !== "string" ||
      expectedStartIdentity.length < 1 || expectedStartIdentity.length > 256 ||
      /[\\r\\n\\0]/.test(expectedStartIdentity)) {
    throw new TypeError("Process start identity must be a non-empty bounded string.");
  }
  if (!validateCommon({ helperPath, pid, platform, timeoutMs })) {
    return Promise.resolve(unknown("unsupported-platform"));
  }
  return runHelper({
    helperPath, platform, timeoutMs, spawnImpl,
    body: { protocolVersion: 1, operation: "query-process-identity", platform, pid, expectedStartIdentity },
    validateResponse(response) {
      if (!response || response.protocolVersion !== 1 ||
          !RESULT_STATES.has(response.status) ||
          Object.keys(response).some(key => !["protocolVersion", "status"].includes(key))) {
        return unknown("invalid-helper-response");
      }
      return { status: response.status, reason: "native-helper-result" };
    },
  });
}

/**
 * Capture the kernel-reported start identity for a PID.
 * The native helper must return CAPTURED plus a platform-specific identity token.
 */
export function captureProcessIdentityWithSidecar({
  helperPath, pid, platform = process.platform,
  timeoutMs = DEFAULT_TIMEOUT_MS, spawnImpl = spawn,
}) {
  if (!validateCommon({ helperPath, pid, platform, timeoutMs })) {
    return Promise.resolve(unknown("unsupported-platform"));
  }
  return runHelper({
    helperPath, platform, timeoutMs, spawnImpl,
    body: { protocolVersion: 1, operation: "capture-process-identity", platform, pid },
    validateResponse(response) {
      const validIdentity = platform === "win32"
        ? typeof response?.startIdentity === "string" && /^win-filetime:[0-9]{1,20}$/.test(response.startIdentity)
        : typeof response?.startIdentity === "string" && /^darwin-proc:[0-9]{1,20}:[0-9]{1,6}$/.test(response.startIdentity);
      if (!response || response.protocolVersion !== 1 || response.status !== "CAPTURED" ||
          !validIdentity ||
          Object.keys(response).some(key => !["protocolVersion", "status", "startIdentity"].includes(key))) {
        return unknown("invalid-helper-response");
      }
      return { status: "CAPTURED", startIdentity: response.startIdentity, reason: "native-helper-result" };
    },
  });
}
