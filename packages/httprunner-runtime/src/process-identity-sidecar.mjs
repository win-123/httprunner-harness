import { spawn } from "node:child_process";
import path from "node:path";

const MAX_RESPONSE_BYTES = 4096;
const DEFAULT_TIMEOUT_MS = 1500;
const RESULT_STATES = new Set(["ALIVE_MATCH", "DEAD", "UNKNOWN"]);

function unknown(reason) {
  return { status: "UNKNOWN", reason };
}

function validateRequest({ pid, expectedStartIdentity }) {
  if (!Number.isSafeInteger(pid) || pid < 1) {
    throw new TypeError("Process identity query requires a positive safe-integer PID.");
  }
  if (typeof expectedStartIdentity !== "string" ||
      expectedStartIdentity.length < 1 || expectedStartIdentity.length > 256 ||
      /[\r\n\0]/.test(expectedStartIdentity)) {
    throw new TypeError("Process start identity must be a non-empty bounded string.");
  }
}

/**
 * Query a bundled native process-identity helper.
 * helperPath must come from trusted application packaging code.
 */
export function queryProcessIdentityWithSidecar({
  helperPath,
  pid,
  expectedStartIdentity,
  platform = process.platform,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  spawnImpl = spawn,
}) {
  validateRequest({ pid, expectedStartIdentity });
  if (typeof helperPath !== "string" || !path.isAbsolute(helperPath)) {
    throw new TypeError("Native helper path must be an absolute trusted path.");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 10000) {
    throw new TypeError("Native helper timeout must be between 50 and 10000 ms.");
  }
  if (platform !== "win32" && platform !== "darwin") {
    return Promise.resolve(unknown("unsupported-platform"));
  }

  return new Promise(resolve => {
    let child;
    let settled = false;
    let stdout = Buffer.alloc(0);
    let timer;

    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const stop = () => {
      try { child?.kill(); } catch {}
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

    if (!child?.stdout || !child?.stdin || typeof child.once !== "function") {
      stop();
      finish(unknown("invalid-helper-process"));
      return;
    }

    child.stdout.on("data", chunk => {
      if (settled) return;
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (stdout.length + bytes.length > MAX_RESPONSE_BYTES) {
        stop();
        finish(unknown("response-too-large"));
        return;
      }
      stdout = Buffer.concat([stdout, bytes]);
    });

    child.once("error", () => finish(unknown("helper-execution-failed")));
    child.once("close", code => {
      if (settled) return;
      if (code !== 0) {
        finish(unknown("helper-exited-with-error"));
        return;
      }
      try {
        const response = JSON.parse(stdout.toString("utf8"));
        if (!response || response.protocolVersion !== 1 ||
            !RESULT_STATES.has(response.status) ||
            Object.keys(response).some(key => !["protocolVersion", "status"].includes(key))) {
          finish(unknown("invalid-helper-response"));
          return;
        }
        finish({ status: response.status, reason: "native-helper-result" });
      } catch {
        finish(unknown("invalid-helper-response"));
      }
    });

    timer = setTimeout(() => {
      stop();
      finish(unknown("helper-timeout"));
    }, timeoutMs);

    try {
      child.stdin.end(JSON.stringify({
        protocolVersion: 1,
        operation: "query-process-identity",
        platform,
        pid,
        expectedStartIdentity,
      }));
    } catch {
      stop();
      finish(unknown("helper-request-failed"));
    }
  });
}
