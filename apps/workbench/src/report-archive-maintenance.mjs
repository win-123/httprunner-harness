export function summarizeReportArchiveMaintenance(result, { action = "prune", now = () => new Date().toISOString() } = {}) {
  const failedCount = Array.isArray(result?.failed) ? result.failed.length : 0;
  const verb = action === "quarantine" ? "quarantined" : "removed";
  const status = failedCount > 0 ? "partial" : (result?.status || "completed");
  return {
    httpStatus: failedCount > 0 ? 207 : 200,
    cleanup: {
      status,
      lastError: failedCount > 0
        ? `${failedCount} archive(s) could not be ${verb}; retry maintenance to recover.`
        : null,
      lastRunAt: now(),
      failedCount,
    },
  };
}
