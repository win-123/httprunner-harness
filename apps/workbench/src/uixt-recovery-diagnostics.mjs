const ACTIVE_WORKFLOW_STATUSES = new Set(["queued", "running", "paused", "cancelling"]);
const UNCERTAIN_STEP_STATUSES = new Set(["running", "verification_required", "interrupted"]);

export function diagnoseUixtAssociations({ runs = [], workflows = [], sessions = [], screenshots = [] } = {}) {
  const issues = [];
  const sessionById = new Map(sessions.map(session => [session.id, session]));
  const workflowById = new Map(workflows.map(workflow => [workflow.id, workflow]));
  const operationById = new Map();
  const runById = new Map();
  const screenshotById = new Map();
  for (const screenshot of screenshots) {
    if (!screenshot?.id) continue;
    if (screenshotById.has(screenshot.id)) {
      issues.push({ code: "screenshot-id-duplicate", severity: "warning", screenshotId: screenshot.id });
    } else screenshotById.set(screenshot.id, screenshot);
  }
  for (const run of runs) {
    if (run?.id) runById.set(run.id, run);
    if (run?.kind !== "uixt") continue;
    const operationId = run.operationId || run.id;
    if (operationById.has(operationId)) {
      issues.push({ code: "operation-id-duplicate", severity: "warning", operationId, runId: run.id, previousRunId: operationById.get(operationId).id });
    } else operationById.set(operationId, run);
    if (!operationById.has(run.id)) operationById.set(run.id, run);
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
    const linkedSessionIds = [...new Set([audit.before?.sessionId, audit.after?.sessionId, run.uixt?.sessionId].filter(Boolean))];
    for (const sessionId of linkedSessionIds) {
      if (!sessionById.has(sessionId)) issues.push({ code: "operation-session-missing", severity: "warning", operationId, runId: run.id, sessionId });
    }
    for (const [side, connection] of [["before", audit.before], ["after", audit.after]]) {
      const sessionId = connection?.sessionId;
      const expectedGeneration = connection?.mcpProcessGeneration;
      if (!sessionId || !Number.isSafeInteger(expectedGeneration)) continue;
      const session = sessionById.get(sessionId);
      if (!session || !Number.isSafeInteger(session.mcpProcessGeneration)) continue;
      if (session.mcpProcessGeneration !== expectedGeneration) {
        issues.push({
          code: "operation-session-generation-mismatch",
          severity: "verification_required",
          operationId,
          runId: run.id,
          side,
          sessionId,
          expectedGeneration,
          sessionGeneration: session.mcpProcessGeneration,
        });
      }
    }
    if (audit.before?.sessionId && audit.after?.sessionId && audit.before.sessionId !== audit.after.sessionId) {
      issues.push({ code: "operation-session-transition-mismatch", severity: "verification_required", operationId, runId: run.id, beforeSessionId: audit.before.sessionId, afterSessionId: audit.after.sessionId });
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
      const storedScreenshot = screenshotById.get(screenshotId);
      if (!storedScreenshot) {
        issues.push({ code: "audit-screenshot-record-missing", severity: "warning", operationId, runId: run.id, screenshotId });
        continue;
      }
      const mismatches = [];
      if (storedScreenshot.operationId && storedScreenshot.operationId !== operationId) mismatches.push("operationId");
      if (storedScreenshot.runId && storedScreenshot.runId !== run.id) mismatches.push("runId");
      const expectedSessionIds = [audit.before?.sessionId, audit.after?.sessionId, run.uixt?.sessionId].filter(Boolean);
      if (storedScreenshot.sessionId && expectedSessionIds.length && !expectedSessionIds.includes(storedScreenshot.sessionId)) mismatches.push("sessionId");
      const expectedDevice = audit.device ?? run.uixt?.device;
      if (storedScreenshot.device && expectedDevice
        && (storedScreenshot.device.platform !== expectedDevice.platform || storedScreenshot.device.serial !== expectedDevice.serial)) mismatches.push("device");
      if (storedScreenshot.workflowId && ![audit.before?.workflowId, audit.after?.workflowId].includes(storedScreenshot.workflowId)) mismatches.push("workflowId");
      if (storedScreenshot.workflowStepId && ![audit.before?.workflowStepId, audit.after?.workflowStepId].includes(storedScreenshot.workflowStepId)) mismatches.push("workflowStepId");
      if (mismatches.length) issues.push({ code: "audit-screenshot-metadata-mismatch", severity: "warning", operationId, runId: run.id, screenshotId, fields: mismatches });
    }
    const timestampFields = [
      ["audit.requestedAt", audit.requestedAt],
      ["audit.finishedAt", audit.finishedAt],
      ["run.startedAt", run.startedAt],
      ["run.finishedAt", run.finishedAt],
    ];
    for (const [field, value] of timestampFields) {
      if (value != null && (typeof value !== "string" || !Number.isFinite(Date.parse(value)))) {
        issues.push({ code: "audit-timestamp-invalid", severity: "warning", operationId, runId: run.id, field });
      }
    }
    const requestedAt = Date.parse(audit.requestedAt || run.startedAt || "");
    const finishedAt = Date.parse(audit.finishedAt || run.finishedAt || "");
    if (Number.isFinite(requestedAt) && Number.isFinite(finishedAt) && finishedAt < requestedAt) {
      issues.push({ code: "audit-timestamp-order-invalid", severity: "warning", operationId, runId: run.id });
    }
    if (audit.device?.platform && run.uixt?.device?.platform && audit.device.platform !== run.uixt.device.platform) {
      issues.push({ code: "audit-device-platform-mismatch", severity: "verification_required", operationId, runId: run.id });
    }
    if (audit.device?.serial && run.uixt?.device?.serial && audit.device.serial !== run.uixt.device.serial) {
      issues.push({ code: "audit-device-serial-mismatch", severity: "verification_required", operationId, runId: run.id });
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
      const linkedRun = linkedOperationId ? operationById.get(linkedOperationId) : null;
      if (linkedOperationId && !linkedRun) {
        issues.push({ code: "workflow-step-operation-missing", severity: "warning", workflowId: workflow.id, workflowStepId: step.id, operationId: linkedOperationId });
      } else if (linkedRun && ((step.status === "succeeded" && linkedRun.status !== "succeeded")
        || (step.status === "failed" && linkedRun.status !== "failed"))) {
        issues.push({
          code: "workflow-step-operation-outcome-mismatch",
          severity: "verification_required",
          workflowId: workflow.id,
          workflowStepId: step.id,
          operationId: linkedRun.operationId || linkedRun.id,
          runId: linkedRun.id,
          stepStatus: step.status,
          runStatus: linkedRun.status,
        });
      }
      if (UNCERTAIN_STEP_STATUSES.has(step.status)) {
        issues.push({ code: "workflow-step-uncertain", severity: "verification_required", workflowId: workflow.id, workflowStepId: step.id, status: step.status });
      }
    }
  }
  for (const screenshot of screenshots) {
    if (screenshot.runId && !runById.has(screenshot.runId)) {
      issues.push({ code: "screenshot-run-missing", severity: "warning", screenshotId: screenshot.id, runId: screenshot.runId });
    }
    const screenshotOperation = screenshot.operationId ? operationById.get(screenshot.operationId) : null;
    if (screenshot.operationId && !screenshotOperation) {
      issues.push({ code: "screenshot-operation-missing", severity: "warning", screenshotId: screenshot.id, operationId: screenshot.operationId });
    }
    if (screenshot.runId && runById.has(screenshot.runId) && screenshotOperation
      && runById.get(screenshot.runId).id !== screenshotOperation.id) {
      issues.push({ code: "screenshot-run-operation-mismatch", severity: "warning", screenshotId: screenshot.id, runId: screenshot.runId, operationId: screenshot.operationId });
    }
    if (screenshot.sessionId && !sessionById.has(screenshot.sessionId)) {
      issues.push({ code: "screenshot-session-missing", severity: "warning", screenshotId: screenshot.id, sessionId: screenshot.sessionId });
    } else if (screenshot.sessionId && screenshot.device) {
      const sessionDevice = sessionById.get(screenshot.sessionId)?.device;
      if (sessionDevice && (sessionDevice.platform !== screenshot.device.platform || sessionDevice.serial !== screenshot.device.serial)) {
        issues.push({ code: "screenshot-session-device-mismatch", severity: "warning", screenshotId: screenshot.id, sessionId: screenshot.sessionId });
      }
    }
    if (screenshot.workflowStepId && !screenshot.workflowId) {
      issues.push({ code: "screenshot-workflow-link-incomplete", severity: "warning", screenshotId: screenshot.id, workflowStepId: screenshot.workflowStepId });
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
