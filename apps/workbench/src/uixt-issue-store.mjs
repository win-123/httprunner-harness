import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const VERSION = 1;
const MAX_BYTES = 4 * 1024 * 1024;
const STATUSES = new Set(["open", "in_progress", "resolved", "false_positive"]);
const SENSITIVE = /(password|passwd|token|secret|authorization|cookie|api[-_]?key|credential)(\\s*[:=]\\s*)[^\\s,;]+/ig;

function safeText(value, limit = 500) {
  return String(value ?? "").replace(SENSITIVE, "$1$2[REDACTED]").slice(0, limit);
}

export function createUixtIssueStore({
  filePath,
  readFileImpl = readFile,
  mkdirImpl = mkdir,
  writeFileImpl = writeFile,
  renameImpl = rename,
  unlinkImpl = unlink,
  now = () => new Date().toISOString(),
} = {}) {
  if (typeof filePath !== "string" || !filePath) throw new TypeError("filePath is required.");
  let queue = Promise.resolve();
  const serialize = task => {
    const next = queue.then(task, task);
    queue = next.catch(() => {});
    return next;
  };

  async function readCurrent() {
    let raw;
    try { raw = await readFileImpl(filePath, "utf8"); }
    catch (error) { if (error.code === "ENOENT") return []; throw error; }
    if (Buffer.byteLength(raw, "utf8") > MAX_BYTES) throw new Error("UIXT issue history exceeds the storage limit.");
    const parsed = JSON.parse(raw);
    if (parsed?.version !== VERSION || !Array.isArray(parsed.issues)) throw new Error("Unsupported UIXT issue history format.");
    return parsed.issues.filter(item => item && typeof item.id === "string" && STATUSES.has(item.status)).slice(-5000);
  }

  async function writeCurrent(issues) {
    const serialized = JSON.stringify({ version: VERSION, issues: issues.slice(-5000) }, null, 2) + "\n";
    if (Buffer.byteLength(serialized, "utf8") > MAX_BYTES) throw new Error("UIXT issue history exceeds the storage limit.");
    await mkdirImpl(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const temporary = filePath + "." + crypto.randomUUID() + ".tmp";
    try {
      await writeFileImpl(temporary, serialized, { encoding: "utf8", mode: 0o600 });
      await renameImpl(temporary, filePath);
    } catch (error) {
      await unlinkImpl(temporary).catch(() => {});
      throw error;
    }
  }

  return {
    list() { return serialize(async () => structuredClone(await readCurrent())); },
    get(id) { return serialize(async () => structuredClone((await readCurrent()).find(item => item.id === id) || null)); },
    update({ id, status, note = "", actor = "operator", expectedUpdatedAt } = {}) {
      return serialize(async () => {
        if (typeof id !== "string" || !/^[A-Za-z0-9._-]{1,128}:[A-Za-z0-9._-]{1,64}$/.test(id)) {
          const error = new Error("Invalid UIXT issue identifier."); error.statusCode = 400; throw error;
        }
        if (!STATUSES.has(status)) {
          const error = new Error("Issue status must be open, in_progress, resolved, or false_positive."); error.statusCode = 400; throw error;
        }
        if (typeof note !== "string" || note.length > 500 || typeof actor !== "string" || actor.length > 80) {
          const error = new Error("Issue note or actor exceeds the allowed length."); error.statusCode = 400; throw error;
        }
        const issues = await readCurrent();
        const index = issues.findIndex(item => item.id === id);
        const current = index >= 0 ? issues[index] : null;
        if (current && expectedUpdatedAt !== current.updatedAt) {
          const error = new Error("Issue was updated by another request. Refresh and try again."); error.statusCode = 409; throw error;
        }
        if (!current && expectedUpdatedAt != null) {
          const error = new Error("Issue does not exist yet. Refresh and try again."); error.statusCode = 409; throw error;
        }
        const timestamp = now();
        const event = { status, note: safeText(note), actor: safeText(actor, 80), at: timestamp };
        const next = current
          ? { ...current, status, note: event.note, updatedAt: timestamp, resolvedAt: ["resolved", "false_positive"].includes(status) ? (current.resolvedAt || timestamp) : null, audit: [...(current.audit || []).slice(-49), event] }
          : { id, status, note: event.note, createdAt: timestamp, updatedAt: timestamp, resolvedAt: ["resolved", "false_positive"].includes(status) ? timestamp : null, audit: [event] };
        if (index >= 0) issues[index] = next;
        else issues.push(next);
        await writeCurrent(issues);
        return structuredClone(next);
      });
    },
  };
}
