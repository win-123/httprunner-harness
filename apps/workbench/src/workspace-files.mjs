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
