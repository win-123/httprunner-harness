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
