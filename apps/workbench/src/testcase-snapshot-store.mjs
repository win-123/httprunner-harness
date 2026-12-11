import { mkdir, readFile, rename, rm, stat, writeFile, readdir } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";

export const MAX_TESTCASE_SNAPSHOT_BYTES = 1024 * 1024;\nexport const DEFAULT_TESTCASE_SNAPSHOT_QUOTA_BYTES = 100 * 1024 * 1024;
const EXTENSIONS = new Set([".yaml", ".yml", ".json"]);

function sha256(content) {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function validateRevision(revision) {
  if (!revision || typeof revision !== "object"
    || typeof revision.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(revision.sha256)
    || !EXTENSIONS.has(revision.extension)) {
    throw new Error("Invalid testcase snapshot revision.");
  }
  return revision;
}

export function createTestcaseSnapshotStore({ root }) {
  const storageRoot = path.resolve(root);
  async function initialize() {
    await mkdir(storageRoot, { recursive: true, mode: 0o700 });
    return { root: storageRoot };
  }
  function filePath(revision) {
    const safe = validateRevision(revision);
    return path.join(storageRoot, safe.sha256 + safe.extension);
  }
  async function save({ content, extension, expectedSha256 }) {
    if (typeof content !== "string" || Buffer.byteLength(content, "utf8") > MAX_TESTCASE_SNAPSHOT_BYTES || content.includes("\0")) {
      throw new Error("Testcase snapshot exceeds the 1 MB limit or contains invalid text.");
    }
    if (!EXTENSIONS.has(extension)) throw new Error("Unsupported testcase snapshot extension.");
    const actualSha256 = sha256(content);
    if (expectedSha256 && actualSha256 !== expectedSha256) throw new Error("Testcase snapshot SHA-256 does not match the executed revision.");
    const revision = { sha256: actualSha256, extension };
    const target = filePath(revision);
    try {
      const existing = await readFile(target, "utf8");
      if (sha256(existing) !== actualSha256) throw new Error("Existing testcase snapshot failed integrity verification.");
      return { ...revision, size: Buffer.byteLength(existing, "utf8") };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const temporary = path.join(storageRoot, "." + randomUUID() + ".tmp");
    try {
      await writeFile(temporary, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      if (error.code !== "EEXIST") throw error;
      const existing = await readFile(target, "utf8");
      if (sha256(existing) !== actualSha256) throw new Error("Concurrent testcase snapshot failed integrity verification.");
    }
    return { ...revision, size: Buffer.byteLength(content, "utf8") };
  }
  async function prune({ referenced = [], maxBytes = DEFAULT_TESTCASE_SNAPSHOT_QUOTA_BYTES } = {}) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error("Snapshot quota must be a non-negative safe integer.");
    const keep = new Set(referenced.map(item => {
      validateRevision(item);
      return item.sha256 + item.extension;
    }));
    const entries = await readdir(storageRoot, { withFileTypes: true });
    const snapshots = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const match = entry.name.match(/^([a-f0-9]{64})(\\.yaml|\\.yml|\\.json)$/);
      if (!match) continue;
      const info = await stat(path.join(storageRoot, entry.name));
      snapshots.push({ name: entry.name, size: info.size, mtimeMs: info.mtimeMs, referenced: keep.has(entry.name) });
    }
    let totalBytes = snapshots.reduce((sum, item) => sum + item.size, 0);
    let removed = 0;
    for (const item of snapshots.filter(item => !item.referenced).sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (totalBytes <= maxBytes) break;
      await rm(path.join(storageRoot, item.name), { force: true });
      totalBytes -= item.size;
      removed += 1;
    }
    return { totalBytes, maxBytes, removed, overQuota: totalBytes > maxBytes, retainedReferenced: snapshots.filter(item => item.referenced).length };
  }
  async function read(revision) {
    const target = filePath(revision);
    const info = await stat(target);
    if (!info.isFile() || info.size > MAX_TESTCASE_SNAPSHOT_BYTES) throw new Error("Testcase snapshot is unavailable or exceeds the size limit.");
    const content = await readFile(target, "utf8");
    if (sha256(content) !== revision.sha256) throw new Error("Testcase snapshot integrity check failed.");
    return { content, sha256: revision.sha256, extension: revision.extension, size: info.size };
  }
  return { initialize, save, read, prune };
}
