import assert from "node:assert/strict";
import test from "node:test";
import { createRuntimeInitializationController } from "./runtime-initialization-controller.mjs";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function manager() {
  let phase = "idle";
  let calls = 0;
  const gates = [];
  return {
    get calls() { return calls; },
    getSnapshot() { return { phase, message: phase === "error" ? "runtime unavailable" : null }; },
    initialize() {
      calls += 1;
      phase = "checking";
      const gate = gates.shift();
      return (gate?.promise ?? Promise.resolve()).then(() => {
        phase = "ready";
        return { version: "5.0.0" };
      }, error => {
        phase = "error";
        throw error;
      });
    },
    defer(gate) { gates.push(gate); },
    fail(error) {
      const gate = deferred();
      gates.push(gate);
      const promise = gate.promise;
      gate.reject(error);
      return promise;
    },
  };
}

test("coalesces repeated first-launch initialization into one managed runtime install", async () => {
  const runtime = manager();
  const gate = deferred();
  runtime.defer(gate);
  const controller = createRuntimeInitializationController(runtime, { onError: () => {} });

  assert.equal(controller.start(), true);
  const first = controller.promise;
  assert.equal(controller.start(), false);
  assert.equal(controller.promise, first);
  assert.equal(runtime.calls, 1);
  assert.equal(runtime.getSnapshot().phase, "checking");

  gate.resolve();
  await first;
  assert.equal(controller.getSnapshot().phase, "ready");
});

test("reports runtime initialization failures and permits an explicit retry", async () => {
  const runtime = manager();
  const failures = [];
  const controller = createRuntimeInitializationController(runtime, {
    onError: error => failures.push(error.message),
  });
  const firstError = new Error("runtime download interrupted");
  runtime.defer({ promise: Promise.reject(firstError) });

  assert.equal(controller.start(), true);
  await controller.promise;
  assert.equal(controller.error, firstError.message);
  assert.equal(controller.getSnapshot().message, firstError.message);
  assert.deepEqual(failures, [firstError.message]);
  assert.equal(runtime.getSnapshot().phase, "error");

  const retry = controller.retry();
  assert.equal(retry.statusCode, 202);
  assert.equal(retry.accepted, true);
  await controller.promise;
  assert.equal(runtime.calls, 2);
  assert.equal(controller.getSnapshot().phase, "ready");
  assert.equal(controller.error, null);
});

test("rejects retries while initialization is active and treats a ready runtime as complete", async () => {
  const runtime = manager();
  const gate = deferred();
  runtime.defer(gate);
  const controller = createRuntimeInitializationController(runtime, { onError: () => {} });

  controller.start();
  const active = controller.retry();
  assert.equal(active.statusCode, 409);
  assert.equal(active.accepted, false);
  gate.resolve();
  await controller.promise;

  const ready = controller.retry();
  assert.equal(ready.statusCode, 200);
  assert.equal(ready.accepted, false);
  assert.equal(runtime.calls, 1);
});
