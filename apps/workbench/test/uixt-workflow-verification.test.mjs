import test from "node:test";
import assert from "node:assert/strict";
import { canVerifyInterruptedUixtHistory, prepareInterruptedUixtVerification } from "../src/uixt-workflow-verification.mjs";

function interrupted() {
  return { id: "wf-1", status: "interrupted", steps: [{ id: "step-1", status: "verification_required" }] };
}

test("prepares historical verification without mutating the stored workflow", () => {
  const original = interrupted();
  const result = prepareInterruptedUixtVerification(original, "step-1", "confirmed_succeeded", "Checked device.", "2026-12-11T00:00:00.000Z");
  assert.equal(result.status, "prepared");
  assert.equal(result.workflow.steps[0].status, "succeeded");
  assert.deepEqual(result.workflow.steps[0].verification, { decision: "confirmed_succeeded", note: "Checked device.", verifiedAt: "2026-12-11T00:00:00.000Z" });
  assert.equal(original.steps[0].status, "verification_required");
  assert.equal(original.steps[0].verification, undefined);
});

test("historical verification is idempotent for the same decision and rejects a different decision", () => {
  const first = prepareInterruptedUixtVerification(interrupted(), "step-1", "confirmed_not_applied", "Not applied.", "2026-12-11T00:00:00.000Z");
  assert.equal(first.status, "prepared");
  assert.equal(prepareInterruptedUixtVerification(first.workflow, "step-1", "confirmed_not_applied", "Not applied.").status, "unchanged");
  assert.equal(prepareInterruptedUixtVerification(first.workflow, "step-1", "confirmed_succeeded", "Applied.").status, "conflict");
});

test("rejects invalid or non-interrupted historical verification", () => {
  assert.equal(prepareInterruptedUixtVerification(interrupted(), "step-1", "bad").status, "invalid");
  assert.equal(prepareInterruptedUixtVerification({ ...interrupted(), status: "succeeded" }, "step-1", "unresolved").status, "not_verifiable");
  assert.equal(prepareInterruptedUixtVerification(interrupted(), "missing", "unresolved").status, "not_verifiable");
});

test("active manager workflows never fall back to stale interrupted history", () => {
  const historical = interrupted();
  assert.equal(canVerifyInterruptedUixtHistory(null, historical), true);
  assert.equal(canVerifyInterruptedUixtHistory({ id: historical.id, status: "verification_required" }, historical), false);
  assert.equal(canVerifyInterruptedUixtHistory(null, { ...historical, status: "paused" }), false);
});
