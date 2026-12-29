import crypto from "node:crypto";

const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);
const DEVICE_KEY = device => device ? `${device.platform}:${device.serial}` : "global";
const SENSITIVE_FIELD = /(password|passwd|token|secret|authorization|cookie|api[-_]?key|credential)/i;

function sanitizeWorkflowSnapshot(value, key = "", depth = 0) {
  if (SENSITIVE_FIELD.test(key)) return "[REDACTED]";
  if (depth > 6) return "[TRUNCATED]";
  if (typeof value === "string") return value.length > 2000 ? value.slice(0, 2000) + "…[TRUNCATED]" : value;
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.slice(0, 50).map(item => sanitizeWorkflowSnapshot(item, "", depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).slice(0, 100).map(([name, item]) => [name, sanitizeWorkflowSnapshot(item, name, depth + 1)]));
  }
  return String(value);
}

export function validateUixtWorkflow(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { valid: false, error: "Workflow must be an object." };
  if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > 100) {
    return { valid: false, error: "Workflow must contain between 1 and 100 steps." };
  }
  const ids = new Set();
  const steps = [];
  for (let index = 0; index < input.steps.length; index += 1) {
    const item = input.steps[index];
    if (!item || typeof item !== "object" || typeof item.toolName !== "string" || !item.toolName.trim()) {
      return { valid: false, error: `Step ${index + 1} requires a toolName.` };
    }
    const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : `step-${index + 1}`;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) return { valid: false, error: `Step ${index + 1} has an invalid id.` };
    if (ids.has(id)) return { valid: false, error: `Duplicate step id: ${id}.` };
    ids.add(id);
    const device = item.device == null ? null : item.device;
    if (device && (!["android", "ios"].includes(device.platform) || typeof device.serial !== "string" || !device.serial.trim())) {
      return { valid: false, error: `Step ${id} has an invalid device selection.` };
    }
    if (item.arguments != null && (typeof item.arguments !== "object" || Array.isArray(item.arguments))) {
      return { valid: false, error: `Step ${id} arguments must be an object.` };
    }
    steps.push({
      id, toolName: item.toolName.trim(), arguments: structuredClone(item.arguments ?? {}),
      device: device ? { platform: device.platform, serial: device.serial } : null,
      confirmHighRisk: item.confirmHighRisk === true,
      status: "pending", startedAt: null, finishedAt: null, durationMs: null,
      result: null, error: null,
    });
  }
  return { valid: true, workflow: { id: crypto.randomUUID(), name: String(input.name || "UIXT workflow").slice(0, 120), status: "queued", createdAt: new Date().toISOString(), startedAt: null, finishedAt: null, steps, currentStepId: null, error: null, cancelRequested: false, pauseRequested: false } };
}

