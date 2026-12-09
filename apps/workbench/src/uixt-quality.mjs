const FAILURE_CATEGORIES = ["device_disconnected", "timeout", "user_cancelled", "mcp_error", "unknown"];

export function summarizeUixtQuality(history) {
  const operations = history.filter(run => run?.kind === "uixt" && run.finishedAt);
  const successful = operations.filter(run => run.status === "succeeded").length;
  const failed = operations.filter(run => ["failed", "error"].includes(run.status)).length;
  const durations = operations.map(run => run.durationMs).filter(value => Number.isFinite(value) && value >= 0);
  const verificationRequired = operations.filter(run => ["verification_required", "unresolved"].includes(run.uixt?.verification?.status)).length;
  const verifiedSucceeded = operations.filter(run => run.uixt?.verification?.status === "confirmed_succeeded").length;
  const verifiedNotApplied = operations.filter(run => run.uixt?.verification?.status === "confirmed_not_applied").length;
  const failureCategories = Object.fromEntries(FAILURE_CATEGORIES.map(category => [category, 0]));
  const devices = new Map();
  for (const run of operations) {
    if (run.status === "failed" || run.status === "error") {
      const category = run.uixt?.failureCategory;
      failureCategories[FAILURE_CATEGORIES.includes(category) ? category : "unknown"]++;
    }
    if (!run.device || typeof run.device.platform !== "string" || typeof run.device.serial !== "string") continue;
    const key = run.device.platform + ":" + run.device.serial;
    if (!devices.has(key)) devices.set(key, { platform: run.device.platform, serial: run.device.serial, total: 0, successful: 0, failed: 0, durations: [] });
    const device = devices.get(key);
    device.total++;
    if (run.status === "succeeded") device.successful++;
    else if (["failed", "error"].includes(run.status)) device.failed++;
    if (Number.isFinite(run.durationMs) && run.durationMs >= 0) device.durations.push(run.durationMs);
  }
  return {
    total: operations.length,
    successful,
    failed,
    verificationRequired,
    verifiedSucceeded,
    verifiedNotApplied,
    successRate: successful + failed ? Math.round(successful / (successful + failed) * 1000) / 10 : null,
    averageDurationMs: durations.length ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length) : null,
    failureCategories,
    devices: [...devices.values()].map(device => ({
      platform: device.platform,
      serial: device.serial,
      total: device.total,
      successful: device.successful,
      failed: device.failed,
      successRate: device.successful + device.failed ? Math.round(device.successful / (device.successful + device.failed) * 1000) / 10 : null,
      averageDurationMs: device.durations.length ? Math.round(device.durations.reduce((sum, value) => sum + value, 0) / device.durations.length) : null,
    })).sort((a, b) => b.total - a.total).slice(0, 20),
  };
}
