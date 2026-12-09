import test from "node:test";
import assert from "node:assert/strict";
import { linkUixtOperationArtifacts } from "../src/uixt-operation-links.mjs";

test("links audit and screenshots to one operation and its resolved device session", () => {
  const result = linkUixtOperationArtifacts({
    operationId: "op-1", sessionId: "session-1",
    audit: { operationId: "request-1", before: { mcpProcessGeneration: 4, sessionId: null } },
    screenshots: [{ id: "image-1", mimeType: "image/png", bytes: 12, capturedAt: "2026-12-09T10:00:00Z", url: "/image-1", operationId: "op-1", sessionId: "session-1" }],
  });
  assert.equal(result.sessionId, "session-1");
  assert.equal(result.audit.operationId, "op-1");
  assert.equal(result.audit.before.sessionId, "session-1");
  assert.equal(result.audit.screenshots[0].operationId, "op-1");
  assert.equal(result.audit.screenshots[0].sessionId, "session-1");
});

test("preserves an explicit audit session and records screenshot persistence errors", () => {
  const result = linkUixtOperationArtifacts({
    operationId: "op-2", sessionId: "new-session",
    audit: { operationId: "op-2", before: { sessionId: "original-session" } },
    screenshotCaptureErrors: ["index file is read-only"],
  });
  assert.equal(result.sessionId, "original-session");
  assert.equal(result.audit.before.sessionId, "original-session");
  assert.deepEqual(result.audit.screenshotCaptureErrors, ["index file is read-only"]);
  assert.deepEqual(result.audit.screenshots, []);
});