export function createUixtWorkflowManager({ executeStep, persist = async () => {}, maxConcurrentDevices = 2 } = {}) {
  if (typeof executeStep !== "function") throw new TypeError("executeStep must be a function.");
  if (!Number.isInteger(maxConcurrentDevices) || maxConcurrentDevices < 1 || maxConcurrentDevices > 16) throw new RangeError("maxConcurrentDevices must be between 1 and 16.");
  const workflows = new Map();
  const promises = new Map();
  const resumeWaiters = new Map();
  const restoring = new Set();
  const verifying = new Set();
  const queue = [];
  const lockedDevices = new Set();
  let globalLocked = false;
  let active = 0;
  let shuttingDown = false;

  function snapshot(workflow) {
    return sanitizeWorkflowSnapshot(workflow);
  }

  async function save(workflow) {
    try {
      await persist(snapshot(workflow));
    } catch (error) {
      if (error && typeof error === "object") error.uixtWorkflowPersistenceFailure = true;
      throw error;
    }
  }

  function drain() {
    // Prune stale entries across the entire queue before applying lock and
    // global-barrier rules, so an earlier blocked task cannot hide them.
    for (let index = 0; index < queue.length;) {
      const task = queue[index];
      if (task.workflow.pauseRequested || task.workflow.cancelRequested) {
        queue.splice(index, 1);
        task.resolve(() => {});
      } else {
        index += 1;
      }
    }
    if (shuttingDown) {
      while (queue.length) queue.shift().resolve(() => {});
      return;
    }
    for (let index = 0; index < queue.length && active < maxConcurrentDevices;) {
      const task = queue[index];
      if (globalLocked) break;
      if (task.deviceKey === "global") {
        if (active > 0) break;
      } else {
        const globalBarrier = queue.findIndex(item => item.deviceKey === "global");
        if (globalBarrier >= 0 && index > globalBarrier) break;
        if (lockedDevices.has(task.deviceKey)) { index += 1; continue; }
      }
      queue.splice(index, 1);
      active += 1;
      if (task.deviceKey === "global") globalLocked = true;
      else lockedDevices.add(task.deviceKey);
      let released = false;
      task.resolve(() => {
        if (released) return;
        released = true;
        active -= 1;
        if (task.deviceKey === "global") globalLocked = false;
        else lockedDevices.delete(task.deviceKey);
        drain();
      });
    }
  }

  function acquire(device, workflow) {
    return new Promise(resolve => {
      if (shuttingDown) { resolve(() => {}); return; }
      queue.push({ deviceKey: DEVICE_KEY(device), workflow, resolve });
      drain();
    });
  }

  async function waitUntilRunnable(workflow) {
    while (workflow.pauseRequested && !workflow.cancelRequested && !shuttingDown) {
      workflow.status = "paused";
      await save(workflow);
      await new Promise(resolve => { resumeWaiters.set(workflow.id, resolve); });
      resumeWaiters.delete(workflow.id);
    }
  }

  async function waitUntilRunnableWithDeviceLock(workflow, release, device) {
    while (workflow.pauseRequested && !workflow.cancelRequested && !shuttingDown) {
      // A paused workflow must not retain a device/global lock while waiting
      // for a user resume action; otherwise it can block unrelated workflows.
      release();
      await waitUntilRunnable(workflow);
      if (workflow.cancelRequested) return () => {};
      release = await acquire(device, workflow);
    }
    return release;
  }

  async function run(workflow) {
    workflow.status = "running";
    workflow.startedAt ||= new Date().toISOString();
    await save(workflow);
    for (let index = 0; index < workflow.steps.length; index += 1) {
      const step = workflow.steps[index];
      if (step.status === "succeeded") continue;
      if (shuttingDown) break;
      await waitUntilRunnable(workflow);
      if (shuttingDown || workflow.cancelRequested) break;
      let release = await acquire(step.device, workflow);
      try {
        if (shuttingDown) break;
        release = await waitUntilRunnableWithDeviceLock(workflow, release, step.device);
        if (shuttingDown || workflow.cancelRequested) break;
        workflow.currentStepId = step.id;
        workflow.status = "running";
        step.status = "running";
        step.startedAt = new Date().toISOString();
        await save(workflow);
        release = await waitUntilRunnableWithDeviceLock(workflow, release, step.device);
        if (shuttingDown || workflow.cancelRequested) break;
        try {
          const result = await executeStep(structuredClone(step), structuredClone(workflow));
          step.result = result == null ? null : result;
          step.status = "succeeded";
          step.finishedAt = new Date().toISOString();
          step.durationMs = Math.max(0, Date.parse(step.finishedAt) - Date.parse(step.startedAt));
          await save(workflow);
        } catch (error) {
          if (shuttingDown && error?.uixtShutdownCancellation === true) {
            // The shared device queue rejected work that had not started.
            // It is safe to leave this step pending and finish the workflow as cancelled.
            step.status = "pending";
            step.startedAt = null;
            step.finishedAt = null;
            step.durationMs = null;
            step.result = null;
            step.error = null;
            workflow.currentStepId = null;
            break;
          }
          // A failed workflow snapshot is not a device-operation failure. Let the
          // outer handler preserve the conservative verification-required state.
          if (error?.uixtWorkflowPersistenceFailure === true) throw error;
          const verificationRequired = error?.uixtOutcomeAssessment?.requiresVerification === true;
          step.status = verificationRequired ? "verification_required" : "failed";
          step.error = String(error?.message || error).slice(0, 2000);
          step.outcomeAssessment = error?.uixtOutcomeAssessment ?? null;
          step.finishedAt = new Date().toISOString();
          step.durationMs = Math.max(0, Date.parse(step.finishedAt) - Date.parse(step.startedAt));
          workflow.status = verificationRequired ? "verification_required" : "failed";
          workflow.finishedAt = step.finishedAt;
          workflow.error = step.error;
          workflow.currentStepId = step.id;
          await save(workflow);
          return snapshot(workflow);
        }
      } finally {
        release();
      }
    }
    // Honor a pause requested during the final device operation too.
    // The step lock has already been released by the loop's finally block.
    await waitUntilRunnable(workflow);
    workflow.currentStepId = null;
    workflow.finishedAt = new Date().toISOString();
    workflow.status = (shuttingDown || workflow.cancelRequested) ? "cancelled" : "succeeded";
    workflow.error = null;
    await save(workflow);
    return snapshot(workflow);
  }

  async function handleRunFailure(workflow, error) {
    if (error?.uixtWorkflowPersistenceFailure === true) {
      const affected = workflow.steps.find(step => step.id === workflow.currentStepId)
        || [...workflow.steps].reverse().find(step => step.status === "succeeded");
      if (affected) {
        affected.status = "verification_required";
        affected.outcomeAssessment = {
          outcomeStatus: "verification_required",
          requiresVerification: true,
          message: "工作流状态快照写入失败，步骤结果未能可靠持久化。请先核实设备实际状态，不要直接重放。",
        };
        affected.error = String(error?.message || error).slice(0, 2000);
        affected.finishedAt ||= new Date().toISOString();
        workflow.currentStepId = affected.id;
        workflow.status = "verification_required";
      } else {
        workflow.status = "failed";
      }
    } else {
      const uncertain = workflow.steps.some(step => step.status === "verification_required");
      workflow.status = uncertain ? "verification_required" : "failed";
    }
    workflow.error = String(error?.message || error);
    workflow.finishedAt = new Date().toISOString();
    try {
      // Keep wait() and the workflow promise pending until the conservative
      // failure/verification snapshot has either persisted or definitively failed.
      await save(workflow);
    } catch (persistenceError) {
      workflow.recoveryPersistenceError = String(persistenceError?.message || persistenceError).slice(0, 2000);
    }
  }

  function launch(workflow) {
    if (promises.has(workflow.id)) return promises.get(workflow.id);
    const promise = run(workflow).catch(async error => {
      await handleRunFailure(workflow, error);
      return snapshot(workflow);
    }).finally(() => { promises.delete(workflow.id); });
    promises.set(workflow.id, promise);
    return promise;
  }

  return {
    beginShutdown() {
      if (shuttingDown) return;
      shuttingDown = true;
      for (const wake of resumeWaiters.values()) wake();
      drain();
    },
    reopen() {
      shuttingDown = false;
    },
    async start(input) {
      if (shuttingDown) {
        const error = new Error("UIXT workflow manager is shutting down.");
        error.statusCode = 503;
        throw error;
      }
      const validated = validateUixtWorkflow(input);
      if (!validated.valid) {
        const error = new Error(validated.error);
        error.statusCode = 400;
        throw error;
      }
      const workflow = validated.workflow;
      // Do not expose or launch a workflow until its initial queued snapshot
      // is durable. A failed first write must leave no ghost entry in memory.
      await save(workflow);
      workflows.set(workflow.id, workflow);
      void launch(workflow).catch(error => handleRunFailure(workflow, error));
      return snapshot(workflow);
    },
    async restoreInterrupted(storedWorkflow) {
      if (shuttingDown) return null;
      if (!storedWorkflow || typeof storedWorkflow !== "object" || Array.isArray(storedWorkflow)
        || typeof storedWorkflow.id !== "string" || !storedWorkflow.id.trim()
        || storedWorkflow.status !== "interrupted" || !Array.isArray(storedWorkflow.steps)
        || storedWorkflow.steps.length < 1 || storedWorkflow.steps.length > 100
        || workflows.has(storedWorkflow.id) || restoring.has(storedWorkflow.id)) return null;
      const stepIds = new Set();
      for (const step of storedWorkflow.steps) {
        if (!step || typeof step !== "object" || Array.isArray(step)
          || typeof step.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(step.id)
          || stepIds.has(step.id)
          || typeof step.toolName !== "string" || !step.toolName.trim()
          || !["pending", "succeeded", "verified_not_applied"].includes(step.status)
          || (step.arguments != null && (typeof step.arguments !== "object" || Array.isArray(step.arguments)))
          || (step.device != null && (!["android", "ios"].includes(step.device.platform)
            || typeof step.device.serial !== "string" || !step.device.serial.trim()))) return null;
        stepIds.add(step.id);
      }
      const id = storedWorkflow.id;
      // Reserve synchronously before the first await so concurrent recovery
      // requests cannot both persist and register the same workflow.
      restoring.add(id);
      try {
        const workflow = structuredClone(storedWorkflow);
        for (const step of workflow.steps) {
          if (step.status === "verified_not_applied") {
            step.status = "pending";
            step.startedAt = null;
            step.finishedAt = null;
            step.durationMs = null;
            step.result = null;
            step.error = null;
          }
        }
        workflow.status = "paused";
        workflow.pauseRequested = false;
        workflow.cancelRequested = false;
        workflow.currentStepId = null;
        workflow.finishedAt = null;
        workflow.error = null;
        // Make the safe, paused recovery candidate durable before exposing it.
        // If this write fails, the original interrupted record remains retryable.
        await save(workflow);
        workflows.set(id, workflow);
        return snapshot(workflow);
      } finally {
        restoring.delete(id);
      }
    },
    get(id) {
      const workflow = workflows.get(id);
      return workflow ? snapshot(workflow) : null;
    },
    list() {
      return [...workflows.values()].map(snapshot).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async pause(id) {
      if (shuttingDown) return null;
      const workflow = workflows.get(id);
      if (!workflow || !["running", "queued"].includes(workflow.status)) return null;
      const previous = { pauseRequested: workflow.pauseRequested, status: workflow.status };
      workflow.pauseRequested = true;
      if (!workflow.currentStepId) workflow.status = "paused";
      try {
        await save(workflow);
      } catch (error) {
        // Restore only the control fields; an in-flight step may have updated
        // its own progress while the snapshot write was pending.
        workflow.pauseRequested = previous.pauseRequested;
        if (workflow.status === "paused") workflow.status = previous.status;
        throw error;
      }
      drain();
      return snapshot(workflow);
    },
    async resume(id) {
      if (shuttingDown) return null;
      const workflow = workflows.get(id);
      if (!workflow || workflow.cancelRequested || !["paused", "failed"].includes(workflow.status)) return null;
      if (workflow.steps.some(step => step.status === "verification_required")) return null;
      const failed = workflow.steps.find(step => step.status === "failed");
      if (workflow.status === "failed" && !failed) return null;
      const previous = structuredClone(workflow);
      if (failed) {
        failed.status = "pending";
        failed.error = null;
        failed.startedAt = null;
        failed.finishedAt = null;
        failed.durationMs = null;
        failed.result = null;
        workflow.error = null;
      }
      workflow.pauseRequested = false;
      workflow.status = "queued";
      workflow.finishedAt = null;
      try {
        await save(workflow);
      } catch (error) {
        // A failed resume write must leave the workflow retryable in its
        // original paused/failed state; do not launch or wake a waiter.
        Object.assign(workflow, previous);
        throw error;
      }
      const resume = resumeWaiters.get(workflow.id);
      if (resume) resume();
      else void launch(workflow).catch(error => handleRunFailure(workflow, error));
      return snapshot(workflow);
    },
    async verifyStep(id, stepId, decision, note = "") {
      if (shuttingDown) return null;
      const current = workflows.get(id);
      const currentStep = current?.steps.find(item => item.id === stepId);
      if (!current || current.status !== "verification_required" || currentStep?.status !== "verification_required"
        || !["confirmed_succeeded", "confirmed_not_applied", "unresolved"].includes(decision)
        || verifying.has(id)) return null;
      // Reserve the workflow before persistence; competing decisions must not
      // overwrite one another or launch duplicate recovery runs.
      verifying.add(id);
      try {
      // Persist a candidate first. A failed write must leave the in-memory
      // workflow awaiting verification so the same decision can be retried.
      const workflow = structuredClone(current);
      const step = workflow.steps.find(item => item.id === stepId);
      step.verification = { decision, note: String(note).slice(0, 500), verifiedAt: new Date().toISOString() };
      if (decision === "unresolved") {
        await save(workflow);
        workflows.set(id, workflow);
        return snapshot(workflow);
      }
      if (decision === "confirmed_succeeded") {
        step.status = "succeeded";
        step.error = null;
        step.result = { verification: "confirmed_succeeded" };
      } else {
        step.status = "pending";
        step.startedAt = null;
        step.finishedAt = null;
        step.durationMs = null;
        step.error = null;
        step.result = null;
      }
      step.outcomeAssessment = null;
      workflow.currentStepId = null;
      workflow.error = null;
      workflow.status = "queued";
      workflow.finishedAt = null;
      await save(workflow);
      workflows.set(id, workflow);
      void launch(workflow).catch(error => handleRunFailure(workflow, error));
      return snapshot(workflow);
      } finally {
        verifying.delete(id);
      }
    },
    async cancel(id) {
      const workflow = workflows.get(id);
      if (!workflow || TERMINAL.has(workflow.status) || workflow.status === "verification_required") return null;
      const previous = {
        cancelRequested: workflow.cancelRequested,
        pauseRequested: workflow.pauseRequested,
        status: workflow.status,
      };
      workflow.cancelRequested = true;
      workflow.pauseRequested = false;
      workflow.status = workflow.currentStepId ? "cancelling" : "cancelled";
      try {
        await save(workflow);
      } catch (error) {
        workflow.cancelRequested = previous.cancelRequested;
        workflow.pauseRequested = previous.pauseRequested;
        if (workflow.status === "cancelling" || workflow.status === "cancelled") {
          workflow.status = previous.status;
        }
        throw error;
      }
      drain();
      const resume = resumeWaiters.get(workflow.id);
      if (resume) resume();
      return snapshot(workflow);
    },
    async wait(id) {
      const workflow = workflows.get(id);
      if (!workflow) return null;
      const promise = promises.get(id);
      if (promise) await promise;
      return snapshot(workflow);
    },
    getCapacity() {
      return { activeDeviceOperations: active, maxConcurrentDevices, queuedDeviceOperations: queue.length };
    },
  };
}
