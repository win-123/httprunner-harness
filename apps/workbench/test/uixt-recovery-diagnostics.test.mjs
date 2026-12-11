import test from "node:test";
import assert from "node:assert/strict";
import { diagnoseUixtAssociations } from "../src/uixt-recovery-diagnostics.mjs";

test("diagnoses broken operation, workflow, session and screenshot associations", () => {
  const result = diagnoseUixtAssociations({
    runs: [{ id: "run-1", kind: "uixt", operationId: "op-1", finishedAt: "2026-12-09T10:00:00Z",
      uixt: { audit: { operationId: "op-1", outcome: "succeeded", before: { sessionId: "missing-session", workflowId: "missing-workflow", workflowStepId: "step-x" } } } }],
    workflows: [{ id: "wf-1", status: "interrupted", steps: [{ id: "step-1", status: "verification_required" }] }],
    sessions: [{ id: "session-1", status: "closed" }],
    screenshots: [
      { id: "shot-1", operationId: "missing-operation", sessionId: "missing-session", workflowId: "wf-1", workflowStepId: "missing-step" },
    ],
  });
  const codes = result.issues.map(issue => issue.code);
  assert.ok(codes.includes("operation-session-missing"));
  assert.ok(codes.includes("operation-workflow-missing"));
  assert.ok(codes.includes("screenshot-operation-missing"));
  assert.ok(codes.includes("screenshot-session-missing"));
  assert.ok(codes.includes("screenshot-workflow-step-missing"));
  assert.ok(codes.includes("workflow-step-uncertain"));
  assert.equal(result.readOnly, true);
  assert.equal(result.automaticReplay, false);
});

test("does not flag consistent operation and artifact associations", () => {
  const result = diagnoseUixtAssociations({
    runs: [{ id: "op-1", kind: "uixt", operationId: "op-1", finishedAt: "2026-12-09T10:00:00Z",
      uixt: { sessionId: "session-1", audit: { operationId: "op-1", outcome: "succeeded", before: { sessionId: "session-1", workflowId: "wf-1", workflowStepId: "step-1" } } } }],
    workflows: [{ id: "wf-1", status: "succeeded", steps: [{ id: "step-1", status: "succeeded" }] }],
    sessions: [{ id: "session-1", status: "closed" }],
    screenshots: [{ id: "shot-1", operationId: "op-1", sessionId: "session-1", workflowId: "wf-1", workflowStepId: "step-1" }],
  });
  assert.deepEqual(result.issues, []);
});


test("diagnoses duplicate operation IDs and audit/run outcome contradictions", () => {
  const result = diagnoseUixtAssociations({
    runs: [
      { id: "run-a", kind: "uixt", operationId: "op-duplicate", status: "succeeded", finishedAt: "2026-12-09T10:00:00Z",
        uixt: { audit: { operationId: "different-op", outcome: "failed" } } },
      { id: "run-b", kind: "uixt", operationId: "op-duplicate", status: "failed", finishedAt: "2026-12-09T10:01:00Z",
        uixt: { audit: { operationId: "op-duplicate", outcome: "succeeded" } } },
    ],
  });
  const codes = result.issues.map(issue => issue.code);
  assert.ok(codes.includes("operation-id-duplicate"));
  assert.ok(codes.includes("audit-operation-id-mismatch"));
  assert.equal(codes.filter(code => code === "audit-run-outcome-mismatch").length, 2);
});

test("diagnoses workflow steps linked to operations that are absent from history", () => {
  const result = diagnoseUixtAssociations({
    workflows: [{ id: "wf-linked", status: "interrupted", steps: [
      { id: "step-linked", status: "pending", operationId: "missing-op" },
    ] }],
  });
  assert.ok(result.issues.some(issue => issue.code === "workflow-step-operation-missing"
    && issue.workflowStepId === "step-linked" && issue.operationId === "missing-op"));
  assert.equal(result.readOnly, true);
  assert.equal(result.automaticReplay, false);
});


test("reports screenshot evidence capture failures and dangling audit screenshot links", () => {
  const result = diagnoseUixtAssociations({
    runs: [{
      id: "run-evidence", kind: "uixt", operationId: "op-evidence",
      status: "succeeded", finishedAt: "2026-12-09T10:02:00Z",
      uixt: {
        screenshots: [],
        screenshotCaptureErrors: ["disk unavailable", "index write failed"],
        audit: {
          operationId: "op-evidence",
          outcome: "succeeded",
          screenshots: [{ id: "shot-not-in-run" }],
        },
      },
    }],
  });
  const capture = result.issues.find(issue => issue.code === "screenshot-capture-failed");
  assert.equal(capture.failedCaptures, 2);
  assert.ok(result.issues.some(issue => issue.code === "audit-screenshot-link-missing"
    && issue.screenshotId === "shot-not-in-run"));
  assert.equal(result.readOnly, true);
  assert.equal(result.automaticReplay, false);
});


