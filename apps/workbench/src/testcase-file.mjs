import { realpath, stat, readFile, writeFile, rename, rm } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { parseDocument } from "yaml";

export const MAX_TESTCASE_BYTES = 1024 * 1024;

export function validateTestcaseContent(content) {
  if (typeof content !== "string") throw new Error("Testcase content must be text.");
  if (content.includes("\0")) throw new Error("Testcase content contains a NUL character.");
  if (Buffer.byteLength(content, "utf8") > MAX_TESTCASE_BYTES) {
    throw new Error("Testcase content exceeds the 1 MB limit.");
  }
  return content;
}

function digest(content) {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function inspectTestcaseContent(content, extension) {
  try {
    validateTestcaseContent(content);
    if (![".yaml", ".yml", ".json"].includes(extension)) throw new Error("Only YAML and JSON HttpRunner testcase files can be validated.");
    if (extension === ".json") {
      const value = JSON.parse(content);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("JSON testcase root must be an object.");
    } else {
      const document = parseDocument(content, { uniqueKeys: true, maxAliasCount: 100 });
      if (document.errors.length) {
        const error = document.errors[0];
        const position = error.linePos?.[0];
        return { valid: false, errors: [{ message: error.message, line: position?.line ?? null, column: position?.col ?? null }] };
      }
      const value = document.toJS({ maxAliasCount: 100 });
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("YAML testcase root must be an object.");
    }
    return { valid: true, errors: [] };
  } catch (error) {
    const position = /position (\d+)/i.exec(error.message);
    const coordinates = /line (\d+) column (\d+)/i.exec(error.message);
    let line = null, column = null;
    if (position) {
      const offset = Number(position[1]);
      const before = content.slice(0, offset);
      line = before.split("\n").length;
      column = offset - before.lastIndexOf("\n");
    } else if (coordinates) {
      line = Number(coordinates[1]);
      column = Number(coordinates[2]);
    } else if (extension === ".json" && error instanceof SyntaxError) {
      // Some Node versions omit JSON.parse offsets; expose an explicitly approximate fallback.
      line = 1;
      column = 1;
    }
    return { valid: false, errors: [{ message: error.message, line, column }] };
  }
}

function validateDocument(content, extension) {
  validateTestcaseContent(content);
  if (extension === ".json") {
    const value = JSON.parse(content);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("JSON testcase root must be an object.");
    return;
  }
  const document = parseDocument(content, { uniqueKeys: true, maxAliasCount: 100 });
  if (document.errors.length) throw new Error("Invalid YAML: " + document.errors[0].message);
  const value = document.toJS({ maxAliasCount: 100 });
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("YAML testcase root must be an object.");
}

async function resolveWorkspaceFile(workspace, relativePath) {
  if (typeof relativePath !== "string" || !relativePath.trim() || relativePath.includes("\0") || path.isAbsolute(relativePath)) {
    throw new Error("Use a relative testcase path inside the workspace.");
  }
  const normalized = path.normalize(relativePath);
  if (normalized === ".." || normalized.startsWith(`..${path.sep}`)) throw new Error("Path escapes the workspace.");
  const extension = path.extname(normalized).toLowerCase();
  if (![".yaml", ".yml", ".json"].includes(extension)) throw new Error("Only YAML and JSON HttpRunner testcase files can be opened.");
  const rootReal = await realpath(workspace);
  const fileReal = await realpath(path.resolve(rootReal, normalized));
  if (!fileReal.startsWith(rootReal + path.sep)) throw new Error("Resolved testcase is outside the workspace.");
  const info = await stat(fileReal);
  if (!info.isFile() || info.size > MAX_TESTCASE_BYTES) throw new Error("Testcase is not a regular file or exceeds the 1 MB limit.");
  return { normalized, fileReal, extension, info };
}

export async function readWorkspaceTestcase(workspace, relativePath) {
  const { normalized, fileReal, extension, info } = await resolveWorkspaceFile(workspace, relativePath);
  const content = validateTestcaseContent(await readFile(fileReal, "utf8"));
  return { path: normalized.split(path.sep).join("/"), content, size: info.size, modifiedAt: info.mtime.toISOString(), sha256: digest(content) };
}

export async function saveWorkspaceTestcase(workspace, relativePath, content, expectedSha256) {
  if (typeof expectedSha256 !== "string" || !/^[a-f0-9]{64}$/.test(expectedSha256)) {
    throw new Error("A valid source revision is required before saving.");
  }
  validateDocument(content, path.extname(String(relativePath || "")).toLowerCase());
  const { normalized, fileReal, extension, info } = await resolveWorkspaceFile(workspace, relativePath);
  validateDocument(content, extension);
  const current = await readFile(fileReal, "utf8");
  if (digest(current) !== expectedSha256) {
    const error = new Error("Testcase changed on disk. Reload it before saving to avoid overwriting newer content.");
    error.code = "TESTCASE_CONFLICT";
    throw error;
  }
  const tempPath = path.join(path.dirname(fileReal), ".harness-save-" + randomUUID() + extension);
  try {
    await writeFile(tempPath, content, { encoding: "utf8", mode: info.mode & 0o777, flag: "wx" });
    const latest = await readFile(fileReal, "utf8");
    if (digest(latest) !== expectedSha256) {
      const error = new Error("Testcase changed while saving. Reload it before trying again.");
      error.code = "TESTCASE_CONFLICT";
      throw error;
    }
    await rename(tempPath, fileReal);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
  const saved = await readWorkspaceTestcase(workspace, normalized);
  return saved;
}
