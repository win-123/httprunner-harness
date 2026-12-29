import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename as renameFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createReportArchiveStore } from "./report-archive-store.mjs";

async function withArchiveStores(maxBytes, callback) {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-archive-lock-"));
  const first = createReportArchiveStore({ root, maxBytes });
  const second = createReportArchiveStore({ root, maxBytes });
  try {
    await Promise.all([first.initialize(), second.initialize()]);
    return await callback({ root, first, second });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function digest(content) {
  return crypto.createHash("sha256").update(content).digest("hex");
}

test("independent store instances serialize quota accounting for concurrent saves", async () => {
  await withArchiveStores(5, async ({ first, second }) => {
    const outcomes = await Promise.all([
      first.save("alpha", digest("alpha")),
      second.save("bravo", digest("bravo")),
    ]);

    assert.deepEqual(outcomes.map(item => item.status).sort(), ["archived", "quota_exceeded"]);
    assert.equal(await first.getUsage().then(usage => usage.usedBytes), 5);
    const winner = outcomes.find(item => item.status === "archived");
    assert.equal((await second.read(winner.sha256)).content.length, 5);
  });
});

test("prune preserves references across store instances and is idempotent", async () => {
  await withArchiveStores(64, async ({ first, second }) => {
    const retained = "retained";
    const orphan = "orphan";
    const retainedDigest = digest(retained);
    await first.save(retained, retainedDigest);
    await second.save(orphan, digest(orphan));

    const firstPass = await first.prune([retainedDigest]);
    assert.deepEqual(firstPass.removed.map(item => item.sha256), [digest(orphan)]);
    assert.equal((await second.read(retainedDigest)).content, retained);

    const secondPass = await second.prune([retainedDigest]);
    assert.deepEqual(secondPass.removed, []);
    assert.equal((await first.read(retainedDigest)).content, retained);
  });
});

test("diagnostics and usage observe a consistent archive set after cross-instance cleanup", async () => {
  await withArchiveStores(64, async ({ first, second }) => {
    const content = "shared report";
    const sha256 = digest(content);
    await first.save(content, sha256);
    await second.prune([]);

    const diagnostics = await first.diagnose([sha256]);
    assert.deepEqual(diagnostics.missing, [sha256]);
    assert.equal(diagnostics.checkedFiles, 0);
    assert.equal((await second.getUsage()).usedBytes, 0);
  });
});

test("a store reclaims a lock only after proving its recorded process is gone", async () => {
  await withArchiveStores(64, async ({ root, first }) => {
    const lockPath = path.join(root, ".archive.lock");
    await writeFile(lockPath, JSON.stringify({
      pid: 2_000_000_000,
      token: "stale-owner",
      createdAt: 1,
    }), { mode: 0o600 });

    const usage = await first.getUsage();
    assert.equal(usage.usedBytes, 0);
    await assert.rejects(
      () => import("node:fs/promises").then(fs => fs.stat(lockPath)),
      error => error.code === "ENOENT",
    );
  });
});


test("corrupt locks fail closed and a leftover reclaim marker requires manual recovery", async () => {
  const cases = await Promise.all([
    withArchiveStores(64, async ({ root, first }) => {
      await writeFile(path.join(root, ".archive.lock"), "{invalid-json", { mode: 0o600 });
      await assert.rejects(
        () => first.getUsage(),
        error => error.code === "REPORT_ARCHIVE_BUSY" && error.recoveryRequired === false,
      );
    }),
    withArchiveStores(64, async ({ root, second }) => {
      await writeFile(path.join(root, ".archive.lock"), JSON.stringify({
        pid: 2_000_000_000,
        token: "dead-owner",
        createdAt: 1,
      }), { mode: 0o600 });
      await writeFile(path.join(root, ".archive.lock.reclaim"), JSON.stringify({
        pid: 2_000_000_000,
        token: "interrupted-reclaimer",
      }), { mode: 0o600 });
      await assert.rejects(
        () => second.getUsage(),
        error => error.code === "REPORT_ARCHIVE_BUSY" && error.recoveryRequired === true,
      );
    }),
  ]);
  assert.equal(cases.length, 2);
});


test("quarantine continues after one archive move fails and reports partial results", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-archive-quarantine-"));
  const originalA = "corrupt archive A";
  const originalB = "corrupt archive B";
  const shaA = digest("expected archive A");
  const shaB = digest("expected archive B");
  const sourceA = path.join(root, shaA.slice(0, 2), shaA + ".report");
  const sourceB = path.join(root, shaB.slice(0, 2), shaB + ".report");
  const store = createReportArchiveStore({
    root,
    quarantineRename: async (source, destination) => {
      if (source === sourceA) {
        const error = new Error("simulated quarantine move failure");
        error.code = "EACCES";
        throw error;
      }
      return renameFile(source, destination);
    },
  });
  try {
    await store.initialize();
    await Promise.all([
      mkdir(path.dirname(sourceA), { recursive: true }),
      mkdir(path.dirname(sourceB), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(sourceA, originalA),
      writeFile(sourceB, originalB),
    ]);

    const result = await store.quarantineCorrupt();

    assert.equal(result.status, "partial");
    assert.deepEqual(result.failed.map(item => item.sha256), [shaA]);
    assert.equal(result.failed[0].code, "EACCES");
    assert.equal(result.quarantined.find(item => item.sha256 === shaA).moved, false);
    assert.equal(result.quarantined.find(item => item.sha256 === shaB).moved, true);
    assert.equal(await import("node:fs/promises").then(fs => fs.readFile(sourceA, "utf8")), originalA);
    await assert.rejects(
      () => import("node:fs/promises").then(fs => fs.stat(sourceB)),
      error => error.code === "ENOENT",
    );
    assert.equal(result.usedBytes, Buffer.byteLength(originalA));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
