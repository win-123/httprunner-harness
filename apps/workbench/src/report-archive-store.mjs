import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const MAX_ARCHIVE_BYTES = 5 * 1024 * 1024;

export function createReportArchiveStore({ root }) {
  const archiveRoot = path.resolve(root);
  const fileFor = sha256 => path.join(archiveRoot, sha256.slice(0, 2), sha256 + ".report");

  async function initialize() {
    await mkdir(archiveRoot, { recursive: true });
  }

  async function save(content, expectedSha256) {
    if (typeof content !== "string") throw new TypeError("Report archive content must be text.");
    const bytes = Buffer.from(content, "utf8");
    if (bytes.length > MAX_ARCHIVE_BYTES) throw new Error("Report archive exceeds the 5 MB limit.");
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== expectedSha256) throw new Error("Report archive digest does not match the associated report.");
    const target = fileFor(sha256);
    await mkdir(path.dirname(target), { recursive: true });
    try {
      const existing = await readFile(target);
      if (crypto.createHash("sha256").update(existing).digest("hex") !== sha256) {
        throw new Error("Existing report archive failed digest verification.");
      }
      return { sha256, size: bytes.length };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const temporary = target + "." + process.pid + "." + crypto.randomUUID() + ".tmp";
    try {
      const handle = await open(temporary, "wx", 0o600);
      try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
    return { sha256, size: bytes.length };
  }

  async function read(sha256) {
    if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new Error("Invalid report archive digest.");
    }
    const bytes = await readFile(fileFor(sha256));
    if (bytes.length > MAX_ARCHIVE_BYTES
      || crypto.createHash("sha256").update(bytes).digest("hex") !== sha256) {
      throw new Error("Report archive failed integrity verification.");
    }
    return { content: bytes.toString("utf8"), size: bytes.length, sha256 };
  }

  return { initialize, save, read };
}
