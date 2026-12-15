import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import path from "node:path";
import { spawn } from "node:child_process";
import { queryProcessIdentityWithSidecar, captureProcessIdentityWithSidecar } from "../src/process-identity-sidecar.mjs";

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
  assert.equal(result.reason, "helper-timeout-termination-unconfirmed");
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

test("captures a platform-specific process start identity from a versioned helper response", async () => {
  for (const [platform, startIdentity] of [
    ["win32", "win-filetime:133700000000000000"],
    ["darwin", "darwin-proc:1760000000:123456"],
  ]) {
    let observedRequest;
    const result = await captureProcessIdentityWithSidecar({
      ...base,
      platform,
      spawnImpl: () => {
        const child = fakeChild();
        const originalEnd = child.stdin.end.bind(child.stdin);
        child.stdin.end = data => {
          observedRequest = JSON.parse(data);
          originalEnd();
          setImmediate(() => response(child, { protocolVersion: 1, status: "CAPTURED", startIdentity }));
          return child.stdin;
        };
        return child;
      },
    });
    assert.deepEqual(result, { status: "CAPTURED", startIdentity, reason: "native-helper-result" });
    assert.equal(observedRequest.operation, "capture-process-identity");
    assert.equal(observedRequest.platform, platform);
    assert.equal(observedRequest.pid, base.pid);
    assert.equal(observedRequest.expectedStartIdentity, undefined);
  }
});

test("rejects malformed captured identities and unexpected response fields", async () => {
  for (const responseValue of [
    { protocolVersion: 1, status: "CAPTURED", startIdentity: "not-an-os-identity" },
    { protocolVersion: 1, status: "CAPTURED", startIdentity: "win-filetime:1", extra: true },
    { protocolVersion: 2, status: "CAPTURED", startIdentity: "win-filetime:1" },
    { protocolVersion: 1, status: "ALIVE_MATCH", startIdentity: "win-filetime:1" },
  ]) {
    const result = await captureProcessIdentityWithSidecar({
      ...base,
      spawnImpl: () => fakeChild(child => setImmediate(() => response(child, responseValue))),
    });
    assert.equal(result.status, "UNKNOWN");
    assert.equal(result.reason, "invalid-helper-response");
  }
});

test("maps stdin and stdout pipe errors to UNKNOWN without unhandled errors", async () => {
  for (const [streamName, expectedReason] of [
    ["stdin", "helper-request-failed-termination-unconfirmed"],
    ["stdout", "helper-output-failed-termination-unconfirmed"],
  ]) {
    let child;
    const result = await queryProcessIdentityWithSidecar({
      ...base,
      spawnImpl: () => {
        child = fakeChild();
        setImmediate(() => child[streamName].emit("error", new Error("simulated pipe failure")));
        return child;
      },
    });
    assert.equal(result.status, "UNKNOWN");
    assert.equal(result.reason, expectedReason);
    assert.ok(child.killCalls > 0);
  }
});

test("returns UNKNOWN for malformed child stream interfaces", async () => {
  for (const child of [
    { stdin: {}, stdout: new PassThrough(), once() {}, kill() {} },
    { stdin: new PassThrough(), stdout: {}, once() {}, kill() {} },
    { stdin: new PassThrough(), stdout: new PassThrough(), once() {}, kill: "not-callable" },
  ]) {
    const result = await queryProcessIdentityWithSidecar({
      ...base,
      spawnImpl: () => child,
    });
    assert.equal(result.status, "UNKNOWN");
    assert.equal(result.reason, "invalid-helper-process");
  }
});

test("preserves timeout result when kill synchronously emits close", async () => {
  let child;
  const result = await queryProcessIdentityWithSidecar({
    ...base,
    timeoutMs: 50,
    spawnImpl: () => {
      child = fakeChild();
      child.kill = () => {
        child.killCalls++;
        child.emit("close", null, null);
      };
      return child;
    },
  });
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.reason, "helper-timeout");
  assert.equal(child.killCalls, 1);
});

test("waits for the helper close event after requesting termination", async () => {
  let child;
  let closeObserved = false;
  const result = await queryProcessIdentityWithSidecar({
    ...base,
    timeoutMs: 50,
    spawnImpl: () => {
      child = fakeChild();
      child.kill = () => {
        child.killCalls++;
        setTimeout(() => {
          closeObserved = true;
          child.emit("close", null, null);
        }, 30);
      };
      return child;
    },
  });
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.reason, "helper-timeout");
  assert.equal(closeObserved, true);
  assert.equal(child.killCalls, 1);
});


