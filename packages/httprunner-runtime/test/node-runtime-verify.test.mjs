import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import process from "node:process";
import { verifyManagedNodeExecutable } from "../src/node-runtime-verify.mjs";
function fakeChild({ output = "", code = 0, signal = null, neverClose = false } = {}) {
  const child = new EventEmitter(); child.stdout = new PassThrough();
  child.kill = () => { if (!neverClose) queueMicrotask(() => child.emit("close", null, "SIGKILL")); return true; };
  queueMicrotask(() => { if (output) child.stdout.write(output); if (!neverClose) child.emit("close", code, signal); });
  return child;
}
test("verifies the real Node executable version without a shell", async () => {
  const result = await verifyManagedNodeExecutable({ executablePath: process.execPath, expectedVersion: process.version.slice(1) });
  assert.equal(result.verified, true); assert.equal(result.version, process.version.slice(1));
});
test("rejects a mismatched executable version", async () => {
  await assert.rejects(verifyManagedNodeExecutable({ executablePath: process.execPath, expectedVersion: "99.99.99" }), /version mismatch/);
});
test("rejects a process that exits unsuccessfully", async () => {
  await assert.rejects(verifyManagedNodeExecutable({ executablePath: process.execPath, expectedVersion: process.version.slice(1), spawnImpl: () => fakeChild({ output: "v" + process.version.slice(1) + "\n", code: 2 }) }), /version check failed/);
});
test("kills a process that does not finish before the timeout", async () => {
  let killed = false; const child = new EventEmitter(); child.stdout = new PassThrough(); child.kill = () => { killed = true; return true; };
  await assert.rejects(verifyManagedNodeExecutable({ executablePath: process.execPath, expectedVersion: process.version.slice(1), spawnImpl: () => child, timeoutMs: 20 }), /timed out/);
  assert.equal(killed, true);
});
test("rejects a non-absolute executable path", async () => {
  await assert.rejects(verifyManagedNodeExecutable({ executablePath: "node", expectedVersion: process.version.slice(1) }), /must be absolute/);
});

test("verifies signed cross-architecture Node files without executing them on the build host", async () => {
  const result = await verifyManagedNodeExecutable({
    executablePath: process.execPath,
    expectedVersion: process.version.slice(1),
    verifyExecution: false,
    spawnImpl: () => { throw new Error("cross-architecture executable must not be spawned"); },
  });
  assert.equal(result.verified, true);
  assert.equal(result.executionVerified, false);
  assert.equal(result.verificationMode, "signed-artifact");
});
