import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;
const VERSION = 1;

export function createPersistentUixtRequestGuard({
  filePath, maxEntries = 2000, retentionMs = 7 * 24 * 60 * 60 * 1000,
  now = Date.now, readFileImpl = readFile, mkdirImpl = mkdir,
  writeFileImpl = writeFile, renameImpl = rename, unlinkImpl = unlink,
} = {}) {
  if (typeof filePath !== "string" || !filePath) throw new Error("filePath is required.");
  if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new Error("maxEntries must be a positive integer.");
  if (!Number.isFinite(retentionMs) || retentionMs < 1) throw new Error("retentionMs must be positive.");
  const seen = new Map();
  let queue = Promise.resolve();
  let initialized = false;

  async function persist() {
    await mkdirImpl(path.dirname(filePath), { recursive: true });
    const temporary = filePath + "." + crypto.randomUUID() + ".tmp";
    try {
      await writeFileImpl(temporary, JSON.stringify({ version: VERSION, entries: [...seen].map(([id, timestamp]) => ({ id, timestamp })) }), { encoding: "utf8", mode: 0o600 });
      await renameImpl(temporary, filePath);
    } catch (error) {
      await unlinkImpl(temporary).catch(() => {});
      throw error;
    }
  }

  async function initialize() {
    if (initialized) return;
    let parsed;
    try {
      parsed = JSON.parse(await readFileImpl(filePath, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") { initialized = true; return; }
      if (error instanceof SyntaxError) { initialized = true; return; }
      throw error;
    }
    if (parsed?.version !== VERSION || !Array.isArray(parsed.entries)) throw new Error("Unsupported UIXT request guard store format.");
    const cutoff = now() - retentionMs;
    for (const entry of parsed.entries) {
      if (entry && typeof entry.id === "string" && REQUEST_ID.test(entry.id)
        && Number.isFinite(entry.timestamp) && entry.timestamp >= cutoff && entry.timestamp <= now()) {
        seen.set(entry.id, entry.timestamp);
      }
    }
    while (seen.size > maxEntries) seen.delete(seen.keys().next().value);
    initialized = true;
    await persist();
  }

  function serialize(task) {
    const next = queue.then(task, task);
    queue = next.catch(() => {});
    return next;
  }

  return {
    initialize: () => serialize(initialize),
    claim(requestId) {
      if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) throw new Error("A valid UIXT requestId is required.");
      return serialize(async () => {
        if (!initialized) await initialize();
        const timestamp = now();
        const cutoff = timestamp - retentionMs;
        for (const [id, createdAt] of seen) if (createdAt < cutoff) seen.delete(id);
        if (seen.has(requestId)) return false;
        seen.set(requestId, timestamp);
        while (seen.size > maxEntries) seen.delete(seen.keys().next().value);
        try {
          await persist();
        } catch (error) {
          seen.delete(requestId);
          throw error;
        }
        return true;
      });
    },
    has(requestId) { return seen.has(requestId); },
    get size() { return seen.size; },
  };
}
