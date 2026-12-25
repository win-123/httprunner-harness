import { readFile, realpath } from "node:fs/promises";
import path from "node:path";

const CONTENT_TYPES = Object.freeze({
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
});

export async function readWorkbenchAsset({ webRoot, requestPath }) {
  if (typeof webRoot !== "string" || typeof requestPath !== "string") {
    throw new TypeError("Workbench asset root and request path must be strings.");
  }
  let decodedPath;
  try { decodedPath = decodeURIComponent(requestPath); }
  catch { return null; }
  if (!decodedPath.startsWith("/") || decodedPath.includes("\\0")) return null;

  const extension = path.extname(decodedPath).toLowerCase();
  const contentType = CONTENT_TYPES[extension];
  if (!contentType) return null;

  const root = await realpath(webRoot);
  const candidate = path.resolve(root, "." + decodedPath);
  const relative = path.relative(root, candidate);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;

  let resolved;
  try { resolved = await realpath(candidate); }
  catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR" || error?.code === "EACCES") return null;
    throw error;
  }
  const realRelative = path.relative(root, resolved);
  if (!realRelative || realRelative.startsWith("..") || path.isAbsolute(realRelative)) return null;

  let content;
  try { content = await readFile(resolved); }
  catch (error) {
    if (error?.code === "ENOENT" || error?.code === "EISDIR" || error?.code === "EACCES") return null;
    throw error;
  }
  return { content, contentType };
}