test("detects screenshot run, operation, session-device and incomplete workflow links", () => {
  const result = diagnoseUixtAssociations({
    runs: [
      { id: "run-1", kind: "uixt", operationId: "op-1", status: "succeeded", finishedAt: "2026-12-09T10:00:00Z",
        uixt: { audit: { outcome: "succeeded" } } },
      { id: "run-2", kind: "uixt", operationId: "op-2", status: "succeeded", finishedAt: "2026-12-09T10:01:00Z",
        uixt: { audit: { outcome: "succeeded" } } },
    ],
    sessions: [{ id: "session-1", device: { platform: "android", serial: "device-a" }, status: "closed" }],
    workflows: [],
    screenshots: [
      { id: "shot-missing-run", runId: "unknown-run" },
      { id: "shot-mismatch", runId: "run-1", operationId: "op-2" },
      { id: "shot-device-mismatch", sessionId: "session-1", device: { platform: "ios", serial: "device-b" } },
      { id: "shot-incomplete-workflow", workflowStepId: "step-without-workflow" },
    ],
  });
  const codes = result.issues.map(issue => issue.code);
  assert.ok(codes.includes("screenshot-run-missing"));
  assert.ok(codes.includes("screenshot-run-operation-mismatch"));
  assert.ok(codes.includes("screenshot-session-device-mismatch"));
  assert.ok(codes.includes("screenshot-workflow-link-incomplete"));
  assert.equal(result.readOnly, true);
  assert.equal(result.automaticReplay, false);
});

test("matches workflow step runId against run identity and diagnoses outcome contradictions", () => {
  const result = diagnoseUixtAssociations({
    runs: [{ id: "run-identity", kind: "uixt", operationId: "operation-identity",
      status: "failed", finishedAt: "2026-12-09T10:00:00Z",
      uixt: { audit: { outcome: "failed" } } }],
    workflows: [{ id: "workflow-identity", status: "failed", steps: [
      { id: "step-identity", status: "succeeded", runId: "run-identity" },
    ] }],
  });
  const mismatch = result.issues.find(issue => issue.code === "workflow-step-operation-outcome-mismatch");
  assert.equal(mismatch.workflowStepId, "step-identity");
  assert.equal(mismatch.runId, "run-identity");
  assert.equal(mismatch.stepStatus, "succeeded");
  assert.equal(mismatch.runStatus, "failed");
  assert.equal(result.automaticReplay, false);
});

test("flags session changes across one operation as requiring verification", () => {
  const result = diagnoseUixtAssociations({
    runs: [{ id: "run-session-change", kind: "uixt", operationId: "op-session-change",
      status: "succeeded", finishedAt: "2026-12-09T10:00:00Z",
      uixt: { audit: { outcome: "succeeded", before: { sessionId: "session-before" }, after: { sessionId: "session-after" } } } }],
    sessions: [
      { id: "session-before", device: { platform: "android", serial: "device-a" } },
      { id: "session-after", device: { platform: "android", serial: "device-a" } },
    ],
  });
  const issue = result.issues.find(item => item.code === "operation-session-transition-mismatch");
  assert.equal(issue.beforeSessionId, "session-before");
  assert.equal(issue.afterSessionId, "session-after");
  assert.equal(issue.severity, "verification_required");
});

test("diagnoses duplicate persisted screenshots and audit evidence metadata mismatches", () => {
  const result = diagnoseUixtAssociations({
    runs: [{
      id: "run-evidence", kind: "uixt", operationId: "op-evidence",
      status: "succeeded", startedAt: "2026-12-09T10:00:00Z", finishedAt: "2026-12-09T10:01:00Z",
      uixt: {
        device: { platform: "android", serial: "device-a" },
        screenshots: [{ id: "shot-1" }],
        audit: {
          operationId: "op-evidence", outcome: "succeeded",
          requestedAt: "2026-12-09T10:00:00Z", finishedAt: "2026-12-09T10:01:00Z",
          device: { platform: "android", serial: "device-a" },
          after: { sessionId: "session-a", workflowId: "wf-a", workflowStepId: "step-a" },
          screenshots: [{ id: "shot-1" }],
        },
      },
    }],
    sessions: [{ id: "session-a" }],
    workflows: [{ id: "wf-a", status: "succeeded", steps: [{ id: "step-a", status: "succeeded" }] }],
    screenshots: [
      { id: "shot-1", operationId: "op-other", runId: "run-other", sessionId: "session-other", workflowId: "wf-other", workflowStepId: "step-other" },
      { id: "shot-1", operationId: "op-evidence", runId: "run-evidence" },
    ],
  });
  const codes = result.issues.map(issue => issue.code);
  assert.ok(codes.includes("screenshot-id-duplicate"));
  assert.ok(codes.includes("audit-screenshot-metadata-mismatch"));
  assert.ok(codes.includes("audit-screenshot-record-missing") === false);
  const mismatch = result.issues.find(issue => issue.code === "audit-screenshot-metadata-mismatch");
  assert.deepEqual(mismatch.fields, ["operationId", "runId", "sessionId", "workflowId", "workflowStepId"]);
  assert.equal(result.readOnly, true);
  assert.equal(result.automaticReplay, false);
});

