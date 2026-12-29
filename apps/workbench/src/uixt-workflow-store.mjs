import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const VERSION = 1;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_WORKFLOWS = 200;
const TERMINAL_STATUSES = new Set(["succeeded", "failed", "cancelled"]);
const WORKFLOW_STATUSES = new Set([
  "queued", "running", "paused", "cancelling", "cancelled",
  "succeeded", "failed", "verification_required", "interrupted",
]);
const STEP_STATUSES = new Set([
  "pending", "running", "succeeded", "failed",
  "verification_required", "verified_not_applied",
]);

function validateWorkflowRecord(workflow, index, workflowIds) {
  const label = `workflow history record ${index + 1}`;
  if (!workflow || typeof workflow !== "object" || Array.isArray(workflow)) {
    throw new Error(`Invalid ${label}: expected an object.`);
  }
  if (typeof workflow.id !== "string" || !workflow.id.trim()) {
    throw new Error(`Invalid ${label}: missing workflow id.`);
  }
  if (workflowIds.has(workflow.id)) {
    throw new Error(`Invalid ${label}: duplicate workflow id "${workflow.id}".`);
  }
  workflowIds.add(workflow.id);
  if (!WORKFLOW_STATUSES.has(workflow.status)) {
    throw new Error(`Invalid ${label}: unknown workflow status "${String(workflow.status)}".`);
  }
  if (!Array.isArray(workflow.steps)) {
    throw new Error(`Invalid ${label}: steps must be an array.`);
  }
  const stepIds = new Set();
  for (let stepIndex = 0; stepIndex < workflow.steps.length; stepIndex += 1) {
    const step = workflow.steps[stepIndex];
    const stepLabel = `${label}, step ${stepIndex + 1}`;
    if (!step || typeof step !== "object" || Array.isArray(step)
      || typeof step.id !== "string" || !step.id.trim()) {
      throw new Error(`Invalid ${stepLabel}: expected an object with an id.`);
    }
    if (stepIds.has(step.id)) {
      throw new Error(`Invalid ${stepLabel}: duplicate step id "${step.id}".`);
    }
    stepIds.add(step.id);
    if (!STEP_STATUSES.has(step.status)) {
      throw new Error(`Invalid ${stepLabel}: unknown step status "${String(step.status)}".`);
    }
  }
}

function retainRecoverableHistory(workflows) {
  const protectedItems = [];
  const terminalItems = [];
  for (const workflow of workflows) {
    const hasVerificationEvidence = workflow.steps.some(step => step.verification
      && typeof step.verification === "object" && !Array.isArray(step.verification));
    // Keep terminal workflows that carry a human verification decision: UIXT
    // audit records reference these workflow/step IDs and must remain traceable.
    (TERMINAL_STATUSES.has(workflow.status) && !hasVerificationEvidence ? terminalItems : protectedItems).push(workflow);
  }
  if (protectedItems.length > MAX_WORKFLOWS) {
    throw new Error(`UIXT workflow history contains ${protectedItems.length} non-terminal workflows; refusing to discard recoverable records (limit ${MAX_WORKFLOWS}).`);
  }
  const terminalCapacity = MAX_WORKFLOWS - protectedItems.length;
  const retainedTerminal = terminalCapacity === 0 ? [] : terminalItems.slice(-terminalCapacity);
  const retained = new Set([...protectedItems, ...retainedTerminal]);
  return workflows.filter(item => retained.has(item));
}

