import test from "node:test";
import assert from "node:assert/strict";
import { summarizeUixtDeviceReport } from "../src/uixt-device-report.mjs";

test("builds batch, per-device, and issue summaries from workflow history", () => {
  const report = summarizeUixtDeviceReport({
    generatedAt: "2026-12-09T10:00:00.000Z",
    workflows: [{
      id: "wf-1", name: "Android regression", status: "verification_required", createdAt: "2026-12-09T09:00:00.000Z",
      steps: [
        { id: "a", toolName: "tap", status: "succeeded", device: { platform: "android", serial: "A" }, durationMs: 100 },
        { id: "b", toolName: "swipe", status: "verification_required", device: { platform: "android", serial: "A" }, durationMs: 200, error: "connection lost", outcomeAssessment: { failureCategory: "device_disconnected" } },
        { id: "c", toolName: "read", status: "pending", device: { platform: "ios", serial: "I" } },
      ],
    }],
  });
  assert.deepEqual(report.summary, { batches: 1, steps: 3, succeeded: 1, failed: 0, pending: 1, verificationRequired: 1, openIssues: 1 });
  assert.equal(report.devices.find(item => item.serial === "A").successRate, 100);
  assert.equal(report.devices.find(item => item.serial === "A").averageDurationMs, 150);
  assert.equal(report.issues[0].id, "wf-1:b");
  assert.equal(report.issues[0].category, "device_disconnected");
  assert.equal(report.batches[0].unresolvedIssues, 1);
});

test("tracks failed and interrupted steps while keeping issue identifiers stable", () => {
  const workflow = { id: "wf-2", status: "interrupted", steps: [
    { id: "x", toolName: "launch", status: "failed", error: "failed" },
    { id: "y", toolName: "tap", status: "interrupted", device: { platform: "ios", serial: "phone" } },
  ] };
  const first = summarizeUixtDeviceReport({ workflows: [workflow] });
  const second = summarizeUixtDeviceReport({ workflows: [workflow] });
  assert.deepEqual(first.issues.map(item => item.id), ["wf-2:x", "wf-2:y"]);
  assert.deepEqual(first.issues.map(item => item.id), second.issues.map(item => item.id));
  assert.equal(first.summary.failed, 1);
  assert.equal(first.summary.verificationRequired, 1);
});

test("redacts credential-like values in issue descriptions and verification notes", () => {
  const report = summarizeUixtDeviceReport({ workflows: [{
    id: "wf-3", steps: [{
      id: "s", toolName: "tap", status: "failed", error: "token=super-secret",
      verification: { decision: "unresolved", note: "password:private-value" },
    }],
  }] });
  assert.equal(report.issues[0].summary, "token=[REDACTED]");
  assert.equal(report.issues[0].verification.note, "password:[REDACTED]");
});

test("returns an empty deterministic report when no workflow history exists", () => {
  const report = summarizeUixtDeviceReport({ workflows: [], generatedAt: "2026-12-09T10:00:00.000Z" });
  assert.deepEqual(report.summary, { batches: 0, steps: 0, succeeded: 0, failed: 0, pending: 0, verificationRequired: 0, openIssues: 0 });
  assert.deepEqual(report.devices, []);
  assert.deepEqual(report.batches, []);
  assert.deepEqual(report.issues, []);
});

test("applies persisted issue lifecycle without changing workflow step outcomes", () => {
  const workflow = { id: "wf-life", status: "failed", steps: [
    { id: "step-a", toolName: "tap", status: "failed", error: "device rejected action" },
    { id: "step-b", toolName: "swipe", status: "interrupted" },
  ] };
  const report = summarizeUixtDeviceReport({
    workflows: [workflow],
    issueStates: [
      { id: "wf-life:step-a", status: "resolved", note: "Fixed and verified", updatedAt: "2026-12-09T11:00:00.000Z", resolvedAt: "2026-12-09T11:00:00.000Z", audit: [] },
      { id: "wf-life:step-b", status: "in_progress", note: "Reconnecting device", updatedAt: "2026-12-09T11:01:00.000Z", audit: [] },
    ],
  });
  assert.equal(report.summary.openIssues, 1);
  assert.equal(report.batches[0].unresolvedIssues, 1);
  assert.equal(report.issues.find(item => item.id === "wf-life:step-a").lifecycleStatus, "resolved");
  assert.equal(report.issues.find(item => item.id === "wf-life:step-b").lifecycleStatus, "in_progress");
  assert.equal(report.summary.failed, 1);
  assert.equal(report.summary.verificationRequired, 1);
});
