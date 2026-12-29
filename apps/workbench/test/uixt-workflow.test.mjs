import test from "node:test";
import assert from "node:assert/strict";
import { createUixtWorkflowManager, validateUixtWorkflow } from "../src/uixt-workflow.mjs";
import { createDeviceOperationQueue } from "../src/device-operation-queue.mjs";

const step = (id, serial = "device-1") => ({ id, toolName: "tap", arguments: { x: 1 }, device: { platform: "android", serial } });
const tick = () => new Promise(resolve => setImmediate(resolve));

test("validates bounded workflow definitions and unique step IDs", () => {
  assert.equal(validateUixtWorkflow({ steps: [step("a")] }).valid, true);
  assert.equal(validateUixtWorkflow({ steps: [] }).valid, false);
  assert.equal(validateUixtWorkflow({ steps: [step("a"), step("a")] }).valid, false);
  assert.equal(validateUixtWorkflow({ steps: [step("a", "")] }).valid, false);
  assert.equal(validateUixtWorkflow({ steps: [{ ...step("a"), id: "step 1" }] }).valid, false);
  assert.equal(validateUixtWorkflow({ steps: Array.from({ length: 101 }, (_, i) => step(String(i))) }).valid, false);
});

test("executes steps sequentially and stops after first failure", async () => {
  const calls = [];
  const manager = createUixtWorkflowManager({ executeStep: async current => {
    calls.push(current.id);
    if (current.id === "b") throw new Error("device rejected action");
    return { ok: true };
  } });
  const created = await manager.start({ steps: [step("a"), step("b"), step("c")] });
  const result = await manager.wait(created.id);
  assert.deepEqual(calls, ["a", "b"]);
  assert.equal(result.status, "failed");
  assert.deepEqual(result.steps.map(item => item.status), ["succeeded", "failed", "pending"]);
});

test("resume retries only the failed step and continues remaining steps", async () => {
  let fail = true;
  const calls = [];
  const manager = createUixtWorkflowManager({ executeStep: async current => {
    calls.push(current.id);
    if (current.id === "b" && fail) { fail = false; throw new Error("temporary failure"); }
    return { ok: true };
  } });
  const created = await manager.start({ steps: [step("a"), step("b"), step("c")] });
  await manager.wait(created.id);
  await manager.resume(created.id);
  const result = await manager.wait(created.id);
  assert.deepEqual(calls, ["a", "b", "b", "c"]);
  assert.equal(result.status, "succeeded");
});

test("pause prevents subsequent steps until resume", async () => {
  let releaseFirst;
  const calls = [];
  const manager = createUixtWorkflowManager({ executeStep: async current => {
    calls.push(current.id);
    if (current.id === "a") await new Promise(resolve => { releaseFirst = resolve; });
  } });
  const created = await manager.start({ steps: [step("a"), step("b")] });
  await tick();
  await manager.pause(created.id);
  releaseFirst();
  await tick();
  assert.deepEqual(calls, ["a"]);
  assert.equal(manager.get(created.id).status, "paused");
  await manager.resume(created.id);
  const result = await manager.wait(created.id);
  assert.deepEqual(calls, ["a", "b"]);
  assert.equal(result.status, "succeeded");
});

test("cancel during a running step waits for it and prevents later steps", async () => {
  let releaseFirst;
  const calls = [];
  const manager = createUixtWorkflowManager({ executeStep: async current => {
    calls.push(current.id);
    if (current.id === "a") await new Promise(resolve => { releaseFirst = resolve; });
  } });
  const created = await manager.start({ steps: [step("a"), step("b")] });
  await tick();
  await manager.cancel(created.id);
  releaseFirst();
  const result = await manager.wait(created.id);
  assert.deepEqual(calls, ["a"]);
  assert.equal(result.status, "cancelled");
  assert.equal(result.steps[0].status, "succeeded");
  assert.equal(result.steps[1].status, "pending");
});

