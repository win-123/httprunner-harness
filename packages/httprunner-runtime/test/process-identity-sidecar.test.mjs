import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import path from "node:path";
import { queryProcessIdentityWithSidecar } from "../src/process-identity-sidecar.mjs";

function fakeChild(onRequest) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.killCalls = 0;
  child.kill = () => { child.killCalls++; };
  if (onRequest) child.stdin.on("finish", () => onRequest(child));
  return child;
}

function response(child, value, code = 0) {
  child.stdout.end(typeof value === "string" ? value : JSON.stringify(value), () => {
    child.emit("close", code, null);
  });
}

const base = {
  helperPath: path.join(path.sep, "trusted", "resources", "process-identity-helper"),
  pid: 4321,
  expectedStartIdentity: "win-filetime:133700000000000000",
  platform: "win32",
};

test("invokes the bundled helper without a shell and accepts ALIVE_MATCH", async () => {
  let observed;
  const result = await queryProcessIdentityWithSidecar({
    ...base,
    spawnImpl: (executable, args, options) => {
      observed = { executable, args, options };
      const child = fakeChild(c => setImmediate(() => response(c, { protocolVersion: 1, status: "ALIVE_MATCH" })));
      return child;
    },
  });
  assert.deepEqual(result, { status: "ALIVE_MATCH", reason: "native-helper-result" });
  assert.equal(observed.executable, base.helperPath);
  assert.deepEqual(observed.args, []);
  assert.equal(observed.options.shell, false);
  assert.deepEqual(observed.options.env, {});
  assert.deepEqual(observed.options.stdio, ["pipe", "pipe", "ignore"]);
});

test("accepts DEAD and UNKNOWN only from a valid versioned response", async () => {
  for (const status of ["DEAD", "UNKNOWN"]) {
    const result = await queryProcessIdentityWithSidecar({
      ...base,
      spawnImpl: () => {
        const child = fakeChild(c => setImmediate(() => response(c, { protocolVersion: 1, status })));
        return child;
      },
    });
    assert.equal(result.status, status);
  }
});

test("fails closed for malformed, extended, or oversized helper responses", async () => {
  const values = [
    "{not-json",
    JSON.stringify({ protocolVersion: 2, status: "DEAD" }),
    JSON.stringify({ protocolVersion: 1, status: "DEAD", pid: 4321 }),
    JSON.stringify({ protocolVersion: 1, status: "MAYBE" }),
    "x".repeat(4097),
  ];
  for (const value of values) {
    let childRef;
    const result = await queryProcessIdentityWithSidecar({
      ...base,
      spawnImpl: () => {
        childRef = fakeChild(c => setImmediate(() => response(c, value)));
        return childRef;
      },
    });
    assert.equal(result.status, "UNKNOWN");
    assert.ok(result.reason.startsWith("invalid-helper-response") || result.reason === "response-too-large");
    if (result.reason === "response-too-large") assert.ok(childRef.killCalls > 0);
  }
});

test("maps spawn errors and nonzero exits to UNKNOWN", async () => {
  const spawnError = await queryProcessIdentityWithSidecar({
    ...base,
    spawnImpl: () => { throw new Error("not found"); },
  });
  assert.equal(spawnError.status, "UNKNOWN");
  assert.equal(spawnError.reason, "helper-spawn-failed");

  const exitError = await queryProcessIdentityWithSidecar({
    ...base,
    spawnImpl: () => {
      const child = fakeChild(c => setImmediate(() => response(c, "", 9)));
      return child;
    },
  });
  assert.equal(exitError.status, "UNKNOWN");
  assert.equal(exitError.reason, "helper-exited-with-error");
});

test("times out a hung helper and returns UNKNOWN", async () => {
  let child;
  const result = await queryProcessIdentityWithSidecar({
    ...base,
    timeoutMs: 50,
    spawnImpl: () => {
      child = fakeChild();
      return child;
    },
  });
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.reason, "helper-timeout");
  assert.ok(child.killCalls > 0);
});

test("rejects invalid requests and unsupported platforms", async () => {
  assert.throws(() => queryProcessIdentityWithSidecar({ ...base, pid: 0 }), /positive safe-integer PID/);
  assert.throws(() => queryProcessIdentityWithSidecar({ ...base, expectedStartIdentity: "bad\nidentity" }), /start identity/);
  assert.throws(() => queryProcessIdentityWithSidecar({ ...base, helperPath: "relative-helper" }), /absolute trusted path/);
  assert.throws(() => queryProcessIdentityWithSidecar({ ...base, timeoutMs: 1 }), /timeout/);
  const result = await queryProcessIdentityWithSidecar({ ...base, platform: "linux", spawnImpl: () => assert.fail("must not spawn") });
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.reason, "unsupported-platform");
});
