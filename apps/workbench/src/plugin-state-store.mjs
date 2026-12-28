import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const EMPTY_STATE = Object.freeze({ schemaVersion: 1, enabled: [] });

function normalizeState(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.schemaVersion !== 1 || !Array.isArray(value.enabled)) {
    throw new Error("Plugin state file has an unsupported or invalid format.");
  }
  const enabled = [...new Set(value.enabled)];
  if (enabled.some(id => typeof id !== "string" || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(id))) {
    throw new Error("Plugin state contains an invalid plugin identifier.");
  }
  return { schemaVersion: 1, enabled: enabled.sort() };
}

/** Durable, atomic storage for plugin enablement; plugin code is never loaded here. */
export function createPluginStateStore({ filePath } = {}) {
  if (typeof filePath !== "string" || !filePath.trim()) throw new TypeError("Plugin state filePath is required.");
  let state = { ...EMPTY_STATE, enabled: [] };
  let initialized = false;
  let queue = Promise.resolve();

  async function initialize() {
    if (initialized) return snapshot();
    try {
      state = normalizeState(JSON.parse(await readFile(filePath, "utf8")));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      state = { ...EMPTY_STATE, enabled: [] };
    }
    initialized = true;
    return snapshot();
  }

  function snapshot() {
    return { schemaVersion: state.schemaVersion, enabled: [...state.enabled] };
  }

  function setEnabled(id, enabled) {
    if (!initialized) return Promise.reject(new Error("Plugin state store must be initialized before writing."));
    if (typeof id !== "string" || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(id) || typeof enabled !== "boolean") {
      return Promise.reject(new TypeError("Plugin state change is invalid."));
    }
    const operation = queue.catch(() => {}).then(async () => {
      const nextEnabled = new Set(state.enabled);
      if (enabled) nextEnabled.add(id); else nextEnabled.delete(id);
      const next = { schemaVersion: 1, enabled: [...nextEnabled].sort() };
      const directory = path.dirname(filePath);
      await mkdir(directory, { recursive: true });
      const temporaryPath = path.join(directory, `.${path.basename(filePath)}.${crypto.randomUUID()}.tmp`);
      try {
        await writeFile(temporaryPath, JSON.stringify(next, null, 2) + "\n", { encoding: "utf8", flag: "wx", mode: 0o600 });
        await rename(temporaryPath, filePath);
        state = next;
      } finally {
        await rm(temporaryPath, { force: true }).catch(() => {});
      }
      return snapshot();
    });
    queue = operation;
    return operation;
  }

  return Object.freeze({ initialize, snapshot, setEnabled });
}