test("different devices run concurrently within the global cap and same device is isolated", async () => {
  let active = 0, peak = 0;
  const gates = [];
  const manager = createUixtWorkflowManager({ maxConcurrentDevices: 2, executeStep: async current => {
    active += 1; peak = Math.max(peak, active);
    await new Promise(resolve => gates.push(resolve));
    active -= 1;
    return { serial: current.device.serial };
  } });
  const first = await manager.start({ steps: [step("a", "same")] });
  const second = await manager.start({ steps: [step("b", "same")] });
  const third = await manager.start({ steps: [step("c", "other")] });
  await tick();
  assert.equal(peak, 2);
  assert.equal(gates.length, 2);
  gates.splice(0).forEach(resolve => resolve());
  await tick();
  while (gates.length) gates.splice(0).forEach(resolve => resolve());
  await Promise.all([manager.wait(first.id), manager.wait(second.id), manager.wait(third.id)]);
  assert.equal(peak, 2);
});

test("persists state transitions and exposes capacity", async () => {
  const snapshots = [];
  const manager = createUixtWorkflowManager({ executeStep: async () => "ok", persist: async value => snapshots.push(value.status) });
  const created = await manager.start({ steps: [step("a")] });
  const result = await manager.wait(created.id);
  assert.ok(snapshots.includes("running"));
  assert.equal(result.steps[0].status, "succeeded");
  assert.deepEqual(manager.getCapacity(), { activeDeviceOperations: 0, maxConcurrentDevices: 2, queuedDeviceOperations: 0 });
});

test("uncertain device outcomes require explicit verification before retry", async () => {
  let attempts = 0;
  const manager = createUixtWorkflowManager({ executeStep: async () => {
    attempts += 1;
    const error = new Error("connection lost during action");
    error.uixtOutcomeAssessment = { requiresVerification: true, outcomeStatus: "verification_required" };
    throw error;
  } });
  const created = await manager.start({ steps: [step("a")] });
  const result = await manager.wait(created.id);
  assert.equal(result.status, "verification_required");
  assert.equal(result.steps[0].status, "verification_required");
  assert.equal(await manager.resume(created.id), null);
  assert.equal(attempts, 1);
  const verified = await manager.verifyStep(created.id, "a", "confirmed_not_applied", "Device checked; action did not happen.");
  assert.equal(verified.status, "running");
  const retried = await manager.wait(created.id);
  assert.equal(attempts, 2);
  assert.equal(retried.status, "verification_required");
});

test("confirmed successful uncertain step is not replayed", async () => {
  let calls = 0;
  const manager = createUixtWorkflowManager({ executeStep: async () => {
    calls += 1;
    const error = new Error("transport ended before result");
    error.uixtOutcomeAssessment = { requiresVerification: true };
    throw error;
  } });
  const created = await manager.start({ steps: [step("a"), step("b")] });
  await manager.wait(created.id);
  const updated = await manager.verifyStep(created.id, "a", "confirmed_succeeded");
  assert.equal(updated.steps[0].status, "succeeded");
  const result = await manager.wait(created.id);
  assert.equal(calls, 2);
  assert.equal(result.status, "verification_required");
  assert.equal(result.steps[0].status, "succeeded");
  assert.equal(result.steps[1].status, "verification_required");
});

test("persistence errors cannot downgrade an uncertain step into a retryable failure", async () => {
  const manager = createUixtWorkflowManager({
    executeStep: async () => {
      const error = new Error("device connection dropped");
      error.uixtOutcomeAssessment = { requiresVerification: true };
      throw error;
    },
    persist: async workflow => {
      if (workflow.status === "verification_required") throw new Error("disk unavailable");
    },
  });
  const created = await manager.start({ steps: [step("a")] });
  const result = await manager.wait(created.id);
  assert.equal(result.status, "verification_required");
  assert.equal(result.steps[0].status, "verification_required");
  assert.equal(await manager.resume(created.id), null);
});

test("step result persistence failures require verification instead of contradicting succeeded step state", async () => {
  let attempts = 0;
  const persisted = [];
  const manager = createUixtWorkflowManager({
    executeStep: async () => { attempts += 1; return { ok: true }; },
    persist: async workflow => {
      if (workflow.steps[0]?.status === "succeeded") throw new Error("disk unavailable");
      persisted.push(workflow);
    },
  });
  const created = await manager.start({ steps: [step("a")] });
  const result = await manager.wait(created.id);
  assert.equal(attempts, 1);
  assert.equal(result.status, "verification_required");
  assert.equal(result.steps[0].status, "verification_required");
  assert.equal(result.steps[0].outcomeAssessment.requiresVerification, true);
  assert.equal(await manager.resume(created.id), null);
  assert.equal(attempts, 1);
  assert.ok(persisted.some(workflow => workflow.status === "verification_required"));
});

