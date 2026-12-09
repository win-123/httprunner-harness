const ACTIVE_WORKFLOW_STATUSES = new Set(["queued", "running", "paused", "cancelling"]);
const UNCERTAIN_STEP_STATUSES = new Set(["running", "verification_required", "interrupted"]);

export function diagnoseUixtAssociations({ runs = [], workflows = [], sessions = [], screenshots = [] } = {}) {
  const issues = [];
  const sessionById = new Map(sessions.map(session => [session.id, session]));
  const workflowById = new Map(workflows.map(workflow => [workflow.id, workflow]));
  const operationById = new Map();
  for (const run of runs) {
    if (run?.kind !== "uixt") continue;
    const operationId = run.operationId || run.id;
    if (operationById.has(operationId)) {
      issues.push({ code: "operation-id-duplicate", severity: "warning", operationId, runId: run.id, previousRunId: operationById.get(operationId).id });
    } else operationById.set(operationId, run);
    const audit = run.uixt?.audit;
    if (audit?.operationId && audit.operationId !== operationId) {
      issues.push({ code: "audit-operation-id-mismatch", severity: "warning", operationId, auditOperationId: audit.operationId, runId: run.id });
    }
    if (run.status === "succeeded" && audit && audit.outcome !== "succeeded") {
      issues.push({ code: "audit-run-outcome-mismatch", severity: "warning", operationId, runId: run.id, runStatus: run.status, auditOutcome: audit.outcome ?? null });
    } else if (run.status === "failed" && audit?.outcome === "succeeded") {
      issues.push({ code: "audit-run-outcome-mismatch", severity: "warning", operationId, runId: run.id, runStatus: run.status, auditOutcome: audit.outcome });
    }
    if (!audit) {
      issues.push({ code: "operation-audit-missing", severity: "warning", operationId, runId: run.id });
      continue;
    }
    for (const sessionId of new Set([audit.before?.sessionId, audit.after?.sessionId, run.uixt?.sessionId].filter(Boolean))) {
      if (!sessionById.has(sessionId)) issues.push({ code: "operation-session-missing", severity: "warning", operationId, runId: run.id, sessionId });
    }
    for (const [workflowId, stepId] of [[audit.before?.workflowId, audit.before?.workflowStepId], [audit.after?.workflowId, audit.after?.workflowStepId]]) {
      if (workflowId && !workflowById.has(workflowId)) issues.push({ code: "operation-workflow-missing", severity: "warning", operationId, workflowId, workflowStepId: stepId ?? null });
      else if (workflowId && stepId && !workflowById.get(workflowId)?.steps?.some(step => step.id === stepId)) {
        issues.push({ code: "operation-workflow-step-missing", severity: "warning", operationId, workflowId, workflowStepId: stepId });
      }
    }
    const screenshotErrors = run.uixt?.screenshotCaptureErrors
      ?? (run.uixt?.screenshotCaptureError ? [run.uixt.screenshotCaptureError] : []);
    if (screenshotErrors.length) {
      issues.push({
        code: "screenshot-capture-failed",
        severity: "warning",
        operationId,
        runId: run.id,
        failedCaptures: screenshotErrors.length,
      });
    }
    const auditScreenshotIds = new Set((audit.screenshots ?? []).map(item => item?.id).filter(Boolean));
    const runScreenshotIds = new Set((run.uixt?.screenshots ?? []).map(item => item?.id).filter(Boolean));
    for (const screenshotId of auditScreenshotIds) {
      if (!runScreenshotIds.has(screenshotId)) {
        issues.push({ code: "audit-screenshot-link-missing", severity: "warning", operationId, runId: run.id, screenshotId });
      }
    }
    if (audit.outcome === "running" || !run.finishedAt) {
      issues.push({ code: "operation-outcome-incomplete", severity: "verification_required", operationId, runId: run.id });
    }
    if (audit.outcome === "verification_required" || run.uixt?.outcomeAssessment?.requiresVerification) {
      issues.push({ code: "operation-requires-verification", severity: "verification_required", operationId, runId: run.id });
    }
  }
  for (const workflow of workflows) {
    if (ACTIVE_WORKFLOW_STATUSES.has(workflow.status)) {
      issues.push({ code: "workflow-status-active-at-diagnosis", severity: "verification_required", workflowId: workflow.id, status: workflow.status });
    }
    for (const step of workflow.steps || []) {
      const linkedOperationId = step.operationId || step.runId;
      if (linkedOperationId && !operationById.has(linkedOperationId)) {
        issues.push({ code: "workflow-step-operation-missing", severity: "warning", workflowId: workflow.id, workflowStepId: step.id, operationId: linkedOperationId });
      }
      if (UNCERTAIN_STEP_STATUSES.has(step.status)) {
        issues.push({ code: "workflow-step-uncertain", severity: "verification_required", workflowId: workflow.id, workflowStepId: step.id, status: step.status });
      }
    }
  }
  for (const screenshot of screenshots) {
    if (screenshot.operationId && !operationById.has(screenshot.operationId)) {
      issues.push({ code: "screenshot-operation-missing", severity: "warning", screenshotId: screenshot.id, operationId: screenshot.operationId });
    }
    if (screenshot.sessionId && !sessionById.has(screenshot.sessionId)) {
      issues.push({ code: "screenshot-session-missing", severity: "warning", screenshotId: screenshot.id, sessionId: screenshot.sessionId });
    }
    if (screenshot.workflowId && !workflowById.has(screenshot.workflowId)) {
      issues.push({ code: "screenshot-workflow-missing", severity: "warning", screenshotId: screenshot.id, workflowId: screenshot.workflowId });
    } else if (screenshot.workflowId && screenshot.workflowStepId
      && !workflowById.get(screenshot.workflowId)?.steps?.some(step => step.id === screenshot.workflowStepId)) {
      issues.push({ code: "screenshot-workflow-step-missing", severity: "warning", screenshotId: screenshot.id, workflowId: screenshot.workflowId, workflowStepId: screenshot.workflowStepId });
    }
  }
  return {
    generatedAt: new Date().toISOString(),
    summary: {
      operations: runs.filter(run => run?.kind === "uixt").length,
      workflows: workflows.length,
      sessions: sessions.length,
      screenshots: screenshots.length,
      issues: issues.length,
      verificationRequired: issues.filter(issue => issue.severity === "verification_required").length,
    },
    issues,
    readOnly: true,
    automaticReplay: false,
  };
}