test("confirms termination of a real operating-system helper subprocess", async () => {
  let child;
  let closeObserved = false;
  const startedAt = Date.now();
  const result = await queryProcessIdentityWithSidecar({
    ...base,
    helperPath: process.execPath,
    timeoutMs: 100,
    spawnImpl: (_helperPath, _args, options) => {
      child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], options);
      const originalKill = child.kill.bind(child);
      child.kill = (...args) => originalKill(...args);
      child.once("close", () => { closeObserved = true; });
      return child;
    },
  });
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.reason, "helper-timeout");
  assert.equal(closeObserved, true);
  assert.ok(Date.now() - startedAt < 2000, "termination should be confirmed before the grace timeout");
  assert.ok(child.exitCode !== null || child.signalCode !== null);
});


test("waits for close after a child process error", async () => {
  let child;
  let closeObserved = false;
  const result = await queryProcessIdentityWithSidecar({
    ...base,
    spawnImpl: () => {
      child = fakeChild();
      child.kill = () => {
        child.killCalls++;
        setImmediate(() => {
          closeObserved = true;
          child.emit("close", null, null);
        });
      };
      setImmediate(() => child.emit("error", new Error("simulated child process error")));
      return child;
    },
  });
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.reason, "helper-execution-failed");
  assert.equal(closeObserved, true);
  assert.equal(child.killCalls, 1);
});

test("marks child process errors unconfirmed when close is never observed", async () => {
  let child;
  const result = await queryProcessIdentityWithSidecar({
    ...base,
    spawnImpl: () => {
      child = fakeChild();
      setImmediate(() => child.emit("error", new Error("simulated child process error")));
      return child;
    },
  });
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.reason, "helper-execution-failed-termination-unconfirmed");
  assert.equal(child.killCalls, 1);
});


test("keeps the first termination cause when pipe failures race", async () => {
  let child;
  const result = await queryProcessIdentityWithSidecar({
    ...base,
    spawnImpl: () => {
      child = fakeChild();
      setImmediate(() => {
        child.stdout.emit("error", new Error("first pipe failure"));
        child.stdin.emit("error", new Error("second pipe failure"));
        child.emit("close", null, null);
      });
      return child;
    },
  });
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.reason, "helper-output-failed");
  assert.equal(child.killCalls, 1);
});

test("does not replace a confirmed close result with a later error event", async () => {
  let child;
  const result = await queryProcessIdentityWithSidecar({
    ...base,
    spawnImpl: () => {
      child = fakeChild();
      setImmediate(() => {
        child.emit("close", 7, null);
        child.emit("error", new Error("late child error"));
      });
      return child;
    },
  });
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.reason, "helper-exited-with-error");
  assert.equal(child.killCalls, 0);
});


test("ignores helper stdout arriving after termination has started", async () => {
  let child;
  const result = await queryProcessIdentityWithSidecar({
    ...base,
    timeoutMs: 50,
    spawnImpl: () => {
      child = fakeChild();
      child.kill = () => {
        child.killCalls++;
        setImmediate(() => {
          child.stdout.write(JSON.stringify({ protocolVersion: 1, status: "ALIVE_MATCH" }));
          child.emit("close", null, null);
        });
      };
      return child;
    },
  });
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.reason, "helper-timeout");
  assert.equal(child.killCalls, 1);
});


test("handles a real operating-system spawn failure through the close path", async () => {
  let child;
  let closeObserved = false;
  const missingExecutable = path.join(path.dirname(process.execPath), `__missing_process_identity_helper_${process.pid}__`);
  const result = await queryProcessIdentityWithSidecar({
    ...base,
    spawnImpl: (_helperPath, _args, options) => {
      child = spawn(missingExecutable, [], options);
      child.once("close", () => { closeObserved = true; });
      return child;
    },
  });
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.reason, "helper-execution-failed");
  assert.equal(closeObserved, true);
});

test("returns UNKNOWN when the helper spawn function throws synchronously", async () => {
  const result = await queryProcessIdentityWithSidecar({
    ...base,
    spawnImpl: () => {
      throw new Error("simulated synchronous spawn failure");
    },
  });
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.reason, "helper-spawn-failed");
});

test("keeps termination unconfirmed when killing the helper throws", async () => {
  let child;
  const result = await queryProcessIdentityWithSidecar({
    ...base,
    timeoutMs: 50,
    spawnImpl: () => {
      child = fakeChild();
      child.kill = () => {
        child.killCalls++;
        throw new Error("simulated kill failure");
      };
      return child;
    },
  });
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.reason, "helper-timeout-termination-unconfirmed");
  assert.equal(child.killCalls, 1);
});
