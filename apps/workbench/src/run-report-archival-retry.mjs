import { archiveRunReportEntry } from "./run-report-archival.mjs";

const RETRYABLE_ARCHIVE_STATUSES = new Set(["failed", "quota_exceeded"]);

export async function retryRunReportArchival({ runs, readReport, saveArchive, persist }) {
  if (!Array.isArray(runs) || typeof readReport !== "function"
    || typeof saveArchive !== "function" || typeof persist !== "function") {
    throw new TypeError("Runs, report reader, archive writer, and persistence function are required.");
  }

  const changes = [];
  for (const run of runs) {
    if (!Array.isArray(run?.reports)) continue;
    for (let index = 0; index < run.reports.length; index += 1) {
      const current = run.reports[index];
      if (!current || !RETRYABLE_ARCHIVE_STATUSES.has(current.archiveStatus)) continue;
      const next = { ...current };
      await archiveRunReportEntry(next, { readReport, saveArchive });
      changes.push({ reports: run.reports, index, previous: current, next });
    }
  }

  const attempted = changes.length;
  if (!attempted) return { attempted: 0, archived: 0, failed: 0, changed: 0 };

  for (const change of changes) change.reports[change.index] = change.next;
  try {
    await persist();
  } catch (error) {
    for (const change of changes) change.reports[change.index] = change.previous;
    throw error;
  }

  return {
    attempted,
    archived: changes.filter(change => change.next.archiveStatus === "archived").length,
    changed: changes.filter(change => change.next.archiveStatus === "changed").length,
    failed: changes.filter(change => change.next.archiveStatus !== "archived"
      && change.next.archiveStatus !== "changed").length,
  };
}
