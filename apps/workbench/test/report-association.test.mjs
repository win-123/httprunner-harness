import test from "node:test";
import assert from "node:assert/strict";
import { associateRunReports, summarizeReport } from "../src/report-association.mjs";

const stat = (size, modifiedAt) => ({ size, mtime: new Date(modifiedAt) });

test("report inventory includes a validated content digest", () => {
  const digest = "a".repeat(64);
  const report = summarizeReport("reports/result.html", stat(12, "2026-12-11T00:00:00.000Z"), digest);
  assert.deepEqual(report, {
    path: "reports/result.html",
    size: 12,
    modifiedAt: "2026-12-11T00:00:00.000Z",
    sha256: digest,
  });
  assert.equal("sha256" in summarizeReport("reports/legacy.html", stat(12, "2026-12-11T00:00:00.000Z"), "invalid"), false);
});

test("run report association detects same-size rewrites with unchanged timestamps", () => {
  const modifiedAt = "2026-12-11T00:00:00.000Z";
  const before = [summarizeReport("reports/summary.json", stat(64, modifiedAt), "a".repeat(64))];
  const after = [summarizeReport("reports/summary.json", stat(64, modifiedAt), "b".repeat(64))];
  assert.deepEqual(associateRunReports(before, after), after);
});

test("run report association preserves legacy size and timestamp fallback", () => {
  const before = [{ path: "reports/legacy.html", size: 10, modifiedAt: "2026-12-11T00:00:00.000Z" }];
  const unchanged = [{ ...before[0] }];
  const changed = [{ ...before[0], size: 11 }];
  assert.deepEqual(associateRunReports(before, unchanged), []);
  assert.deepEqual(associateRunReports(before, changed), changed);
});

test("run report association excludes unchanged content and includes new files", () => {
  const digest = "c".repeat(64);
  const before = [{ path: "reports/summary.json", size: 8, modifiedAt: "2026-12-11T00:00:00.000Z", sha256: digest }];
  const unchanged = { ...before[0], modifiedAt: "2026-12-11T00:00:01.000Z" };
  const added = { path: "reports/detail.html", size: 20, modifiedAt: "2026-12-11T00:00:02.000Z", sha256: "d".repeat(64) };
  assert.deepEqual(associateRunReports(before, [unchanged, added]), [added]);
});
