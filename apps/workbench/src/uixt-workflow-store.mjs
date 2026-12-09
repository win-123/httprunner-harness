import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const VERSION = 1;
const MAX_BYTES = 5 * 1024 * 1024;

export function createUixtWorkflowStore({ filePath, readFileImpl = readFile, mkdirImpl = mkdir, writeFileImpl = writeFile, renameImpl = rename, unlinkImpl = unlink } = {}) {
  if (typeof filePath !== "string" || !filePath) throw new TypeError("filePath is required.");
  let queue = Promise.resolve();
  const serialize = task => {
    const next = queue.then(task, task);
    queue = next.catch(() => {});
    return next;
  };
  return {
    async load() {
      return serialize(async () => {
        let raw;
        try { raw = await readFileImpl(filePath, "utf8"); }
        catch (error) { if (error.code === "ENOENT") return []; throw error; }
        if (Buffer.byteLength(raw, "utf8") > MAX_BYTES) throw new Error("UIXT workflow history exceeds the storage limit.");
        const parsed = JSON.parse(raw);
        if (parsed?.version !== VERSION || !Array.isArray(parsed.workflows)) throw new Error("Unsupported UIXT workflow history format.");
        return parsed.workflows.filter(item => item && typeof item.id === "string" && Array.isArray(item.steps)).slice(-200);
      });
    },
    save(workflow) {
      return serialize(async () => {
        const current = await this.load();
        const next = [...current.filter(item => item.id !== workflow.id), structuredClone(workflow)].slice(-200);
        const serialized = JSON.stringify({ version: VERSION, workflows: next }, null, 2) + "\n";
        if (Buffer.byteLength(serialized, "utf8") > MAX_BYTES) throw new Error("UIXT workflow history exceeds the storage limit.");
        await mkdirImpl(path.dirname(filePath), { recursive: true, mode: 0o700 });
        const temporary = filePath + "." + crypto.randomUUID() + ".tmp";
        try {
          await writeFileImpl(temporary, serialized, { encoding: "utf8", mode: 0o600 });
          await renameImpl(temporary, filePath);
        } catch (error) {
          await unlinkImpl(temporary).catch(() => {});
          throw error;
        }
        return structuredClone(workflow);
      });
    },
  };
}
