import { mkdir, readFile, rename, unlink, writeFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const VERSION = 1;
const TYPES = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
]);
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 250 * 1024 * 1024;
const MAX_RECORDS = 500;
const MAX_INDEX_BYTES = 2 * 1024 * 1024;
const DEFAULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function boundedText(value, max = 160) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

function validIsoTimestamp(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function matchesImageSignature(bytes, mimeType) {
  if (mimeType === "image/png") {
    return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  if (mimeType === "image/jpeg") {
    return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8
      && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
  }
  if (mimeType === "image/webp") {
    return bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF"
      && bytes.toString("ascii", 8, 12) === "WEBP";
  }
  return false;
}

function safeMetadata(input, id, mimeType, bytes, now) {
  const device = input.device && ["android", "ios"].includes(input.device.platform)
    ? { platform: input.device.platform, serial: boundedText(input.device.serial, 160) }
    : null;
  return {
    id,
    mimeType,
    bytes,
    capturedAt: boundedText(input.capturedAt, 40) || now(),
    runId: boundedText(input.runId, 80),
    operationId: boundedText(input.operationId, 80),
    requestId: boundedText(input.requestId, 100),
    workflowId: boundedText(input.workflowId, 80),
    workflowStepId: boundedText(input.workflowStepId, 80),
    sessionId: boundedText(input.sessionId, 160),
    toolName: boundedText(input.toolName, 120),
    device,
  };
}

export function createUixtScreenshotStore({
  root,
  now = () => new Date().toISOString(),
  maxImageBytes = MAX_IMAGE_BYTES,
  maxTotalBytes = MAX_TOTAL_BYTES,
  maxRecords = MAX_RECORDS,
  retentionMs = DEFAULT_RETENTION_MS,
} = {}) {
  if (typeof root !== "string" || !root) throw new TypeError("root is required.");
  if (!Number.isInteger(maxImageBytes) || maxImageBytes < 1 || maxImageBytes > MAX_IMAGE_BYTES) throw new RangeError("Invalid screenshot size limit.");
  if (!Number.isInteger(maxTotalBytes) || maxTotalBytes < maxImageBytes || maxTotalBytes > MAX_TOTAL_BYTES) throw new RangeError("Invalid screenshot storage limit.");
  if (!Number.isInteger(maxRecords) || maxRecords < 1 || maxRecords > MAX_RECORDS) throw new RangeError("Invalid screenshot record limit.");
  if (!Number.isFinite(retentionMs) || retentionMs < 60_000) throw new RangeError("Invalid screenshot retention period.");
  const imageRoot = path.join(root, "images");
  const indexPath = path.join(root, "index.json");
  const backupIndexPath = indexPath + ".bak";
  let queue = Promise.resolve();
  const serialize = task => {
    const next = queue.then(task, task);
    queue = next.catch(() => {});
    return next;
  };
  const imagePath = (id, mimeType) => {
    if (!ID_PATTERN.test(id)) throw new Error("Invalid screenshot id.");
    const ext = TYPES.get(mimeType);
    if (!ext) throw new Error("Unsupported screenshot media type.");
    return path.join(imageRoot, id + "." + ext);
  };
  function parseIndex(raw, source) {
    if (Buffer.byteLength(raw, "utf8") > MAX_INDEX_BYTES) throw new Error(`Screenshot index ${source} exceeds the storage limit.`);
    const parsed = JSON.parse(raw);
    if (parsed?.version !== VERSION || !Array.isArray(parsed.items)) throw new Error(`Unsupported UIXT screenshot index in ${source}.`);
    const seen = new Set();
    const items = [];
    for (const item of parsed.items) {
      if (!item || typeof item.id !== "string" || !ID_PATTERN.test(item.id) || seen.has(item.id)
        || !TYPES.has(item.mimeType) || !Number.isSafeInteger(item.bytes) || item.bytes < 1 || item.bytes > MAX_IMAGE_BYTES
        || !validIsoTimestamp(item.capturedAt)) continue;
      if (item.device != null && (!item.device || !["android", "ios"].includes(item.device.platform)
        || typeof item.device.serial !== "string" || !item.device.serial.trim() || item.device.serial.length > 160)) continue;
      seen.add(item.id);
      items.push({
        id: item.id, mimeType: item.mimeType, bytes: item.bytes, capturedAt: item.capturedAt,
        runId: boundedText(item.runId, 80), operationId: boundedText(item.operationId, 80),
        requestId: boundedText(item.requestId, 100), workflowId: boundedText(item.workflowId, 80),
        workflowStepId: boundedText(item.workflowStepId, 80), sessionId: boundedText(item.sessionId, 160),
        toolName: boundedText(item.toolName, 120),
        device: item.device ? { platform: item.device.platform, serial: item.device.serial } : null,
      });
      if (items.length >= MAX_RECORDS) break;
    }
    return items;
  }
  async function loadIndex() {
    try {
      return parseIndex(await readFile(indexPath, "utf8"), "primary file");
    } catch (primaryError) {
      try {
        return parseIndex(await readFile(backupIndexPath, "utf8"), "backup file");
      } catch (backupError) {
        if (primaryError.code === "ENOENT" && backupError.code === "ENOENT") return [];
        throw new Error("Screenshot index is corrupt and backup recovery failed: " + backupError.message, { cause: primaryError });
      }
    }
  }
  async function writeIndexFile(target, serialized) {
    const temp = target + "." + crypto.randomUUID() + ".tmp";
    try {
      await writeFile(temp, serialized, { encoding: "utf8", mode: 0o600, flag: "wx" });
      await rename(temp, target);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }
  async function saveIndex(items) {
    const serialized = JSON.stringify({ version: VERSION, items }, null, 2) + "\n";
    if (Buffer.byteLength(serialized, "utf8") > MAX_INDEX_BYTES) throw new Error("Screenshot index exceeds the storage limit.");
    await writeIndexFile(backupIndexPath, serialized);
    await writeIndexFile(indexPath, serialized);
  }
  async function removeItems(items, keep) {
    const removed = items.filter(item => !keep.has(item.id));
    for (const item of removed) await unlink(imagePath(item.id, item.mimeType)).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
  async function prune(items, incomingBytes = 0) {
    const cutoff = Date.parse(now()) - retentionMs;
    const candidates = [...items].sort((a, b) => String(a.capturedAt).localeCompare(String(b.capturedAt)));
    const kept = candidates.filter(item => !(Number.isFinite(Date.parse(item.capturedAt)) && Date.parse(item.capturedAt) < cutoff));
    let totalBytes = kept.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0);
    while (kept.length && (
      (incomingBytes > 0 ? kept.length >= maxRecords : kept.length > maxRecords)
      || totalBytes + incomingBytes > maxTotalBytes
    )) {
      const item = kept.shift();
      totalBytes -= Number(item.bytes) || 0;
    }
    return kept;
  }
  return {
    initialize() {
      return serialize(async () => {
        await mkdir(imageRoot, { recursive: true, mode: 0o700 });
        const items = await loadIndex();
        const indexedFiles = new Set();
        const missingFiles = [];
        const invalidFiles = [];
        for (const item of items) {
          const file = imagePath(item.id, item.mimeType);
          indexedFiles.add(path.basename(file));
          try {
            const info = await stat(file);
            if (!info.isFile() || info.size !== item.bytes) {
              invalidFiles.push({ id: item.id, reason: "size-or-file-type-mismatch" });
            } else {
              const bytes = await readFile(file);
              if (!matchesImageSignature(bytes, item.mimeType)) {
                invalidFiles.push({ id: item.id, reason: "image-signature-mismatch" });
              }
            }
          } catch (error) {
            if (error.code === "ENOENT") missingFiles.push({ id: item.id, reason: "image-file-missing" });
            else throw error;
          }
        }
        const directoryEntries = await readdir(imageRoot, { withFileTypes: true });
        const orphanFiles = directoryEntries
          .filter(entry => entry.isFile() && /\.(?:png|jpg|webp)$/i.test(entry.name) && !indexedFiles.has(entry.name))
          .map(entry => ({ file: entry.name, reason: "image-not-in-index" }));
        const staleTemporaryFiles = directoryEntries
          .filter(entry => entry.isFile() && entry.name.endsWith(".tmp"))
          .map(entry => ({ file: entry.name, reason: "incomplete-temporary-write" }));
        const missingIds = new Set(missingFiles.map(item => item.id));
        const invalidIds = new Set(invalidFiles.map(item => item.id));
        const consistentItems = items.filter(item => !missingIds.has(item.id) && !invalidIds.has(item.id));
        const kept = await prune(consistentItems);
        await saveIndex(kept);
        await removeItems(items, new Set(kept.map(item => item.id)));
        for (const file of [...orphanFiles, ...staleTemporaryFiles].map(item => item.file)) {
          await unlink(path.join(imageRoot, file)).catch(error => {
            if (error.code !== "ENOENT") throw error;
          });
        }
        return {
          count: kept.length,
          diagnostics: {
            missingFiles, invalidFiles, orphanFiles, staleTemporaryFiles,
          },
        };
      });
    },
    save({ data, mimeType, ...metadata }) {
      return serialize(async () => {
        const ext = TYPES.get(mimeType);
        if (!ext) throw new Error("Only PNG, JPEG and WebP screenshots are supported.");
        if (typeof data !== "string" || !data || data.length > Math.ceil(maxImageBytes * 4 / 3) + 8
          || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) {
          throw new Error("Screenshot data must be valid base64.");
        }
        const bytes = Buffer.from(data, "base64");
        if (!bytes.length || bytes.length > maxImageBytes || bytes.toString("base64") !== data) throw new Error("Screenshot exceeds the allowed size or has invalid encoding.");
        if (!matchesImageSignature(bytes, mimeType)) throw new Error("Screenshot bytes do not match the declared media type.");
        const capturedAt = metadata.capturedAt ?? now();
        if (!validIsoTimestamp(capturedAt)) throw new Error("Screenshot capturedAt must be a valid ISO timestamp.");
        const items = await loadIndex();
        const kept = await prune(items, bytes.length);
        const id = crypto.randomUUID();
        const record = safeMetadata({ ...metadata, capturedAt }, id, mimeType, bytes.length, now);
        const target = imagePath(id, mimeType);
        const temp = target + "." + crypto.randomUUID() + ".tmp";
        try {
          await writeFile(temp, bytes, { mode: 0o600, flag: "wx" });
          await rename(temp, target);
          await saveIndex([...kept, record]);
          await removeItems(items, new Set([...kept, record].map(item => item.id)));
        } catch (error) {
          await unlink(temp).catch(() => {});
          throw error;
        }
        return { ...record, url: "/api/mcp/uixt/screenshots/" + id };
      });
    },
    list({ runId, operationId, workflowId, workflowStepId, sessionId, limit = 100, offset = 0 } = {}) {
      return serialize(async () => {
        if (!Number.isInteger(limit) || limit < 1 || limit > 500 || !Number.isInteger(offset) || offset < 0) throw new Error("Invalid screenshot pagination.");
        const items = await loadIndex();
        const filtered = items.filter(item =>
          (!runId || item.runId === runId) &&
          (!operationId || item.operationId === operationId) &&
          (!workflowId || item.workflowId === workflowId) &&
          (!workflowStepId || item.workflowStepId === workflowStepId) &&
          (!sessionId || item.sessionId === sessionId)
        ).sort((a, b) => String(b.capturedAt).localeCompare(String(a.capturedAt)));
        return { total: filtered.length, limit, offset, items: filtered.slice(offset, offset + limit).map(item => ({ ...item, url: "/api/mcp/uixt/screenshots/" + item.id })) };
      });
    },
    read(id) {
      return serialize(async () => {
        const item = (await loadIndex()).find(record => record.id === id);
        if (!item) return null;
        const file = imagePath(item.id, item.mimeType);
        const bytes = await readFile(file);
        if (bytes.length !== item.bytes || !matchesImageSignature(bytes, item.mimeType)) {
          throw new Error("Screenshot file integrity check failed.");
        }
        return { metadata: { ...item }, bytes };
      });
    },
    delete(id) {
      return serialize(async () => {
        const items = await loadIndex();
        const item = items.find(record => record.id === id);
        if (!item) return false;
        await saveIndex(items.filter(record => record.id !== id));
        await unlink(imagePath(item.id, item.mimeType)).catch(error => { if (error.code !== "ENOENT") throw error; });
        return true;
      });
    },
  };
}
