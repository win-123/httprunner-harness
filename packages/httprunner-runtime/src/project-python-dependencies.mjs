import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";

const MAX_REQUIREMENTS_BYTES = 256 * 1024;
const PACKAGE_REQUIREMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\[[A-Za-z0-9._,-]+\])?(?:\s*(?:===|==|~=|!=|<=|>=|<|>)\s*[A-Za-z0-9.*+!_-]+(?:\s*,\s*(?:===|==|~=|!=|<=|>=|<|>)\s*[A-Za-z0-9.*+!_-]+)*)?$/;

function validateRelativePath(value) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0") || value.includes("\\")) {
    throw new TypeError("A workspace-relative requirements file path is required.");
  }
  if (path.isAbsolute(value) || value.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("Requirements file path must stay inside the project workspace.");
  }
  if (path.posix.normalize(value) !== value) throw new Error("Requirements file path is not normalized.");
  return value;
}

/**
 * Inspect a project's requirements file without installing or executing anything.
 * Only pinned/index-resolvable package specifiers are accepted; pip directives,
 * URLs, local paths, editable installs, includes and nested files are rejected.
 */
export async function inspectProjectPythonRequirements(projectRoot, relativePath = "requirements.txt") {
  const relative = validateRelativePath(relativePath);
  const root = await realpath(projectRoot);
  let current = root;
  const parts = relative.split("/");
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    const info = await lstat(current);
    if (info.isSymbolicLink()) throw new Error("Symbolic links are not allowed in project dependency paths.");
    if (index < parts.length - 1 && !info.isDirectory()) throw new Error("Requirements file parent must be a directory.");
    if (index === parts.length - 1 && !info.isFile()) throw new Error("Requirements file must be a regular file.");
  }
  const info = await lstat(current);
  if (info.size > MAX_REQUIREMENTS_BYTES) throw new Error("Requirements file exceeds the 256 KiB limit.");
  const bytes = await readFile(current);
  let content;
  try { content = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new Error("Requirements file must contain valid UTF-8 text."); }
  if (content.includes("\0")) throw new Error("Requirements file contains a NUL byte.");
  const requirements = [];
  for (const [index, raw] of content.replace(/^\uFEFF/, "").split(/\r?\n/).entries()) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    if (!PACKAGE_REQUIREMENT.test(line)) {
      throw new Error("Unsupported requirements syntax on line " + (index + 1) + ". Use package names and version specifiers only; pip options, URLs, local paths, includes and editable installs are not accepted.");
    }
    requirements.push(line);
  }
  if (requirements.length > 500) throw new Error("Requirements file contains more than 500 package entries.");
  return {
    path: relative,
    bytes: info.size,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    requirements,
    count: requirements.length,
    installRequired: requirements.length > 0,
    installSupported: false,
    message: requirements.length
      ? "Dependencies were inspected only. Installation is not yet enabled; no packages were installed."
      : "No project-specific Python dependencies were found.",
  };
}

export const PROJECT_PYTHON_DEPENDENCY_LIMITS = Object.freeze({
  maxFileBytes: MAX_REQUIREMENTS_BYTES,
  maxPackages: 500,
});
