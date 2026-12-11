import { open, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { summarizeReport } from "./report-association.mjs";

const REPORT_EXTENSIONS = new Set([".html", ".htm", ".json", ".log"]);
const MAX_REPORT_BYTES = 5 * 1024 * 1024;

export async function listWorkspaceReports(workspace) {
  const workspaceRoot = path.resolve(workspace);
  const rootReal = await realpath(workspaceRoot);
  const reportsRoot = path.join(workspaceRoot, "reports");
  const output = [];

  async function walk(directory, depth = 0) {
    if (depth > 5) return;
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); } catch { return; }

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const candidate = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(candidate, depth + 1);
        continue;
      }
      if (!entry.isFile() || !REPORT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;

      let handle;
      try {
        const resolved = await realpath(candidate);
        if (!resolved.startsWith(rootReal + path.sep)) continue;
        handle = await open(resolved, "r");
        const before = await handle.stat();
        if (!before.isFile() || before.size > MAX_REPORT_BYTES) continue;
        const content = await handle.readFile();
        const after = await handle.stat();
        // Read and both metadata snapshots come from the same open file description.
        if (before.dev !== after.dev || before.ino !== after.ino
          || before.size !== after.size || before.mtimeMs !== after.mtimeMs
          || before.ctimeMs !== after.ctimeMs || content.length !== after.size) continue;
        const sha256 = crypto.createHash("sha256").update(content).digest("hex");
        output.push(summarizeReport(path.relative(workspaceRoot, resolved), after, sha256));
      } catch {
        // A report may be concurrently removed or become unreadable; omit it.
      } finally {
        await handle?.close().catch(() => {});
      }
    }
  }

  await walk(reportsRoot);
  return output.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}