test("diagnoses missing persisted audit screenshots, invalid audit timestamps and device identity mismatches", () => {
  const result = diagnoseUixtAssociations({
    runs: [{
      id: "run-audit-integrity", kind: "uixt", operationId: "op-audit-integrity",
      status: "succeeded", startedAt: "2026-12-09T10:00:00Z", finishedAt: "2026-12-09T10:01:00Z",
      uixt: {
        device: { platform: "android", serial: "device-a" },
        screenshots: [],
        audit: {
          operationId: "op-audit-integrity", outcome: "succeeded",
          requestedAt: "2026-12-09T10:02:00Z", finishedAt: "2026-12-09T10:01:00Z",
          device: { platform: "ios", serial: "device-b" },
          screenshots: [{ id: "shot-missing" }],
        },
      },
    }],
  });
  const codes = result.issues.map(issue => issue.code);
  assert.ok(codes.includes("audit-screenshot-link-missing"));
  assert.ok(codes.includes("audit-screenshot-record-missing"));
  assert.ok(codes.includes("audit-timestamp-order-invalid"));
  assert.ok(codes.includes("audit-device-platform-mismatch"));
  assert.ok(codes.includes("audit-device-serial-mismatch"));
  assert.equal(result.automaticReplay, false);
});


test("diagnoses malformed audit timestamps and screenshot session or device identity mismatches", () => {
  const result = diagnoseUixtAssociations({
    runs: [{
      id: "run-invalid-metadata", kind: "uixt", operationId: "op-invalid-metadata",
      status: "succeeded", startedAt: "not-a-timestamp", finishedAt: "2026-12-09T10:01:00Z",
      uixt: {
        sessionId: "session-current",
        device: { platform: "android", serial: "device-current" },
        screenshots: [{ id: "shot-cross-session-device" }],
        audit: {
          operationId: "op-invalid-metadata", outcome: "succeeded",
          requestedAt: "not-a-timestamp",
          device: { platform: "android", serial: "device-current" },
          screenshots: [{ id: "shot-cross-session-device" }],
        },
      },
    }],
    sessions: [{ id: "session-current", device: { platform: "android", serial: "device-current" } }],
    screenshots: [{
      id: "shot-cross-session-device",
      operationId: "op-invalid-metadata",
      runId: "run-invalid-metadata",
      sessionId: "session-other",
      device: { platform: "ios", serial: "device-other" },
    }],
  });
  const invalidTimestamps = result.issues.filter(issue => issue.code === "audit-timestamp-invalid");
  assert.deepEqual(invalidTimestamps.map(issue => issue.field).sort(), ["audit.requestedAt", "run.startedAt"]);
  const mismatch = result.issues.find(issue => issue.code === "audit-screenshot-metadata-mismatch");
  assert.deepEqual(mismatch.fields, ["sessionId", "device"]);
  assert.equal(result.readOnly, true);
  assert.equal(result.automaticReplay, false);
});


test("requires verification when an operation audit generation disagrees with its linked session", () => {
  const result = diagnoseUixtAssociations({
    runs: [{
      id: "run-generation-mismatch", kind: "uixt", operationId: "op-generation-mismatch",
      status: "succeeded", finishedAt: "2026-12-09T10:01:00Z",
      uixt: {
        audit: {
          operationId: "op-generation-mismatch",
          outcome: "succeeded",
          before: { sessionId: "session-generation-mismatch", mcpProcessGeneration: 8 },
          after: { sessionId: "session-generation-mismatch", mcpProcessGeneration: 8 },
        },
      },
    }],
    sessions: [{
      id: "session-generation-mismatch",
      status: "closed",
      mcpProcessGeneration: 7,
      device: { platform: "android", serial: "device-generation-mismatch" },
    }],
  });
  const mismatches = result.issues.filter(issue => issue.code === "operation-session-generation-mismatch");
  assert.deepEqual(mismatches.map(issue => issue.side), ["before", "after"]);
  assert.ok(mismatches.every(issue => issue.severity === "verification_required"
    && issue.expectedGeneration === 8 && issue.sessionGeneration === 7));
  assert.equal(result.automaticReplay, false);
});
