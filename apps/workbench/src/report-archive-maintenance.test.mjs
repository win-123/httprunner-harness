import test from "node:test";
import assert from "node:assert/strict";
import { summarizeReportArchiveMaintenance } from "./report-archive-maintenance.mjs";

test("partial quarantine is surfaced as HTTP 207 with actionable cleanup state", () => {
  const result = summarizeReportArchiveMaintenance({
    status: "partial",
    failed: [{ sha256: "a".repeat(64), code: "EACCES" }],
  }, { action: "quarantine", now: () => "2026-12-29T00:00:00.000Z" });

  assert.equal(result.httpStatus, 207);
  assert.deepEqual(result.cleanup, {
    status: "partial",
    lastError: "1 archive(s) could not be quarantined; retry maintenance to recover.",
    lastRunAt: "2026-12-29T00:00:00.000Z",
    failedCount: 1,
  });
});

test("completed archive maintenance remains HTTP 200 and clears stale errors", () => {
  const result = summarizeReportArchiveMaintenance({
    status: "completed",
    failed: [],
  }, { action: "prune", now: () => "2026-12-29T00:00:01.000Z" });

  assert.equal(result.httpStatus, 200);
  assert.deepEqual(result.cleanup, {
    status: "completed",
    lastError: null,
    lastRunAt: "2026-12-29T00:00:01.000Z",
    failedCount: 0,
  });
});