test("verification persistence failure leaves the workflow awaiting the same manual decision", async () => {
  let attempts = 0;
  let failVerificationSave = true;
  const manager = createUixtWorkflowManager({
    executeStep: async () => {
      attempts += 1;
      const error = new Error("connection lost during action");
      error.uixtOutcomeAssessment = { requiresVerification: true, outcomeStatus: "verification_required" };
      throw error;
    },
    persist: async workflow => {
      if (failVerificationSave && workflow.steps[0]?.verification?.decision === "confirmed_succeeded") {
        throw new Error("disk unavailable");
      }
    },
  });
  const created = await manager.start({ steps: [step("a")] });
  await manager.wait(created.id);
  await assert.rejects(
    manager.verifyStep(created.id, "a", "confirmed_succeeded", "Checked device state."),
    /disk unavailable/,
  );
  const unchanged = manager.get(created.id);
  assert.equal(unchanged.status, "verification_required");
  assert.equal(unchanged.steps[0].status, "verification_required");
  assert.equal(unchanged.steps[0].verification, undefined);
  assert.equal(attempts, 1);

  failVerificationSave = false;
  const verified = await manager.verifyStep(created.id, "a", "confirmed_succeeded", "Checked device state.");
  assert.equal(verified.steps[0].status, "succeeded");
  const result = await manager.wait(created.id);
  assert.equal(result.status, "succeeded");
  assert.equal(attempts, 1);
  assert.equal(await manager.verifyStep(created.id, "a", "confirmed_not_applied"), null);
});

test("redacts secrets from workflow history and API snapshots but passes original args to executor", async () => {
  let executed;
  const persisted = [];
  const manager = createUixtWorkflowManager({
    executeStep: async current => { executed = current.arguments; return { ok: true }; },
    persist: async snapshot => persisted.push(snapshot),
  });
  const created = await manager.start({ steps: [{ ...step("a"), arguments: { password: "do-not-store", query: "safe", nested: { accessToken: "also-secret" } } }] });
  assert.equal(created.steps[0].arguments.password, "[REDACTED]");
  await manager.wait(created.id);
  assert.equal(executed.password, "do-not-store");
  assert.equal(executed.nested.accessToken, "also-secret");
  assert.equal(manager.get(created.id).steps[0].arguments.password, "[REDACTED]");
  assert.ok(persisted.every(item => item.steps[0].arguments.password === "[REDACTED]"));
});

test("global workflow steps exclude all device-specific operations", async () => {
  const started = [];
  const releases = new Map();
  const manager = createUixtWorkflowManager({ maxConcurrentDevices: 3, executeStep: async current => {
    started.push(current.id);
    await new Promise(resolve => releases.set(current.id, resolve));
  } });
  const a = await manager.start({ steps: [step("device-a", "A")] });
  const global = await manager.start({ steps: [{ id: "global", toolName: "read_status", arguments: {} }] });
  const b = await manager.start({ steps: [step("device-b", "B")] });
  await tick();
  assert.deepEqual(started, ["device-a"]);
  releases.get("device-a")();
  await tick();
  assert.deepEqual(started, ["device-a", "global"]);
  releases.get("global")();
  await tick();
  assert.deepEqual(started, ["device-a", "global", "device-b"]);
  releases.get("device-b")();
  await Promise.all([manager.wait(a.id), manager.wait(global.id), manager.wait(b.id)]);
});

test("global lock waits behind earlier device tasks and prevents later tasks bypassing it", async () => {
  const started = [];
  const releases = new Map();
  const manager = createUixtWorkflowManager({ maxConcurrentDevices: 3, executeStep: async current => {
    started.push(current.id);
    await new Promise(resolve => releases.set(current.id, resolve));
  } });
  const a = await manager.start({ steps: [step("a", "A")] });
  const b = await manager.start({ steps: [step("b", "B")] });
  const global = await manager.start({ steps: [{ id: "global", toolName: "read_status", arguments: {} }] });
  const c = await manager.start({ steps: [step("c", "C")] });
  await tick();
  assert.deepEqual(started, ["a", "b"]);
  releases.get("a")();
  releases.get("b")();
  await tick();
  assert.deepEqual(started, ["a", "b", "global"]);
  releases.get("global")();
  await tick();
  assert.deepEqual(started, ["a", "b", "global", "c"]);
  releases.get("c")();
  await Promise.all([manager.wait(a.id), manager.wait(b.id), manager.wait(global.id), manager.wait(c.id)]);
});

