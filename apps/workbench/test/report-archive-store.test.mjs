import test from "node:test";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createReportArchiveStore } from "../src/report-archive-store.mjs";

test("report archives survive store recreation and verify content-addressed identity", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-"));
  const content = JSON.stringify({ success: false, detail: "historical revision" });
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");
  try {
    const first = createReportArchiveStore({ root });
    await first.initialize();
    assert.deepEqual(await first.save(content, sha256), { sha256, size: Buffer.byteLength(content), status: "archived" });

    const restarted = createReportArchiveStore({ root });
    await restarted.initialize();
    assert.deepEqual(await restarted.read(sha256), { content, size: Buffer.byteLength(content), sha256 });
    await assert.rejects(restarted.save(content + "!", sha256), /digest does not match/);
    await assert.rejects(restarted.read("../invalid"), /Invalid report archive digest/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("quarantines corrupt orphan archives without moving referenced reports", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-quarantine-"));
  const referencedContent = "referenced report";
  const orphanContent = "orphan report";
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");
  const referencedSha = digest(referencedContent);
  const orphanSha = digest(orphanContent);
  try {
    const store = createReportArchiveStore({ root });
    await store.initialize();
    await store.save(referencedContent, referencedSha);
    await store.save(orphanContent, orphanSha);
    const orphanPath = path.join(root, orphanSha.slice(0, 2), orphanSha + ".report");
    await writeFile(orphanPath, "tampered orphan bytes");

    const result = await store.quarantineCorrupt([referencedSha]);
    assert.equal(result.quarantined.length, 1);
    assert.deepEqual(
      { sha256: result.quarantined[0].sha256, reason: result.quarantined[0].reason, moved: result.quarantined[0].moved },
      { sha256: orphanSha, reason: "digest_mismatch", moved: true },
    );
    assert.equal(result.usedBytes, Buffer.byteLength(referencedContent));
    assert.equal((await store.read(referencedSha)).content, referencedContent);
    await assert.rejects(store.read(orphanSha), error => error.code === "ENOENT");
    const quarantineFiles = await (await import("node:fs/promises")).readdir(path.join(root, ".quarantine"));
    assert.equal(quarantineFiles.length, 1);
    assert.match(quarantineFiles[0], new RegExp("^" + orphanSha + "\\."));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("report archive reader rejects tampered stored bytes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-tamper-"));
  const content = "original";
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");
  const target = path.join(root, sha256.slice(0, 2), sha256 + ".report");
  try {
    const store = createReportArchiveStore({ root });
    await store.initialize();
    await store.save(content, sha256);
    await writeFile(target, "tampered");
    await assert.rejects(store.read(sha256), /integrity verification/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("report archive quota is enforced and usage is recovered from disk after restart", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-quota-"));
  const firstContent = "first report";
  const secondContent = "second report";
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");
  const quota = Buffer.byteLength(firstContent);
  try {
    const store = createReportArchiveStore({ root, maxBytes: quota });
    await store.initialize();
    assert.equal((await store.save(firstContent, digest(firstContent))).status, "archived");
    const rejected = await store.save(secondContent, digest(secondContent));
    assert.equal(rejected.status, "quota_exceeded");
    assert.equal(rejected.usedBytes, quota);
    assert.deepEqual(await store.getUsage(), { usedBytes: quota, maxBytes: quota, remainingBytes: 0 });

    const restarted = createReportArchiveStore({ root, maxBytes: quota });
    await restarted.initialize();
    assert.deepEqual(await restarted.getUsage(), { usedBytes: quota, maxBytes: quota, remainingBytes: 0 });
    assert.equal((await restarted.save(firstContent, digest(firstContent))).status, "archived");
    assert.deepEqual(await restarted.getUsage(), { usedBytes: quota, maxBytes: quota, remainingBytes: 0 });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("concurrent report archive writes cannot exceed the configured quota", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-concurrent-"));
  const contents = ["alpha", "bravo", "charlie"];
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");
  const quota = Buffer.byteLength(contents[0]);
  try {
    const store = createReportArchiveStore({ root, maxBytes: quota });
    await store.initialize();
    const results = await Promise.all(contents.map(value => store.save(value, digest(value))));
    assert.equal(results.filter(result => result.status === "archived").length, 1);
    assert.equal(results.filter(result => result.status === "quota_exceeded").length, 2);
    const usage = await store.getUsage();
    assert.equal(usage.usedBytes, quota);
    assert.equal(usage.usedBytes <= usage.maxBytes, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("separate archive store instances coordinate quota through a filesystem lock", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-cross-process-lock-"));
  const contents = ["first process payload", "second process payload"];
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");
  const quota = Buffer.byteLength(contents[0]);
  try {
    const first = createReportArchiveStore({ root, maxBytes: quota });
    const second = createReportArchiveStore({ root, maxBytes: quota });
    await Promise.all([first.initialize(), second.initialize()]);
    const results = await Promise.all([
      first.save(contents[0], digest(contents[0])),
      second.save(contents[1], digest(contents[1])),
    ]);
    assert.equal(results.filter(result => result.status === "archived").length, 1);
    assert.equal(results.filter(result => result.status === "quota_exceeded").length, 1);
    const usage = await first.getUsage();
    assert.equal(usage.usedBytes, quota);
    assert.equal(usage.usedBytes <= usage.maxBytes, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("concurrent stores safely coordinate reclamation of one stale archive lock", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-stale-race-"));
  const values = ["first contender", "second contender"];
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");
  try {
    const first = createReportArchiveStore({ root, maxBytes: Buffer.byteLength(values[0]) });
    const second = createReportArchiveStore({ root, maxBytes: Buffer.byteLength(values[0]) });
    await Promise.all([first.initialize(), second.initialize()]);
    await writeFile(path.join(root, ".archive.lock"), JSON.stringify({
      pid: 2147483647,
      token: "stale-race-owner",
      createdAt: 1,
    }));
    const results = await Promise.all([
      first.save(values[0], digest(values[0])),
      second.save(values[1], digest(values[1])),
    ]);
    assert.equal(results.filter(result => result.status === "archived").length, 1);
    assert.equal(results.filter(result => result.status === "quota_exceeded").length, 1);
    assert.equal((await first.getUsage()).usedBytes, Buffer.byteLength(values[0]));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("archive diagnostics handle hundreds of small report files with exact counts", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-bulk-diagnostics-"));
  const count = 300;
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");
  try {
    const store = createReportArchiveStore({ root, maxBytes: 1024 * 1024 });
    await store.initialize();
    const references = [];
    for (let index = 0; index < count; index += 1) {
      const content = "report-" + String(index).padStart(4, "0");
      const sha256 = digest(content);
      await store.save(content, sha256);
      if (index % 2 === 0) references.push(sha256);
    }
    const diagnostics = await store.diagnose(references);
    assert.equal(diagnostics.checkedFiles, count);
    assert.equal(diagnostics.missing.length, 0);
    assert.equal(diagnostics.corrupt.length, 0);
    assert.equal(diagnostics.orphaned.length, count / 2);
    assert.equal(diagnostics.invalidFiles.length, 0);
    assert.equal(diagnostics.usedBytes, count * Buffer.byteLength("report-0000"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reclaims an archive lock only when its recorded process no longer exists", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-stale-lock-"));
  const content = "recovered after stale lock";
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");
  try {
    const store = createReportArchiveStore({ root, maxBytes: 1024 });
    await store.initialize();
    await (await import("node:fs/promises")).writeFile(path.join(root, ".archive.lock"), JSON.stringify({ pid: 2147483647, token: "stale", createdAt: 1 }));
    assert.equal((await store.save(content, sha256)).status, "archived");
    assert.equal((await store.read(sha256)).content, content);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("duplicate report content is deduplicated without consuming quota twice", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-dedupe-"));
  const content = "same report body";
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");
  try {
    const store = createReportArchiveStore({ root, maxBytes: Buffer.byteLength(content) });
    await store.initialize();
    await store.save(content, sha256);
    await store.save(content, sha256);
    assert.deepEqual(await store.getUsage(), {
      usedBytes: Buffer.byteLength(content),
      maxBytes: Buffer.byteLength(content),
      remainingBytes: 0,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("prunes only unreferenced report archives and restores quota", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-prune-"));
  const contents = ["keep this report", "remove this report", "shared by another run"];
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");
  try {
    const store = createReportArchiveStore({ root, maxBytes: 1024 });
    await store.initialize();
    for (const content of contents) await store.save(content, digest(content));
    const result = await store.prune([digest(contents[0]), digest(contents[2]), digest(contents[2])]);
    assert.deepEqual(result.removed.map(item => item.sha256), [digest(contents[1])]);
    assert.equal(result.removedBytes, Buffer.byteLength(contents[1]));
    assert.equal(result.usedBytes, Buffer.byteLength(contents[0]) + Buffer.byteLength(contents[2]));
    assert.equal(result.remainingBytes, 1024 - result.usedBytes);
    assert.equal((await store.read(digest(contents[0]))).content, contents[0]);
    assert.equal((await store.read(digest(contents[2]))).content, contents[2]);
    await assert.rejects(store.read(digest(contents[1])), { code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("diagnoses missing, corrupt, orphaned, and malformed report archive files", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-diagnostics-"));
  const referencedContent = "referenced but corrupted";
  const orphanContent = "valid orphan archive";
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");
  const referencedSha = digest(referencedContent);
  const orphanSha = digest(orphanContent);
  const missingSha = "f".repeat(64);
  try {
    const store = createReportArchiveStore({ root, maxBytes: 4096 });
    await store.initialize();
    await store.save(referencedContent, referencedSha);
    await store.save(orphanContent, orphanSha);
    await writeFile(path.join(root, referencedSha.slice(0, 2), referencedSha + ".report"), "tampered bytes");
    await writeFile(path.join(root, "broken.report"), "not content addressed");

    const result = await store.diagnose([referencedSha, missingSha]);
    assert.equal(result.checkedFiles, 2);
    assert.deepEqual(result.missing, [missingSha]);
    assert.deepEqual(result.corrupt.map(item => ({ sha256: item.sha256, reason: item.reason })), [
      { sha256: referencedSha, reason: "digest_mismatch" },
    ]);
    assert.deepEqual(result.orphaned.map(item => item.sha256), [orphanSha]);
    assert.deepEqual(result.invalidFiles.map(item => item.reason), ["invalid_filename"]);
    assert.equal(result.usedBytes, Buffer.byteLength("tampered bytes") + Buffer.byteLength(orphanContent));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("coordinates archive reads with pruning across independent store instances", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-read-prune-lock-"));
  const content = "reader must finish before cleanup removes the archive";
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");
  try {
    const writer = createReportArchiveStore({ root, maxBytes: 1024 });
    const reader = createReportArchiveStore({ root, maxBytes: 1024 });
    const cleaner = createReportArchiveStore({ root, maxBytes: 1024 });
    await Promise.all([writer.initialize(), reader.initialize(), cleaner.initialize()]);
    await writer.save(content, sha256);

    // Wait until the reader has actually published its filesystem lock.
    // Merely invoking read() first does not prove it acquired the cross-process
    // lock before prune() is scheduled on another store instance.
    const readPromise = reader.read(sha256);
    const lockPath = path.join(root, ".archive.lock");
    const deadline = Date.now() + 5000;
    let readerOwnsLock = false;
    while (Date.now() < deadline) {
      try {
        const owner = JSON.parse(await readFile(lockPath, "utf8"));
        if (owner.pid === process.pid && typeof owner.token === "string") {
          readerOwnsLock = true;
          break;
        }
      } catch (error) {
        if (error?.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(readerOwnsLock, true, "reader must acquire the shared lock before pruning starts");
    const prunePromise = cleaner.prune([]);
    const [readResult, pruneResult] = await Promise.all([readPromise, prunePromise]);
    assert.equal(readResult.content, content);
    assert.deepEqual(pruneResult.removed.map(item => item.sha256), [sha256]);
    await assert.rejects(reader.read(sha256), { code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("serializes pruning with concurrent archive writes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-prune-race-"));
  const content = "new concurrent report";
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");
  try {
    const store = createReportArchiveStore({ root, maxBytes: 1024 });
    await store.initialize();
    await Promise.all([
      store.save(content, sha256),
      store.prune([]),
    ]);
    const usage = await store.getUsage();
    assert.equal(usage.usedBytes <= usage.maxBytes, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("archive diagnostics quantify referenced and reclaimable bytes for quota guidance", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-capacity-advice-"));
  const referenced = "retained report bytes";
  const orphan = "reclaimable orphan bytes";
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");
  try {
    const store = createReportArchiveStore({ root, maxBytes: Buffer.byteLength(referenced) });
    await store.initialize();
    await store.save(referenced, digest(referenced));
    const orphanPath = path.join(root, digest(orphan).slice(0, 2), digest(orphan) + ".report");
    await mkdir(path.dirname(orphanPath), { recursive: true });
    // Simulate an archive left behind by an older configuration or interrupted migration.
    await writeFile(orphanPath, orphan, "utf8");
    const result = await store.diagnose([digest(referenced)]);
    assert.equal(result.referencedBytes, Buffer.byteLength(referenced));
    assert.equal(result.orphanedBytes, Buffer.byteLength(orphan));
    assert.equal(result.suggestedAction, "prune_orphaned_archives");
    const pruned = await store.prune([digest(referenced)]);
    assert.equal(pruned.status, "completed");
    assert.deepEqual(pruned.failed, []);
    assert.equal(pruned.usedBytes, Buffer.byteLength(referenced));
    assert.equal((await store.read(digest(referenced))).content, referenced);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("archive usage snapshots coordinate with pruning across store instances", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-usage-prune-lock-"));
  const content = "usage snapshot must not race archive unlink";
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");
  try {
    const writer = createReportArchiveStore({ root, maxBytes: 1024 });
    const observer = createReportArchiveStore({ root, maxBytes: 1024 });
    const cleaner = createReportArchiveStore({ root, maxBytes: 1024 });
    await Promise.all([writer.initialize(), observer.initialize(), cleaner.initialize()]);
    await writer.save(content, sha256);

    const [usage, pruned] = await Promise.all([
      observer.getUsage(),
      cleaner.prune([]),
    ]);
    assert.ok([0, Buffer.byteLength(content)].includes(usage.usedBytes),
      "usage must reflect a complete pre-cleanup or post-cleanup snapshot");
    assert.equal(pruned.removedBytes, Buffer.byteLength(content));
    assert.equal((await observer.getUsage()).usedBytes, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("fails closed when a stale archive lock has an abandoned reclaim marker", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-abandoned-reclaim-"));
  const content = "must not bypass an abandoned reclaim marker";
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");
  const lockPath = path.join(root, ".archive.lock");
  const reclaimPath = lockPath + ".reclaim";
  try {
    const store = createReportArchiveStore({ root, maxBytes: 1024 });
    await store.initialize();
    await writeFile(lockPath, JSON.stringify({
      pid: 2147483647,
      token: "dead-owner",
      createdAt: 1,
    }));
    await writeFile(reclaimPath, JSON.stringify({
      pid: 2147483647,
      token: "abandoned-reclaimer",
    }));

    await assert.rejects(
      store.save(content, sha256),
      error => error.code === "REPORT_ARCHIVE_BUSY"
        && error.recoveryRequired === true
        && error.message.includes("archive lock recovery runbook"),
    );
    assert.deepEqual(JSON.parse(await (await import("node:fs/promises")).readFile(lockPath, "utf8")), {
      pid: 2147483647,
      token: "dead-owner",
      createdAt: 1,
    });
    assert.deepEqual(JSON.parse(await (await import("node:fs/promises")).readFile(reclaimPath, "utf8")), {
      pid: 2147483647,
      token: "abandoned-reclaimer",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("fails closed and preserves an unreadable archive lock owner record", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-unreadable-lock-"));
  const content = "must preserve an unreadable lock";
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");
  const lockPath = path.join(root, ".archive.lock");
  const malformedOwner = "{ interrupted lock metadata";
  try {
    const store = createReportArchiveStore({ root, maxBytes: 1024 });
    await store.initialize();
    await writeFile(lockPath, malformedOwner, "utf8");

    await assert.rejects(
      store.save(content, sha256),
      error => error.code === "REPORT_ARCHIVE_BUSY" && error.recoveryRequired === false,
    );
    assert.equal(await readFile(lockPath, "utf8"), malformedOwner);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("fails closed when an archive reclaim marker belongs to a live process", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-live-reclaimer-"));
  const content = "must not steal a live reclaim marker";
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");
  const lockPath = path.join(root, ".archive.lock");
  const reclaimPath = lockPath + ".reclaim";
  try {
    const store = createReportArchiveStore({ root, maxBytes: 1024 });
    await store.initialize();
    await writeFile(lockPath, JSON.stringify({
      pid: 2147483647,
      token: "dead-owner",
      createdAt: 1,
    }));
    await writeFile(reclaimPath, JSON.stringify({
      pid: process.pid,
      token: "live-reclaimer",
    }));

    await assert.rejects(
      store.save(content, sha256),
      error => error.code === "REPORT_ARCHIVE_BUSY" && error.recoveryRequired === true,
    );
    assert.equal(JSON.parse(await readFile(reclaimPath, "utf8")).pid, process.pid);
    assert.equal(JSON.parse(await readFile(lockPath, "utf8")).token, "dead-owner");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("fails closed when an archive reclaim marker has incomplete metadata", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-malformed-reclaim-"));
  const content = "must preserve malformed reclaim metadata";
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");
  const lockPath = path.join(root, ".archive.lock");
  const reclaimPath = lockPath + ".reclaim";
  const malformedMarker = "{ interrupted reclaim metadata";
  try {
    const store = createReportArchiveStore({ root, maxBytes: 1024 });
    await store.initialize();
    await writeFile(lockPath, JSON.stringify({
      pid: 2147483647,
      token: "dead-owner",
      createdAt: 1,
    }));
    await writeFile(reclaimPath, malformedMarker, "utf8");

    await assert.rejects(
      store.save(content, sha256),
      error => error.code === "REPORT_ARCHIVE_BUSY" && error.recoveryRequired === true,
    );
    assert.equal(await readFile(reclaimPath, "utf8"), malformedMarker);
    assert.equal(JSON.parse(await readFile(lockPath, "utf8")).token, "dead-owner");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("fails closed and preserves an archive lock owned by a live process", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-live-owner-"));
  const content = "must not replace a live archive lock";
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");
  const lockPath = path.join(root, ".archive.lock");
  const liveOwner = {
    pid: process.pid,
    token: "live-owner-token",
    createdAt: Date.now(),
  };
  try {
    const store = createReportArchiveStore({ root, maxBytes: 1024 });
    await store.initialize();
    await writeFile(lockPath, JSON.stringify(liveOwner));

    await assert.rejects(
      store.save(content, sha256),
      error => error.code === "REPORT_ARCHIVE_BUSY",
    );
    assert.deepEqual(JSON.parse(await readFile(lockPath, "utf8")), liveOwner);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("atomically published archive locks serialize many independent store instances", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-atomic-lock-stress-"));
  const contents = Array.from({ length: 8 }, (_, index) => "atomic contender " + index);
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");
  const quota = Buffer.byteLength(contents[0]);
  try {
    const stores = contents.map(() => createReportArchiveStore({ root, maxBytes: quota }));
    await Promise.all(stores.map(store => store.initialize()));
    const results = await Promise.all(stores.map((store, index) => store.save(contents[index], digest(contents[index]))));
    assert.equal(results.filter(result => result.status === "archived").length, 1);
    assert.equal(results.filter(result => result.status === "quota_exceeded").length, contents.length - 1);
    assert.equal((await stores[0].getUsage()).usedBytes, quota);
    assert.equal((await readdir(root)).some(name => name.endsWith(".tmp")), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("archive lock quota is serialized across independent Node processes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-report-archive-process-lock-"));
  const contents = ["child process contender A", "child process contender B"];
  const quota = Buffer.byteLength(contents[0]);
  const storeModuleUrl = new URL("../src/report-archive-store.mjs", import.meta.url).href;
  const script = `
    import crypto from "node:crypto";
    import { createReportArchiveStore } from ${JSON.stringify(storeModuleUrl)};
    const [root, content, maxBytes] = process.argv.slice(1);
    const store = createReportArchiveStore({ root, maxBytes: Number(maxBytes) });
    await store.initialize();
    const sha = crypto.createHash("sha256").update(content).digest("hex");
    const result = await store.save(content, sha);
    process.stdout.write(JSON.stringify(result));
  `;
  function runChild(content) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", script, root, content, String(quota)], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
      child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
      child.once("error", reject);
      child.once("close", code => {
        if (code !== 0) reject(new Error("archive child process failed: " + stderr));
        else {
          try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
        }
      });
    });
  }
  try {
    const results = await Promise.all(contents.map(runChild));
    assert.equal(results.filter(result => result.status === "archived").length, 1);
    assert.equal(results.filter(result => result.status === "quota_exceeded").length, 1);
    const observer = createReportArchiveStore({ root, maxBytes: quota });
    assert.equal((await observer.getUsage()).usedBytes, quota);
    assert.equal((await readdir(root)).some(name => name.endsWith(".tmp")), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
