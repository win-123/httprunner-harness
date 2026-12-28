import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";

const MAX_HASH_BYTES = 100 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 256 * 1024;
const HIDDEN_NAMES = new Set([".git", "node_modules", "dist", "build", "venv"]);
const TEXT_TYPES = new Map([
  [".txt", "text/plain"], [".log", "text/plain"], [".md", "text/markdown"],
  [".json", "application/json"], [".yaml", "text/yaml"], [".yml", "text/yaml"],
  [".csv", "text/csv"], [".xml", "application/xml"], [".ini", "text/plain"],
  [".toml", "text/plain"], [".sh", "text/plain"], [".py", "text/plain"],
]);

function normalizeRelativePath(input) {
  if (typeof input !== "string" || input.includes("\0")) {
    throw new Error("A workspace-relative path is required.");
  }
  if (path.isAbsolute(input)) throw new Error("Absolute paths are not allowed.");
  if (input.includes("\\")) throw new Error("A workspace-relative path is required.");
  const parts = input.split("/");
  if (parts.some(part => part === "..")) throw new Error("Path escapes the workspace.");
  const normalized = path.posix.normalize(input || ".");
  if (normalized === ".." || normalized.startsWith("../")) throw new Error("Path escapes the workspace.");
  return normalized;
}

async function resolveWorkspacePath(workspaceRoot, input, { allowRoot = false } = {}) {
  const relative = normalizeRelativePath(input);
  if (relative === "." && !allowRoot) throw new Error("A file path is required.");
  const root = await realpath(workspaceRoot);
  const candidate = path.resolve(root, relative);
  if (candidate !== root && !candidate.startsWith(root + path.sep)) throw new Error("Path escapes the workspace.");
  const resolved = await realpath(candidate);
  if (resolved !== candidate || (resolved !== root && !resolved.startsWith(root + path.sep))) {
    throw new Error("Symbolic links are not allowed in workspace file paths.");
  }
  return { root, relative, absolute: resolved };
}

export async function listWorkspaceFiles(workspaceRoot, input = ".") {
  const target = await resolveWorkspacePath(workspaceRoot, input, { allowRoot: true });
  const info = await lstat(target.absolute);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("The requested workspace path is not a directory.");
  const entries = await readdir(target.absolute, { withFileTypes: true });
  const items = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".") || HIDDEN_NAMES.has(entry.name) || entry.isSymbolicLink()) continue;
    const absolute = path.join(target.absolute, entry.name);
    const childRelative = target.relative === "." ? entry.name : target.relative + "/" + entry.name;
    const childInfo = await lstat(absolute);
    if (childInfo.isDirectory()) {
      items.push({ name: entry.name, path: childRelative, type: "directory" });
    } else if (childInfo.isFile()) {
      items.push({
        name: entry.name, path: childRelative, type: "file",
        bytes: childInfo.size, modifiedAt: childInfo.mtime.toISOString(),
      });
    }
  }
  items.sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1);
  return { path: target.relative === "." ? "" : target.relative, items };
}

export async function readWorkspaceFile(workspaceRoot, input) {
  const target = await resolveWorkspacePath(workspaceRoot, input);
  const info = await lstat(target.absolute);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("The requested workspace path is not a regular file.");
  const extension = path.extname(target.absolute).toLowerCase();
  const contentType = TEXT_TYPES.get(extension) || "application/octet-stream";
  const result = {
    name: path.basename(target.absolute), path: target.relative, bytes: info.size,
    modifiedAt: info.mtime.toISOString(), contentType,
    sha256: null, preview: null, previewTruncated: false,
  };
  if (info.size <= MAX_HASH_BYTES) {
    const bytes = await readFile(target.absolute);
    result.sha256 = createHash("sha256").update(bytes).digest("hex");
    if (TEXT_TYPES.has(extension)) {
      const preview = bytes.subarray(0, MAX_PREVIEW_BYTES);
      result.preview = preview.toString("utf8");
      result.previewTruncated = bytes.length > MAX_PREVIEW_BYTES;
    }
  }
  return result;
}

export const WORKSPACE_FILE_LIMITS = Object.freeze({
  maxHashBytes: MAX_HASH_BYTES,
  maxPreviewBytes: MAX_PREVIEW_BYTES,
});