test("workflow and manual calls share the same per-device lock", async () => {
  const scheduler = createDeviceOperationQueue({ maxConcurrentDevices: 2 });
  const started = [];
  const release = new Map();
  const manager = createUixtWorkflowManager({
    maxConcurrentDevices: 2,
    executeStep: current => scheduler(async () => {
      started.push(current.id);
      await new Promise(resolve => release.set(current.id, resolve));
    }, current.device),
  });
  const first = await manager.start({ steps: [step("workflow-A", "A")] });
  await tick();
  const manual = scheduler(async () => { started.push("manual-A"); }, { platform: "android", serial: "A" });
  const second = await manager.start({ steps: [step("workflow-B", "B")] });
  await tick();
  assert.deepEqual(started, ["workflow-A", "workflow-B"]);
  release.get("workflow-A")();
  await tick();
  assert.deepEqual(started, ["workflow-A", "workflow-B", "manual-A"]);
  release.get("workflow-B")();
  await Promise.all([manager.wait(first.id), manager.wait(second.id), manual]);
});

test("restores interrupted workflows only after uncertain steps are explicitly verified", async () => {
  const calls = [];
  const manager = createUixtWorkflowManager({ executeStep: async current => { calls.push(current.id); return { ok: true }; } });
  const blocked = manager.restoreInterrupted({
    id: "restore-blocked", status: "interrupted",
    steps: [{ id: "uncertain", toolName: "tap", status: "verification_required" }],
  });
  assert.equal(blocked, null);
  const restored = manager.restoreInterrupted({
    id: "restore-safe", name: "Safe continuation", status: "interrupted", createdAt: new Date().toISOString(),
    steps: [
      { ...step("already-done"), status: "succeeded", result: { ok: true } },
      { ...step("verified-not-applied"), status: "verified_not_applied", verification: { decision: "confirmed_not_applied" } },
      { ...step("not-started"), status: "pending" },
    ],
  });
  assert.equal(restored.status, "paused");
  assert.equal(restored.steps[1].status, "pending");
  await manager.resume("restore-safe");
  const result = await manager.wait("restore-safe");
  assert.deepEqual(calls, ["verified-not-applied", "not-started"]);
  assert.equal(result.status, "succeeded");
  assert.equal(result.steps[0].status, "succeeded");
});

test("cancellation does not hide an uncertain in-flight device outcome or replay it", async () => {
  let rejectFirst;
  let attempts = 0;
  const manager = createUixtWorkflowManager({ executeStep: async current => {
    attempts += 1;
    if (current.id === "a") {
      await new Promise((resolve, reject) => { rejectFirst = reject; });
    }
    return { ok: true };
  } });
  const created = await manager.start({ steps: [step("a"), step("b")] });
  await tick();
  await manager.cancel(created.id);
  const uncertain = new Error("MCP transport closed while the device action was in flight");
  uncertain.uixtOutcomeAssessment = { requiresVerification: true, outcomeStatus: "verification_required" };
  rejectFirst(uncertain);
  const result = await manager.wait(created.id);
  assert.equal(result.status, "verification_required");
  assert.equal(result.steps[0].status, "verification_required");
  assert.equal(result.steps[1].status, "pending");
  assert.equal(attempts, 1);
  assert.deepEqual(manager.getCapacity(), { activeDeviceOperations: 0, maxConcurrentDevices: 2, queuedDeviceOperations: 0 });
  assert.equal(await manager.resume(created.id), null);
  assert.equal(await manager.cancel(created.id), null);
  assert.equal(manager.get(created.id).status, "verification_required");
  assert.equal(attempts, 1);
  const verified = await manager.verifyStep(created.id, "a", "confirmed_succeeded", "Manually checked device state.");
  assert.ok(verified);
  const continued = await manager.wait(created.id);
  assert.equal(continued.status, "cancelled");
  assert.equal(continued.steps[0].status, "succeeded");
  assert.equal(continued.steps[1].status, "pending");
  assert.equal(attempts, 1);
});

