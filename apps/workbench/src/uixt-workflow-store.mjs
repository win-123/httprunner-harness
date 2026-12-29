import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const VERSION = 1;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_WORKFLOWS = 200;
const TERMINAL_STATUSES = new Set(["succeeded", "failed", "cancelled"]);

function retainRecoverableHistory(workflows) {
  const protectedItems = [];
  const terminalItems = [];
  for (const workflow of workflows) {
    (TERMINAL_STATUSES.has(workflow.status) ? terminalItems : protectedItems).push(workflow);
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
    return retainRecoverableHistory(parsed.workflows.filter(item => item && typeof item.id === "string" && Array.isArray(item.steps)));
  }
  async function readPath(target) {
    const raw = await readFileImpl(target, "utf8");
    return { raw, workflows: parseHistory(raw, target === filePath ? "primary file" : "backup file"), source: target };
  }
  async function readCurrent() {
    try { return await readPath(filePath); }
    catch (primaryError) {
      if (primaryError.code === "ENOENT") {
        try { return await readPath(backupPath); }
        catch (backupError) {
          if (backupError.code === "ENOENT") return { raw: null, workflows: [], source: null };
          throw new Error("UIXT workflow history and backup are unavailable: " + backupError.message, { cause: backupError });
        }
      }
      try {
        return await readPath(backupPath);
      } catch (backupError) {
        if (backupError.code === "ENOENT") throw primaryError;
        throw new Error("UIXT workflow history is corrupt and backup recovery failed: " + backupError.message, { cause: primaryError });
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
        const next = retainRecoverableHistory([...current.workflows.filter(item => item.id !== workflow.id), structuredClone(workflow)]);
        const serialized = JSON.stringify({ version: VERSION, workflows: next }, null, 2) + "\n";
        if (Buffer.byteLength(serialized, "utf8") > MAX_BYTES) throw new Error("UIXT workflow history exceeds the storage limit.");
        await mkdirImpl(path.dirname(filePath), { recursive: true, mode: 0o700 });
        // The primary file is authoritative. Once it is durable, a backup
        // refresh failure must not report the save as failed: callers would
        // otherwise roll back memory while the primary already contains the
        // new snapshot. Keep the failure observable and retry on the next save.
        await atomicWrite(filePath, serialized);
        try {
          await atomicWrite(backupPath, serialized);
        } catch (error) {
          try { onBackupError(error); } catch {}
        }
        return structuredClone(workflow);
      });
    },
  };
}