export function createUixtWorkflowStore({ filePath, readFileImpl = readFile, mkdirImpl = mkdir, writeFileImpl = writeFile, renameImpl = rename, unlinkImpl = unlink, onBackupError = () => {} } = {}) {
  if (typeof filePath !== "string" || !filePath) throw new TypeError("filePath is required.");
  const backupPath = filePath + ".bak";
  const backupStalePath = backupPath + ".stale";
  let queue = Promise.resolve();
  const serialize = task => {
    const next = queue.then(task, task);
    queue = next.catch(() => {});
    return next;
  };
  function parseHistory(raw, source) {
    if (Buffer.byteLength(raw, "utf8") > MAX_BYTES) throw new Error(`UIXT workflow history ${source} exceeds the storage limit.`);
    const parsed = JSON.parse(raw);
    if (parsed?.version !== VERSION || !Array.isArray(parsed.workflows)) throw new Error(`Unsupported UIXT workflow history format in ${source}.`);
    const workflowIds = new Set();
    parsed.workflows.forEach((workflow, index) => validateWorkflowRecord(workflow, index, workflowIds));
    return retainRecoverableHistory(parsed.workflows);
  }
  async function readPath(target) {
    const raw = await readFileImpl(target, "utf8");
    return { raw, workflows: parseHistory(raw, target === filePath ? "primary file" : "backup file"), source: target };
  }
  async function readCurrent() {
    try { return await readPath(filePath); }
    catch (primaryError) {
      let staleMarker = null;
      try {
        staleMarker = JSON.parse(await readFileImpl(backupStalePath, "utf8"));
      } catch (markerError) {
        if (markerError.code !== "ENOENT") {
          throw new Error("UIXT workflow backup freshness marker is unreadable; refusing recovery: " + markerError.message, { cause: markerError });
        }
      }
      try {
        const backup = await readPath(backupPath);
        if (staleMarker) {
          const backupDigest = crypto.createHash("sha256").update(backup.raw).digest("hex");
          if (typeof staleMarker.sha256 !== "string" || staleMarker.sha256 !== backupDigest) {
            throw new Error("UIXT workflow backup is known to be stale; refusing to restore an older snapshot.");
          }
        }
        return backup;
      } catch (backupError) {
        if (backupError.code === "ENOENT" && primaryError.code === "ENOENT" && !staleMarker) {
          return { raw: null, workflows: [], source: null };
        }
        if (backupError.message?.includes("known to be stale")) throw backupError;
        if (backupError.code === "ENOENT") throw primaryError;
        throw new Error("UIXT workflow history recovery failed: " + backupError.message, { cause: primaryError });
      }
    }
  }
  async function atomicWrite(target, serialized) {
    const temporary = target + "." + crypto.randomUUID() + ".tmp";
    try {
      await writeFileImpl(temporary, serialized, { encoding: "utf8", mode: 0o600 });
      await renameImpl(temporary, target);
    } catch (error) {
      await unlinkImpl(temporary).catch(() => {});
      throw error;
    }
  }
  return {
    load() {
      return serialize(async () => {
        const current = await readCurrent();
        if (current.source === backupPath && typeof current.raw === "string") {
          // Repair a missing/corrupt primary file from the validated backup.
          // Do not rewrite the backup here; it remains the recovery source.
          await mkdirImpl(path.dirname(filePath), { recursive: true, mode: 0o700 });
          await atomicWrite(filePath, current.raw);
        }
        return current.workflows;
      });
    },
    save(workflow) {
      return serialize(async () => {
        const current = await readCurrent();
        const candidate = structuredClone(workflow);
        const candidateIds = new Set(current.workflows.filter(item => item.id !== candidate.id).map(item => item.id));
        validateWorkflowRecord(candidate, current.workflows.length, candidateIds);
        const next = retainRecoverableHistory([...current.workflows.filter(item => item.id !== candidate.id), candidate]);
        const serialized = JSON.stringify({ version: VERSION, workflows: next }, null, 2) + "\n";
        if (Buffer.byteLength(serialized, "utf8") > MAX_BYTES) throw new Error("UIXT workflow history exceeds the storage limit.");
        await mkdirImpl(path.dirname(filePath), { recursive: true, mode: 0o700 });
        // Mark the expected backup snapshot before changing the primary. If
        // the process crashes after the primary write but before backup refresh,
        // recovery can reject an older backup instead of silently rolling back.
        const snapshotDigest = crypto.createHash("sha256").update(serialized).digest("hex");
        await atomicWrite(backupStalePath, JSON.stringify({ sha256: snapshotDigest }) + "\n");
        await atomicWrite(filePath, serialized);
        try {
          await atomicWrite(backupPath, serialized);
          await unlinkImpl(backupStalePath).catch(() => {});
        } catch (error) {
          // The primary remains authoritative and durable. The marker makes a
          // later fallback conditional on the backup matching this exact snapshot.
          try { onBackupError(error); } catch {}
        }
        return structuredClone(workflow);
      });
    },
  };
}
