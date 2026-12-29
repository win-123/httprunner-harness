export async function archiveRunReportEntry(reportEntry, { readReport, saveArchive }) {
  if (!reportEntry || typeof reportEntry.path !== "string"
    || typeof reportEntry.sha256 !== "string"
    || typeof readReport !== "function"
    || typeof saveArchive !== "function") {
    throw new TypeError("A report entry, reader, and archive writer are required.");
  }

  try {
    const reportContent = await readReport(reportEntry.path);
    if (reportContent.sha256 !== reportEntry.sha256) {
      reportEntry.archiveStatus = "changed";
      reportEntry.archiveError = "Report changed after discovery; this revision was not archived.";
      delete reportEntry.archiveSha256;
      delete reportEntry.archiveSize;
      return reportEntry;
    }

    const archived = await saveArchive(reportContent.content, reportEntry.sha256);
    reportEntry.archiveStatus = archived.status;
    if (archived.status === "archived") {
      reportEntry.archiveSha256 = archived.sha256;
      reportEntry.archiveSize = archived.size;
      delete reportEntry.archiveError;
    } else if (archived.status === "quota_exceeded") {
      delete reportEntry.archiveSha256;
      delete reportEntry.archiveSize;
      reportEntry.archiveError = "Report archive quota exceeded; original run history was retained.";
    }
  } catch (error) {
    reportEntry.archiveStatus = "failed";
    reportEntry.archiveError = "Report archive failed: " + (error instanceof Error ? error.message : String(error));
  }
  return reportEntry;
}
