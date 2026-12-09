const ISSUE_STATUSES = new Set(["failed", "error", "verification_required", "interrupted"]);

function safeText(value, limit = 1000) {
  return String(value ?? "").replace(/(password|passwd|token|secret|authorization|cookie|api[-_]?key|credential)(\s*[:=]\s*)[^\s,;]+/ig, "$1$2[REDACTED]").slice(0, limit);
}

export function summarizeUixtDeviceReport({ workflows = [], issueStates = [], generatedAt = new Date().toISOString() } = {}) {
  const devices = new Map();
  const issueStateById = new Map(issueStates.map(item => [item.id, item]));
  const issues = [];
  const batches = workflows.map(workflow => {
    const steps = Array.isArray(workflow.steps) ? workflow.steps : [];
    const counts = { total: steps.length, succeeded: 0, failed: 0, pending: 0, verificationRequired: 0 };
    for (const step of steps) {
      const status = step.status || "pending";
      if (status === "succeeded") counts.succeeded++;
      else if (["failed", "error"].includes(status)) counts.failed++;
      else if (status === "verification_required" || status === "interrupted") counts.verificationRequired++;
      else counts.pending++;
      const device = step.device;
      if (device && typeof device.platform === "string" && typeof device.serial === "string") {
        const key = device.platform + ":" + device.serial;
        if (!devices.has(key)) devices.set(key, { platform: device.platform, serial: device.serial, total: 0, succeeded: 0, failed: 0, pending: 0, verificationRequired: 0, durations: [] });
        const item = devices.get(key);
        item.total++;
        if (status === "succeeded") item.succeeded++;
        else if (["failed", "error"].includes(status)) item.failed++;
        else if (["verification_required", "interrupted"].includes(status)) item.verificationRequired++;
        else item.pending++;
        if (Number.isFinite(step.durationMs) && step.durationMs >= 0) item.durations.push(step.durationMs);
      }
      if (ISSUE_STATUSES.has(status)) {
        const issueId = String(workflow.id) + ":" + String(step.id);
        const lifecycle = issueStateById.get(issueId);
        issues.push({
          id: issueId,
          workflowId: String(workflow.id),
          workflowName: safeText(workflow.name, 120),
          stepId: String(step.id),
          toolName: safeText(step.toolName, 120),
          platform: device?.platform || null,
          serial: device?.serial || null,
          status,
          category: safeText(step.outcomeAssessment?.failureCategory || step.failureCategory || (status === "verification_required" ? "outcome_uncertain" : status), 80),
          summary: safeText(step.error || step.outcomeAssessment?.message || "该步骤需要检查。"),
          verification: step.verification ? {
            decision: step.verification.decision,
            verifiedAt: step.verification.verifiedAt || null,
            note: safeText(step.verification.note, 500),
          } : null,
          createdAt: step.startedAt || workflow.createdAt || null,
          updatedAt: step.finishedAt || workflow.finishedAt || null,
          lifecycleStatus: lifecycle?.status || "open",
          lifecycleNote: lifecycle?.note || "",
          lifecycleUpdatedAt: lifecycle?.updatedAt || null,
          resolvedAt: lifecycle?.resolvedAt || null,
          issueAudit: lifecycle?.audit || [],
        });
      }
    }
    return {
      id: String(workflow.id),
      name: safeText(workflow.name, 120),
      status: workflow.status || "unknown",
      createdAt: workflow.createdAt || null,
      startedAt: workflow.startedAt || null,
      finishedAt: workflow.finishedAt || null,
      counts,
      unresolvedIssues: issues.filter(issue => issue.workflowId === String(workflow.id) && !["resolved", "false_positive"].includes(issue.lifecycleStatus)).length,
    };
  });
  const deviceRows = [...devices.values()].map(item => ({
    platform: item.platform,
    serial: item.serial,
    total: item.total,
    succeeded: item.succeeded,
    failed: item.failed,
    pending: item.pending,
    verificationRequired: item.verificationRequired,
    successRate: item.succeeded + item.failed ? Math.round(item.succeeded / (item.succeeded + item.failed) * 1000) / 10 : null,
    averageDurationMs: item.durations.length ? Math.round(item.durations.reduce((sum, value) => sum + value, 0) / item.durations.length) : null,
  })).sort((a, b) => b.total - a.total);
  return {
    schemaVersion: 1,
    generatedAt,
    summary: {
      batches: batches.length,
      steps: batches.reduce((sum, item) => sum + item.counts.total, 0),
      succeeded: batches.reduce((sum, item) => sum + item.counts.succeeded, 0),
      failed: batches.reduce((sum, item) => sum + item.counts.failed, 0),
      pending: batches.reduce((sum, item) => sum + item.counts.pending, 0),
      verificationRequired: batches.reduce((sum, item) => sum + item.counts.verificationRequired, 0),
      openIssues: issues.filter(issue => !["resolved", "false_positive"].includes(issue.lifecycleStatus)).length,
    },
    devices: deviceRows,
    batches,
    issues: issues.sort((a, b) => String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || ""))),
  };
}
