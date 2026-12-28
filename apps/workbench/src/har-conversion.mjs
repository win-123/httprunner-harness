import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { selectHarEntries } from "./workspace-files.mjs";

const MAX_HAR_BYTES = 20 * 1024 * 1024;

export async function createSelectedHarTempFile({ workspaceDir, sourceBytes, expectedSha256, selectedIndices }) {
  if (!Buffer.isBuffer(sourceBytes)) throw new TypeError("HAR source bytes must be a Buffer.");
  if (sourceBytes.length > MAX_HAR_BYTES) throw new Error("HAR 必须是小于 20 MiB 的普通文件。");
  const actualSha256 = createHash("sha256").update(sourceBytes).digest("hex");
  if (typeof expectedSha256 !== "string" || expectedSha256 !== actualSha256) {
    const error = new Error("HAR 文件在预览后发生变化，请重新解析并筛选。");
    error.code = "HAR_SOURCE_CHANGED";
    throw error;
  }
  let archive;
  try {
    archive = JSON.parse(sourceBytes.toString("utf8"));
  } catch (cause) {
    const error = new Error("HAR 文件不是合法 JSON：" + cause.message);
    error.code = "HAR_INVALID_JSON";
    throw error;
  }
  const filtered = selectHarEntries(archive, selectedIndices);
  const temporaryPath = path.join(workspaceDir, ".httprunner-har-" + randomUUID() + ".har");
  await writeFile(temporaryPath, JSON.stringify(filtered), { flag: "wx", mode: 0o600 });
  return {
    path: temporaryPath,
    selectedCount: filtered.log.entries.length,
  };
}
