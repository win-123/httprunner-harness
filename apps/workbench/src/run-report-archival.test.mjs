import test from "node:test";
import assert from "node:assert/strict";
import { archiveRunReportEntry } from "./run-report-archival.mjs";

const digest = "a".repeat(64);

test("report archival records the immutable archive identity on success", async () => {
  const entry = { path: "reports/summary.json", sha256: digest };
  const result = await archiveRunReportEntry(entry, {
    readReport: async () => ({ content: "{}", sha256: digest }),
    saveArchive: async (body, expected) => {
      assert.equal(body, "{}");
      assert.equal(expected, digest);
      return { status: "archived", sha256: digest, size: 2 };
    },
  });
  assert.equal(result.archiveStatus, "archived");
  assert.equal(result.archiveSha256, digest);
  assert.equal(result.archiveSize, 2);
  assert.equal(result.archiveError, undefined);
});

test("changed report content is not archived under a stale digest", async () => {
  const entry = { path: "reports/summary.json", sha256: digest, archiveSha256: "b".repeat(64) };
  let writes = 0;
  await archiveRunReportEntry(entry, {
    readReport: async () => ({ content: "changed", sha256: "c".repeat(64) }),
    saveArchive: async () => { writes += 1; },
  });
  assert.equal(writes, 0);
  assert.equal(entry.archiveStatus, "changed");
  assert.equal(entry.archiveSha256, undefined);
});

test("quota exhaustion is recorded without losing the workspace report reference", async () => {
  const entry = { path: "reports/summary.json", sha256: digest };
  await archiveRunReportEntry(entry, {
    readReport: async () => ({ content: "{}", sha256: digest }),
    saveArchive: async () => ({ status: "quota_exceeded" }),
  });
  assert.equal(entry.path, "reports/summary.json");
  assert.equal(entry.archiveStatus, "quota_exceeded");
  assert.match(entry.archiveError, /quota exceeded/);
});

test("archive I/O errors are recorded and do not escape report processing", async () => {
  const entry = { path: "reports/summary.json", sha256: digest };
  await archiveRunReportEntry(entry, {
    readReport: async () => { throw new Error("workspace unavailable"); },
    saveArchive: async () => { throw new Error("must not be called"); },
  });
  assert.equal(entry.archiveStatus, "failed");
  assert.match(entry.archiveError, /workspace unavailable/);
});
