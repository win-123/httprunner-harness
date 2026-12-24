import path from "node:path";
import { spawn } from "node:child_process";
import { lstat } from "node:fs/promises";
const VERSION_OUTPUT_LIMIT = 128;
export async function verifyManagedNodeExecutable({ executablePath, expectedVersion, spawnImpl = spawn, timeoutMs = 10_000, verifyExecution = true }) {
  if (typeof executablePath !== "string" || !path.isAbsolute(executablePath)) throw new Error("Managed Node executable path must be absolute.");
  if (typeof expectedVersion !== "string" || !/^\d+\.\d+\.\d+$/.test(expectedVersion)) throw new Error("Managed Node executable expected version is invalid.");
  if (typeof spawnImpl !== "function" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) throw new Error("Managed Node executable verification options are invalid.");
  if (typeof verifyExecution !== "boolean") throw new Error("Managed Node executable verification mode is invalid.");
  const info = await lstat(executablePath);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Managed Node executable must be a regular file, not a link.");
  if (!verifyExecution) {
    return { executablePath, version: expectedVersion, verified: true, executionVerified: false, verificationMode: "signed-artifact" };
  }
  return await new Promise((resolve, reject) => {
    let child, output = "", settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (child) { child.stdout?.off("data", onStdout); child.off("error", onError); child.off("close", onClose); }
      error ? reject(error) : resolve(result);
    };
    const onStdout = chunk => {
      output += chunk.toString("utf8");
      if (Buffer.byteLength(output, "utf8") > VERSION_OUTPUT_LIMIT) {
        try { child.kill("SIGKILL"); } catch {}
        finish(new Error("Managed Node executable returned excessive version output."));
      }
    };
    const onError = error => finish(new Error("Managed Node executable could not be started: " + error.message));
    const onClose = (code, signal) => {
      if (code !== 0) return finish(new Error("Managed Node executable version check failed (exit " + code + (signal ? ", " + signal : "") + ")."));
      const actual = output.trim();
      if (actual !== "v" + expectedVersion) return finish(new Error("Managed Node executable version mismatch: expected v" + expectedVersion + ", received " + (actual || "no version output") + "."));
      finish(null, { executablePath, version: expectedVersion, verified: true, executionVerified: true, verificationMode: "executed-version" });
    };
    const timer = setTimeout(() => { try { child?.kill("SIGKILL"); } catch {} finish(new Error("Managed Node executable version check timed out.")); }, timeoutMs);
    try {
      child = spawnImpl(executablePath, ["--version"], { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
      if (!child?.stdout || typeof child.on !== "function") return finish(new Error("Managed Node executable process could not be monitored."));
      child.stdout.on("data", onStdout); child.once("error", onError); child.once("close", onClose);
    } catch (error) { finish(new Error("Managed Node executable could not be started: " + error.message)); }
  });
}