const HAR_STATIC_RESOURCE = /\.(?:avif|bmp|css|eot|gif|ico|jpe?g|js|map|mp[34]|otf|png|svg|ttf|webm|webp|woff2?)(?:$|[?#])/i;
const HAR_ANALYTICS_HOST = /(?:^|\.)(?:google-analytics\.com|googletagmanager\.com|doubleclick\.net|segment\.io|amplitude\.com|mixpanel\.com)$/i;

/**
 * Parse a HAR archive into a safe, display-oriented request inventory.
 * Every valid entry remains selectable; suggestions never silently remove requests.
 */
export function inspectHarRequests(raw) {
  let archive;
  try { archive = typeof raw === "string" ? JSON.parse(raw) : raw; }
  catch (error) { throw new Error("HAR 文件不是合法 JSON：" + error.message); }
  const entries = archive?.log?.entries;
  if (!Array.isArray(entries)) throw new Error("HAR 文件缺少 log.entries 请求列表。");
  if (entries.length > 100_000) throw new Error("HAR 请求数量超过 100000 条安全上限。");
  const seen = new Map();
  const requests = entries.map((entry, index) => {
    const request = entry?.request;
    if (!request || typeof request !== "object" || typeof request.method !== "string" || typeof request.url !== "string") {
      return { index, valid: false, method: "?", url: "", host: "", pathname: "", status: null, mimeType: "", resourceType: "", time: null, duplicateCount: 1, suggested: false, suggestion: "请求结构不完整，无法转换" };
    }
    let parsed;
    try { parsed = new URL(request.url); }
    catch { return { index, valid: false, method: request.method.toUpperCase().slice(0, 20), url: request.url.slice(0, 4096), host: "", pathname: "", status: entry.response?.status ?? null, mimeType: "", resourceType: "", time: Number.isFinite(entry.time) ? entry.time : null, duplicateCount: 1, suggested: false, suggestion: "URL 无效，无法转换" }; }
    const method = request.method.toUpperCase().slice(0, 20);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { index, valid: false, method, url: request.url.slice(0, 4096), host: parsed.host, pathname: parsed.pathname, status: Number.isInteger(entry.response?.status) ? entry.response.status : null, mimeType: "", resourceType: String(entry._resourceType || entry.resourceType || "").slice(0, 40), time: Number.isFinite(entry.time) ? entry.time : null, duplicateCount: 1, suggested: false, suggestion: "仅支持 HTTP/HTTPS 请求，无法转换" };
    }
    const url = parsed.toString().slice(0, 4096);
    const resourceType = String(entry._resourceType || entry.resourceType || "").slice(0, 40);
    const mimeType = String(entry.response?.content?.mimeType || "").slice(0, 160);
    const key = method + " " + url;
    const duplicateCount = (seen.get(key) || 0) + 1;
    seen.set(key, duplicateCount);
    const isStatic = HAR_STATIC_RESOURCE.test(parsed.pathname);
    const isAnalytics = HAR_ANALYTICS_HOST.test(parsed.hostname);
    const isOptions = method === "OPTIONS";
    const suggested = !(isStatic || isAnalytics || isOptions);
    const reasons = [isOptions ? "OPTIONS 预检请求" : "", isStatic ? "静态资源请求" : "", isAnalytics ? "常见统计/埋点域名" : ""].filter(Boolean);
    return {
      index, valid: true, method, url, host: parsed.host, pathname: parsed.pathname,
      status: Number.isInteger(entry.response?.status) ? entry.response.status : null,
      mimeType, resourceType,
      time: Number.isFinite(entry.time) ? entry.time : null,
      startedDateTime: typeof entry.startedDateTime === "string" ? entry.startedDateTime : "",
      duplicateCount, suggested, suggestion: reasons.join("；"),
    };
  });
  const hosts = [...new Set(requests.filter(item => item.valid).map(item => item.host))].sort();
  return {
    version: String(archive.log.version || "1.2"),
    total: entries.length,
    validCount: requests.filter(item => item.valid).length,
    suggestedCount: requests.filter(item => item.valid && item.suggested).length,
    hosts,
    requests,
  };
}

/** Return a HAR archive containing only the explicitly selected original entry indices. */
export function selectHarEntries(raw, selectedIndices) {
  let archive;
  try { archive = typeof raw === "string" ? JSON.parse(raw) : raw; }
  catch (error) { throw new Error("HAR 文件不是合法 JSON：" + error.message); }
  if (!archive?.log || !Array.isArray(archive.log.entries)) throw new Error("HAR 文件缺少 log.entries 请求列表。");
  if (!Array.isArray(selectedIndices) || selectedIndices.length === 0 || selectedIndices.length > archive.log.entries.length) {
    throw new Error("至少选择一个有效请求，且选择数量不能超过 HAR 请求总数。");
  }
  const unique = new Set();
  for (const index of selectedIndices) {
    if (!Number.isInteger(index) || index < 0 || index >= archive.log.entries.length || unique.has(index)) {
      throw new Error("请求选择列表包含重复或越界的请求索引。");
    }
    unique.add(index);
    const entry = archive.log.entries[index];
    if (!entry?.request || typeof entry.request.method !== "string" || typeof entry.request.url !== "string") {
      throw new Error("所选请求中包含无法转换的 HAR 条目（索引 " + index + "）。");
    }
    let parsedUrl;
    try { parsedUrl = new URL(entry.request.url); }
    catch { throw new Error("所选请求包含无效 URL（索引 " + index + "）。"); }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error("所选请求仅支持 HTTP/HTTPS 协议（索引 " + index + "）。");
    }
  }
  return {
    ...archive,
    log: {
      ...archive.log,
      entries: selectedIndices.slice().sort((a, b) => a - b).map(index => archive.log.entries[index]),
    },
  };
}
