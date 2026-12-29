import { link, mkdir, open, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const MAX_ARCHIVE_BYTES = 5 * 1024 * 1024;
const DEFAULT_ARCHIVE_QUOTA = 100 * 1024 * 1024;

export function createReportArchiveStore({ root, maxBytes = DEFAULT_ARCHIVE_QUOTA, quarantineRename = rename }) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new TypeError("Report archive maxBytes must be a non-negative safe integer.");
  }
  const archiveRoot = path.resolve(root);
  const fileFor = sha256 => path.join(archiveRoot, sha256.slice(0, 2), sha256 + ".report");
  let writeQueue = Promise.resolve();
  const lockPath = path.join(archiveRoot, ".archive.lock");

  // Publish complete lock metadata atomically. A direct open("wx") exposes an
  // empty lock path before its JSON owner record has been written; a crash in
  // that window leaves an unreadable lock that must remain fail-closed forever.
  // A hard link publishes the already-synced temporary inode without replacing
  // an existing owner, preserving exclusive-create semantics on local filesystems.
  async function createExclusiveMetadataFile(destination, metadata) {
    const temporary = destination + "." + process.pid + "." + crypto.randomUUID() + ".tmp";
    let published = false;
    try {
      const handle = await open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify(metadata));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await link(temporary, destination);
      published = true;
      return await open(destination, "r");
    } catch (error) {
      // If publication succeeded but opening the published inode failed,
      // remove it only while its owner token still matches this attempt.
      if (published) {
        try {
          const current = JSON.parse(await readFile(destination, "utf8"));
          if (current.pid === metadata.pid && current.token === metadata.token) {
            await rm(destination, { force: true });
          }
        } catch (cleanupError) {
          if (cleanupError.code !== "ENOENT") {
            error.cleanupError = cleanupError;
          }
        }
      }
      throw error;
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }
  async function withFileLock(operation) {
    const deadline = Date.now() + 5000;
    let lockHandle;
    const token = crypto.randomUUID();
    while (!lockHandle) {
      try {
        lockHandle = await createExclusiveMetadataFile(lockPath, { pid: process.pid, token, createdAt: Date.now() });
      } catch (error) {
        if (lockHandle) {
          await lockHandle.close().catch(() => {});
          await rm(lockPath, { force: true }).catch(() => {});
        }
        lockHandle = null;
        if (error.code !== "EEXIST") throw error;
        // Reclaim only a lock whose recorded owner is demonstrably gone. A
        // live or unreadable owner is treated as busy (fail closed).
        try {
          const observedOwner = JSON.parse(await readFile(lockPath, "utf8"));
          let ownerAlive = true;
          try { process.kill(observedOwner.pid, 0); } catch (probeError) { ownerAlive = probeError.code !== "ESRCH"; }
          if (Number.isSafeInteger(observedOwner.pid) && observedOwner.pid > 0 && !ownerAlive) {
            // Serialize stale-lock reclamation separately. Without this guard,
            // two contenders could both observe a stale lock and one could
            // unlink the fresh lock created by the other.
            const reclaimPath = lockPath + ".reclaim";
            let reclaimHandle;
            const reclaimToken = crypto.randomUUID();
            try {
              reclaimHandle = await createExclusiveMetadataFile(reclaimPath, { pid: process.pid, token: reclaimToken });
              const currentOwner = JSON.parse(await readFile(lockPath, "utf8"));
              if (currentOwner.token === observedOwner.token && currentOwner.pid === observedOwner.pid) {
                let currentOwnerAlive = true;
                try { process.kill(currentOwner.pid, 0); } catch (probeError) { currentOwnerAlive = probeError.code !== "ESRCH"; }
                if (!currentOwnerAlive) await rm(lockPath, { force: true });
              }
            } catch (reclaimError) {
              if (!["EEXIST", "ENOENT"].includes(reclaimError.code)) throw reclaimError;
            } finally {
              if (reclaimHandle) {
                await reclaimHandle.close().catch(() => {});
                // Exclusive creation proves this process owns the reclaim path.
                await rm(reclaimPath, { force: true });
              }
            }
            // Only retry immediately after acquiring the reclaim guard. If
            // another process owns it, fall through to the deadline/backoff
            // below instead of spinning forever on EEXIST.
            if (reclaimHandle) continue;
          }
        } catch (readError) {
          if (readError.code === "ENOENT") continue;
        }
        if (Date.now() >= deadline) {
          const reclaimPath = lockPath + ".reclaim";
          let recoveryRequired = false;
          try {
            await stat(reclaimPath);
            recoveryRequired = true;
          } catch (markerError) {
            if (markerError.code !== "ENOENT") recoveryRequired = true;
          }
          const busy = new Error(recoveryRequired
            ? "Report archive recovery is required: a reclaim marker exists. Stop all application processes and follow the archive lock recovery runbook."
            : "Report archive is busy in another process.");
          busy.code = "REPORT_ARCHIVE_BUSY";
          busy.recoveryRequired = recoveryRequired;
          throw busy;
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    }
    try {
      return await operation();
    } finally {
      await lockHandle.close().catch(() => {});
      try {
        const owner = JSON.parse(await readFile(lockPath, "utf8"));
        if (owner.token === token && owner.pid === process.pid) await rm(lockPath, { force: true });
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  }

  async function initialize() {
    await mkdir(archiveRoot, { recursive: true });
  }

  async function scanUsage() {
    let usedBytes = 0;
    async function visit(directory) {
      const entries = await readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === ".quarantine") continue;
          await visit(fullPath);
        } else if (entry.isFile() && entry.name.endsWith(".report")) {
          const bytes = (await stat(fullPath)).size;
          usedBytes += bytes;
          if (!Number.isSafeInteger(usedBytes)) throw new Error("Report archive usage exceeds the safe integer range.");
        }
      }
    }
    await visit(archiveRoot);
    return usedBytes;
  }

  async function getUsageUnlocked() {
    const usedBytes = await scanUsage();
    return { usedBytes, maxBytes, remainingBytes: Math.max(0, maxBytes - usedBytes) };
  }

  function getUsage() {
    const next = writeQueue.catch(() => {}).then(() => withFileLock(getUsageUnlocked));
    writeQueue = next;
    return next;
  }

  async function saveUnlocked(content, expectedSha256) {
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
      return { sha256, size: bytes.length, status: "archived" };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }

    // Recount from disk while holding the in-process write queue. This also
    // restores correct accounting after a process restart and fails closed on I/O errors.
    const usedBytes = await scanUsage();
    if (usedBytes + bytes.length > maxBytes) {
      return { sha256, size: bytes.length, status: "quota_exceeded", usedBytes, maxBytes };
    }

    const temporary = target + "." + process.pid + "." + crypto.randomUUID() + ".tmp";
    try {
      const handle = await open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await rename(temporary, target);
      } catch (error) {
        // Windows and some network filesystems refuse rename-over-existing.
        if (!["EEXIST", "EPERM", "ENOTEMPTY"].includes(error.code)) throw error;
        const existing = await readFile(target);
        if (crypto.createHash("sha256").update(existing).digest("hex") !== sha256) throw error;
      }
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
    return { sha256, size: bytes.length, status: "archived" };
  }

  function save(content, expectedSha256) {
    const next = writeQueue.catch(() => {}).then(() => withFileLock(() => saveUnlocked(content, expectedSha256)));
    writeQueue = next;
    return next;
  }

  async function read(sha256) {
    if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new Error("Invalid report archive digest.");
    }
    // Coordinate reads with pruning/quarantine across store instances. Without
    // the filesystem lock, a cleanup pass could unlink the archive between
    // lookup and read, turning a valid concurrent read into a spurious 404.
    const next = writeQueue.catch(() => {}).then(() => withFileLock(async () => {
      const bytes = await readFile(fileFor(sha256));
      if (bytes.length > MAX_ARCHIVE_BYTES
        || crypto.createHash("sha256").update(bytes).digest("hex") !== sha256) {
        throw new Error("Report archive failed integrity verification.");
      }
      return { content: bytes.toString("utf8"), size: bytes.length, sha256 };
    }));
    writeQueue = next;
    return next;
  }

  async function pruneUnlocked(referenced = []) {
    const keep = new Set(referenced.filter(value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)));
    const removed = [];
    const failed = [];
    async function visit(directory) {
      const entries = await readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === ".quarantine") continue;
          await visit(fullPath);
        } else if (entry.isFile() && /^[a-f0-9]{64}\.report$/.test(entry.name)) {
          const digest = entry.name.slice(0, -7);
          if (keep.has(digest)) continue;
          try {
            const bytes = (await readFile(fullPath)).length;
            await rm(fullPath);
            removed.push({ sha256: digest, size: bytes });
          } catch (error) {
            // Keep going: one locked or unreadable orphan must not prevent
            // independent cleanup work. The next maintenance pass is idempotent.
            failed.push({ sha256: digest, code: error.code || "cleanup_failed", message: error.message });
          }
        }
      }
    }
    await visit(archiveRoot);
    const usage = await getUsageUnlocked();
    return {
      status: failed.length ? "partial" : "completed",
      removed,
      removedBytes: removed.reduce((sum, item) => sum + item.size, 0),
      failed,
      ...usage,
    };
  }

  async function diagnoseUnlocked(referenced = []) {
    const keep = new Set(referenced.filter(value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)));
    const found = new Set();
    const corrupt = [];
    const orphaned = [];
    const invalidFiles = [];
    let usedBytes = 0;
    let referencedBytes = 0;
    let orphanedBytes = 0;
    let checkedFiles = 0;

    async function visit(directory) {
      const entries = await readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === ".quarantine") continue;
          await visit(fullPath);
          continue;
        }
        if (!entry.isFile() || !entry.name.endsWith(".report")) continue;
        const relativePath = path.relative(archiveRoot, fullPath).split(path.sep).join("/");
        const match = entry.name.match(/^([a-f0-9]{64})\.report$/);
        if (!match) {
          invalidFiles.push({ path: relativePath, reason: "invalid_filename" });
          continue;
        }
        const digest = match[1];
        found.add(digest);
        checkedFiles += 1;
        try {
          const bytes = await readFile(fullPath);
          usedBytes += bytes.length;
          const actualDigest = crypto.createHash("sha256").update(bytes).digest("hex");
          if (actualDigest !== digest || bytes.length > MAX_ARCHIVE_BYTES) {
            corrupt.push({
              sha256: digest,
              path: relativePath,
              size: bytes.length,
              reason: actualDigest !== digest ? "digest_mismatch" : "report_too_large",
            });
          }
          if (keep.has(digest)) referencedBytes += bytes.length;
          else {
            orphanedBytes += bytes.length;
            orphaned.push({ sha256: digest, path: relativePath, size: bytes.length });
          }
        } catch (error) {
          corrupt.push({ sha256: digest, path: relativePath, reason: error.code || "read_failed" });
        }
      }
    }

    await visit(archiveRoot);
    const missing = [...keep].filter(digest => !found.has(digest));
    return {
      checkedFiles,
      usedBytes,
      maxBytes,
      remainingBytes: Math.max(0, maxBytes - usedBytes),
      referencedBytes,
      orphanedBytes,
      suggestedAction: usedBytes > maxBytes
        ? (orphanedBytes > 0 ? "prune_orphaned_archives" : "increase_archive_quota_or_export_reports")
        : (orphanedBytes > 0 ? "optional_prune_orphaned_archives" : "none"),
      missing,
      corrupt,
      orphaned,
      invalidFiles,
    };
  }

  function diagnose(referenced = []) {
    const next = writeQueue.catch(() => {}).then(() => withFileLock(() => diagnoseUnlocked(referenced)));
    writeQueue = next;
    return next;
  }

  async function quarantineCorruptUnlocked(referenced = []) {
    const keep = new Set(referenced.filter(value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)));
    const quarantineRoot = path.join(archiveRoot, ".quarantine");
    const quarantined = [];
    const failed = [];
    async function visit(directory) {
      const entries = await readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === ".quarantine") continue;
          await visit(fullPath);
          continue;
        }
        const match = entry.isFile() && entry.name.match(/^([a-f0-9]{64})\\.report$/);
        if (!match || keep.has(match[1])) continue;
        let bytes;
        try {
          bytes = await readFile(fullPath);
        } catch (error) {
          const failure = { sha256: match[1], code: error.code || "read_failed", message: error.message };
          failed.push(failure);
          quarantined.push({ sha256: match[1], reason: failure.code, moved: false });
          continue;
        }
        const actualDigest = crypto.createHash("sha256").update(bytes).digest("hex");
        const reason = bytes.length > MAX_ARCHIVE_BYTES ? "report_too_large"
          : actualDigest !== match[1] ? "digest_mismatch" : null;
        if (!reason) continue;
        try {
          await mkdir(quarantineRoot, { recursive: true });
          const destination = path.join(quarantineRoot, match[1] + "." + Date.now() + "." + crypto.randomUUID() + ".report");
          await quarantineRename(fullPath, destination);
          quarantined.push({ sha256: match[1], size: bytes.length, reason, moved: true });
        } catch (error) {
          failed.push({ sha256: match[1], code: error.code || "quarantine_failed", message: error.message });
          quarantined.push({ sha256: match[1], size: bytes.length, reason, moved: false });
        }
      }
    }
    await visit(archiveRoot);
    return {
      status: failed.length ? "partial" : "completed",
      quarantined,
      failed,
      ...await getUsageUnlocked(),
    };
  }

  function quarantineCorrupt(referenced = []) {
    const next = writeQueue.catch(() => {}).then(() => withFileLock(() => quarantineCorruptUnlocked(referenced)));
    writeQueue = next;
    return next;
  }

  function prune(referenced = []) {
    const next = writeQueue.catch(() => {}).then(() => withFileLock(() => pruneUnlocked(referenced)));
    writeQueue = next;
    return next;
  }

  return { initialize, save, read, getUsage, diagnose, quarantineCorrupt, prune };
}
