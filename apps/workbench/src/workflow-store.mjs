import { mkdir, readFile, readdir, rename, lstat, writeFile } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { normalizeWorkflow } from "../../../packages/workflow-model/src/index.mjs";

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_BYTES = 1024 * 1024;

function fileFor(root, id) {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) throw new TypeError("Workflow id must be 1-64 safe characters.");
  return path.join(root, id + ".json");
}

async function ensureRoot(root) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Workflow storage root must be a real directory.");
}

export async function listStoredWorkflows(root) {
  await ensureRoot(root);
  const entries = await readdir(root, { withFileTypes: true });
  const items = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const id = entry.name.slice(0, -5);
    if (!ID_PATTERN.test(id)) continue;
    try {
      const item = await readStoredWorkflow(root, id);
      items.push({ id: item.id, name: item.name, description: item.description || "", nodeCount: item.nodes.length, updatedAt: item.updatedAt || null });
    } catch { /* Ignore corrupt files in the listing; direct reads report errors. */ }
  }
  return items.sort((a, b) => a.name.localeCompare(b.name));
}

export async function readStoredWorkflow(root, id) {
  await ensureRoot(root);
  const file = fileFor(root, id);
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Workflow entry must be a regular file.");
  if (info.size > MAX_BYTES) throw new Error("Stored workflow exceeds the size limit.");
  const parsed = JSON.parse(await readFile(file, "utf8"));
  return normalizeWorkflow(parsed);
}

export async function saveStoredWorkflow(root, workflow) {
  const normalized = normalizeWorkflow(workflow);
  const serialized = JSON.stringify({ ...normalized, updatedAt: new Date().toISOString() }, null, 2) + "\n";
  if (Buffer.byteLength(serialized, "utf8") > MAX_BYTES) throw new Error("Workflow exceeds the storage size limit.");
  await ensureRoot(root);
  const destination = fileFor(root, normalized.id);
  try {
    const info = await lstat(destination);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Workflow entry must be a regular file.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const temporary = path.join(root, "." + normalized.id + "." + crypto.randomUUID() + ".tmp");
  try {
    await writeFile(temporary, serialized, { flag: "wx", mode: 0o600 });
    await rename(temporary, destination);
  } catch (error) {
    const { unlink } = await import("node:fs/promises");
    await unlink(temporary).catch(() => {});
    throw error;
  }
  return readStoredWorkflow(root, normalized.id);
}

export async function deleteStoredWorkflow(root, id) {
  await ensureRoot(root);
  const file = fileFor(root, id);
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Workflow entry must be a regular file.");
  const { unlink } = await import("node:fs/promises");
  await unlink(file);
  return { deleted: id };
}