test("MCP timeout keeps the same-device queue locked until process exit and requires workflow verification", async () => {
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const { HttpRunnerMcpService } = await import("../../../packages/engine-service/src/index.mjs");
  const { classifyUixtFailure } = await import("../src/uixt-operation.mjs");
  const { getUixtOutcomeAssessment } = await import("../src/uixt-recovery.mjs");
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.exitCode = null;
  let callCount = 0;
  child.kill = signal => {
    assert.equal(signal, "SIGTERM");
    setTimeout(() => { child.exitCode = 1; child.emit("close", null, signal); }, 35);
    return true;
  };
  child.stdin.on("data", data => {
    for (const line of data.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (!request.id) continue;
      if (request.method === "initialize") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "uixt", version: "test" } } }) + "\n");
      } else if (request.method === "tools/list") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "tap_xy", inputSchema: { type: "object", properties: {} } }] } }) + "\n");
      } else if (request.method === "tools/call") {
        callCount += 1;
      }
    }
  });
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child }, toolCallTimeoutMs: 5, shutdownTimeoutMs: 100 });
  await service.start();
  const scheduler = createDeviceOperationQueue({ maxConcurrentDevices: 1 });
  let queuedManualStarted = false;
  const manager = createUixtWorkflowManager({ executeStep: current => scheduler(async () => {
    try { return await service.callTool("tap_xy", {}); }
    catch (error) { error.uixtOutcomeAssessment = getUixtOutcomeAssessment(classifyUixtFailure(error)); throw error; }
  }, current.device) });
  const workflow = await manager.start({ steps: [step("timeout-step", "shared-device")] });
  for (let attempt = 0; attempt < 50 && callCount === 0; attempt += 1) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(callCount, 1);
  const manual = scheduler(async () => { queuedManualStarted = true; }, { platform: "android", serial: "shared-device" });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(queuedManualStarted, false, "queued same-device work must wait for the timed-out MCP process to exit");
  const result = await manager.wait(workflow.id);
  await manual;
  assert.equal(result.status, "verification_required");
  assert.equal(result.steps[0].status, "verification_required");
  assert.equal(callCount, 1, "uncertain device action must not be replayed");
  assert.equal(queuedManualStarted, true);
  assert.equal(service.getStatus().state, "stopped");
});


test("rejects malformed interrupted snapshots before persistence or registration", async () => {
  const persisted = [];
  const manager = createUixtWorkflowManager({
    executeStep: async () => ({ ok: true }),
    persist: async workflow => persisted.push(workflow),
  });
  const validStep = { ...step("safe"), status: "pending" };
  const invalidSnapshots = [
    { id: "blank-id", status: "interrupted", steps: [null] },
    { id: "missing-step-id", status: "interrupted", steps: [{ ...validStep, id: "" }] },
    { id: "duplicate-step-id", status: "interrupted", steps: [validStep, { ...validStep }] },
    { id: "missing-tool", status: "interrupted", steps: [{ ...validStep, toolName: "" }] },
    { id: "invalid-arguments", status: "interrupted", steps: [{ ...validStep, arguments: [] }] },
    { id: "invalid-device", status: "interrupted", steps: [{ ...validStep, device: { platform: "windows", serial: "x" } }] },
    { id: "unsafe-status", status: "interrupted", steps: [{ ...validStep, status: "running" }] },
  ];
  for (const snapshot of invalidSnapshots) {
    assert.equal(await manager.restoreInterrupted(snapshot), null, snapshot.id);
    assert.equal(manager.get(snapshot.id), null);
  }
  assert.equal(persisted.length, 0);
  assert.equal(await manager.restoreInterrupted({ id: "   ", status: "interrupted", steps: [validStep] }), null);
});

test("restore rejects non-object workflow and step collections without throwing", async () => {
  const manager = createUixtWorkflowManager({ executeStep: async () => ({ ok: true }) });
  assert.equal(await manager.restoreInterrupted(null), null);
  assert.equal(await manager.restoreInterrupted({ id: "bad-steps", status: "interrupted", steps: {} }), null);
  assert.equal(await manager.restoreInterrupted({ id: "bad-workflow", status: "interrupted", steps: "not-an-array" }), null);
});


