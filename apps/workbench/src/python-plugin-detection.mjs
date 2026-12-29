import path from "node:path";
import { stat } from "node:fs/promises";

/**
 * Mirrors HttpRunner's debugtalk.py lookup for a selected testcase: start at
 * the testcase directory and walk upward, stopping at the Workbench workspace.
 */
export async function requiresPythonRuntimeForRun(cwd, args = []) {
  if (typeof cwd !== "string" || !cwd) return false;
  const root = path.resolve(cwd);
  const testcaseArg = Array.isArray(args) && typeof args[0] === "string" && args[0] && !args[0].startsWith("-")
    ? args[0]
    : null;
  let current = root;
  if (testcaseArg) {
    const selectedPath = path.resolve(root, testcaseArg);
    const relative = path.relative(root, selectedPath);
    if (relative && (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))) {
      return false;
    }
    current = selectedPath;
    try {
      if (!(await stat(current)).isDirectory()) current = path.dirname(current);
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      current = path.dirname(current);
    }
  }

  while (true) {
    // HttpRunner prefers a compiled plugin in the same directory over Python.
    // Stop at the first plugin found so we do not initialize Python when the
    // selected plugin is debugtalk.bin or debugtalk.so.
    for (const name of ["debugtalk.bin", "debugtalk.py", "debugtalk.so"]) {
      try {
        if ((await stat(path.join(current, name))).isFile()) return name === "debugtalk.py";
      } catch (error) {
        if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      }
    }
    if (current === root) return false;
    const parent = path.dirname(current);
    if (parent === current || !parent.startsWith(root + path.sep)) current = root;
    else current = parent;
  }
}
