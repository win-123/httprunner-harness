import test from "node:test";
import assert from "node:assert/strict";
import { retryRunReportArchival } from "./run-report-archival-retry.mjs";

const digest = "a".repeat(64);

test("retry archives failed and quota-limited reports and persists the result", async () => {
  const failed = { path: "reports/a.json", sha256: digest, archiveStatus: "failed" };
  const quota = { path: "reports/b.json", sha256: digest, archiveStatus: "quota_exceeded" };
  const run = { reports: [failed, quota] };
  let writes = 0;
  let persisted = 0;
  const result = await retryRunReportArchival({
    runs: [run],
    readReport: async path => ({ content: path, sha256: digest }),
    saveArchive: async () => { writes += 1; return { status: "archived", sha256: digest, size: 10 }; },
    persist: async () => { persisted += 1; },
  });
  assert.deepEqual(result, { attempted: 2, archived: 2, failed: 0, changed: 0 });
  assert.equal(writes, 2);
  assert.equal(persisted, 1);
  assert.equal(run.reports[0].archiveSha256, digest);
  assert.equal(run.reports[1].archiveStatus, "archived");
});

test("retry skips completed and changed reports", async () => {
  const run = { reports: [
    { path: "reports/done.json", sha256: digest, archiveStatus: "archived" },
    { path: "reports/changed.json", sha256: digest, archiveStatus: "changed" },
  ] };
  let reads = 0;
  let persisted = 0;
  const result = await retryRunReportArchival({
    runs: [run],
    readReport: async () => { reads += 1; return { content: "x", sha256: digest }; },
    saveArchive: async () => ({ status: "archived", sha256: digest, size: 1 }),
    persist: async () => { persisted += 1; },
  });
  assert.deepEqual(result, { attempted: 0, archived: 0, failed: 0, changed: 0 });
  assert.equal(reads, 0);
  assert.equal(persisted, 0);
});

test("retry refuses stale report revisions and records changed status", async () => {
  const run = { reports: [{ path: "reports/stale.json", sha256: digest, archiveStatus: "failed" }] };
  let writes = 0;
  const result = await retryRunReportArchival({
    runs: [run],
    readReport: async () => ({ content: "new", sha256: "b".repeat(64) }),
    saveArchive: async () => { writes += 1; },
    persist: async () => {},
  });
  assert.deepEqual(result, { attempted: 1, archived: 0, failed: 0, changed: 1 });
  assert.equal(writes, 0);
  assert.equal(run.reports[0].archiveStatus, "changed");
});

test("retry rolls report metadata back when history persistence fails", async () => {
  const original = { path: "reports/a.json", sha256: digest, archiveStatus: "failed", archiveError: "old error" };
  const run = { reports: [original] };
  await assert.rejects(retryRunReportArchival({
    runs: [run],
    readReport: async () => ({ content: "{}", sha256: digest }),
    saveArchive: async () => ({ status: "archived", sha256: digest, size: 2 }),
    persist: async () => { throw new Error("history unavailable"); },
  }), /history unavailable/);
  assert.equal(run.reports[0], original);
  assert.equal(run.reports[0].archiveStatus, "failed");
  assert.equal(run.reports[0].archiveError, "old error");
});