test("recovery persists the paused migration before registration and retries after a failed write", async () => {
  let failFirstSave = true;
  const persisted = [];
  const calls = [];
  const manager = createUixtWorkflowManager({
    executeStep: async current => { calls.push(current.id); return { ok: true }; },
    persist: async workflow => {
      if (failFirstSave) { failFirstSave = false; throw new Error("disk unavailable"); }
      persisted.push(structuredClone(workflow));
    },
  });
  const interrupted = {
    id: "restore-persist-order", status: "interrupted", name: "Recovery audit",
    steps: [
      { ...step("already-succeeded"), status: "succeeded", result: { ok: true } },
      { ...step("confirmed-not-applied"), status: "verified_not_applied",
        verification: { decision: "confirmed_not_applied" } },
      { ...step("not-started"), status: "pending" },
    ],
  };
  await assert.rejects(manager.restoreInterrupted(interrupted), /disk unavailable/);
  assert.equal(manager.get(interrupted.id), null);
  assert.equal(persisted.length, 0);

  const restored = await manager.restoreInterrupted(interrupted);
  assert.equal(restored.status, "paused");
  assert.deepEqual(restored.steps.map(item => item.status), ["succeeded", "pending", "pending"]);
  assert.deepEqual(calls, [], "recovery must not execute device actions before explicit resume");
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].status, "paused");
  assert.equal(persisted[0].steps[0].status, "succeeded");
  assert.equal(persisted[0].steps[0].result.ok, true);
  assert.equal(persisted[0].steps[1].verification.decision, "confirmed_not_applied");

  await manager.resume(interrupted.id);
  const result = await manager.wait(interrupted.id);
  assert.deepEqual(calls, ["confirmed-not-applied", "not-started"]);
  assert.equal(result.status, "succeeded");
});


test("concurrent resume calls persist and launch a paused workflow only once", async () => {
  let releaseQueuedSave;
  let queuedSaveEntered;
  const queuedEntered = new Promise(resolve => { queuedSaveEntered = resolve; });
  const queuedSaveGate = new Promise(resolve => { releaseQueuedSave = resolve; });
  const calls = [];
  let queuedWrites = 0;
  const manager = createUixtWorkflowManager({
    executeStep: async current => { calls.push(current.id); return { ok: true }; },
    persist: async workflow => {
      if (workflow.status === "queued") {
        queuedWrites += 1;
        queuedSaveEntered();
        await queuedSaveGate;
      }
    },
  });
  await manager.restoreInterrupted({
    id: "resume-race",
    status: "interrupted",
    steps: [{ ...step("only-step"), status: "pending" }],
  });

  const firstResume = manager.resume("resume-race");
  await queuedEntered;
  const secondResume = await manager.resume("resume-race");
  assert.equal(secondResume, null);
  assert.equal(queuedWrites, 1);
  releaseQueuedSave();
  const resumed = await firstResume;
  assert.equal(resumed.status, "queued");
  const completed = await manager.wait("resume-race");
  assert.equal(completed.status, "succeeded");
  assert.deepEqual(calls, ["only-step"]);
});

test("failed resume persistence rolls back to paused and can be retried safely", async () => {
  let failQueuedSave = true;
  const calls = [];
  const persistedStatuses = [];
  const manager = createUixtWorkflowManager({
    executeStep: async current => { calls.push(current.id); return { ok: true }; },
    persist: async workflow => {
      if (workflow.status === "queued" && failQueuedSave) {
        failQueuedSave = false;
        throw new Error("disk unavailable");
      }
      persistedStatuses.push(workflow.status);
    },
  });
  await manager.restoreInterrupted({
    id: "resume-save-retry",
    status: "interrupted",
    steps: [{ ...step("only-step"), status: "pending" }],
  });

  await assert.rejects(manager.resume("resume-save-retry"), /disk unavailable/);
  assert.equal(manager.get("resume-save-retry").status, "paused");
  assert.deepEqual(calls, [], "a failed durable resume must not launch device actions");

  const retried = await manager.resume("resume-save-retry");
  assert.equal(retried.status, "queued");
  const completed = await manager.wait("resume-save-retry");
  assert.equal(completed.status, "succeeded");
  assert.deepEqual(calls, ["only-step"]);
  assert.deepEqual(persistedStatuses, ["paused", "queued", "running", "succeeded"]);
});
