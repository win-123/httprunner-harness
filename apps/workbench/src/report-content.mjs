import { open, realpath } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const MAX_REPORT_BYTES = 5 * 1024 * 1024;

export async function readWorkspaceReportContent(workspace, relativePath) {
  const workspaceRoot = path.resolve(workspace);
  const candidate = path.resolve(workspaceRoot, relativePath);
  const rootReal = await realpath(workspaceRoot);
  const fileReal = await realpath(candidate);
  if (!fileReal.startsWith(rootReal + path.sep)) throw new Error("Resolved report is outside the workspace.");

  const handle = await open(fileReal, "r");
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size > MAX_REPORT_BYTES) {
      throw new Error("Report is not a readable file or exceeds the 5 MB limit.");
    }
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (before.dev !== after.dev || before.ino !== after.ino
      || before.size !== after.size || before.mtimeMs !== after.mtimeMs
      || before.ctimeMs !== after.ctimeMs || bytes.length !== after.size) {
      throw new Error("Report changed while it was being read; retry the request.");
    }
    return {
      content: bytes.toString("utf8"),
      size: after.size,
      sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    };
  } finally {
    await handle.close();
  }
}
