import test from "node:test";
import assert from "node:assert/strict";
import { getUixtOutcomeAssessment, validateUixtVerification } from "../src/uixt-recovery.mjs";

test("requires device-side verification after timeout, disconnect or unknown failure", () => {
  for (const category of ["timeout", "device_disconnected", "unknown", "history_persistence"]) {
    const result = getUixtOutcomeAssessment(category);
    assert.equal(result.outcomeStatus, "verification_required");
    assert.equal(result.requiresVerification, true);
    assert.match(result.message, /不要直接重放/);
  }
});

test("does not mark explicit MCP and user cancellation failures as uncertain", () => {
  assert.equal(getUixtOutcomeAssessment("mcp_error").requiresVerification, false);
  assert.equal(getUixtOutcomeAssessment("user_cancelled").requiresVerification, false);
});

test("validates and normalizes manual verification decisions", () => {
  assert.deepEqual(validateUixtVerification({ status: "confirmed_succeeded", note: " checked " }), {
    status: "confirmed_succeeded", note: "checked",
  });
  assert.deepEqual(validateUixtVerification({ status: "unresolved" }), { status: "unresolved", note: "" });
  assert.throws(() => validateUixtVerification({ status: "retry" }), /Verification status/);
  assert.throws(() => validateUixtVerification({ status: "unresolved", note: "x".repeat(501) }), /500 characters/);
});
