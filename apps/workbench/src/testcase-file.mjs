import { realpath, stat, readFile } from "node:fs/promises";
import path from "node:path";

export const MAX_TESTCASE_BYTES = 1024 * 1024;

export function validateTestcaseContent(content) {
  if (typeof content !== "string") throw new Error("Testcase content must be text.");
  if (content.includes("\0")) throw new Error("Testcase content contains a NUL character.");
  if (Buffer.byteLength(content, "utf8") > MAX_TESTCASE_BYTES) {
    throw new Error("Testcase content exceeds the 1 MB limit.");
  }
  return content;
}

export async function readWorkspaceTestcase(workspace, relativePath) {
  if (typeof relativePath !== "string" || !relativePath.trim() || relativePath.includes("\0") || path.isAbsolute(relativePath)) {
    throw new Error("Use a relative testcase path inside the workspace.");
  }
  const normalized = path.normalize(relativePath);
  if (normalized === ".." || normalized.startsWith(`..${path.sep}`)) {
    throw new Error("Path escapes the workspace.");
  }
  if (![".yaml", ".yml", ".json"].includes(path.extname(normalized).toLowerCase())) {
    throw new Error("Only YAML and JSON HttpRunner testcase files can be opened.");
  }
  const rootReal = await realpath(workspace);
  const fileReal = await realpath(path.resolve(rootReal, normalized));
  if (!fileReal.startsWith(rootReal + path.sep)) throw new Error("Resolved testcase is outside the workspace.");
  const info = await stat(fileReal);
  if (!info.isFile() || info.size > MAX_TESTCASE_BYTES) throw new Error("Testcase is not a regular file or exceeds the 1 MB limit.");
  const content = validateTestcaseContent(await readFile(fileReal, "utf8"));
  return { path: normalized.split(path.sep).join("/"), content, size: info.size, modifiedAt: info.mtime.toISOString() };
}
