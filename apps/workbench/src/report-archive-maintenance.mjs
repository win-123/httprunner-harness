export function summarizeReportArchiveMaintenance(result, { action = "prune", now = () => new Date().toISOString() } = {}) {
  const failedCount = Array.isArray(result?.failed) ? result.failed.length : 0;
  const verb = action === "quarantine" ? "quarantined" : "removed";
  const partial = failedCount > 0 || result?.status === "partial";
  const status = partial ? "partial" : (result?.status || "completed");
  return {
    httpStatus: partial ? 207 : 200,
    cleanup: {
      status,
      lastError: partial
        ? `${failedCount} archive(s) could not be ${verb}; retry maintenance to recover.`
        : null,
      lastRunAt: now(),
      failedCount,
    },
  };
}
