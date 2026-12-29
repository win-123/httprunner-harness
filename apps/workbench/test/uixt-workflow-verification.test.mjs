import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { canVerifyInterruptedUixtHistory, persistInterruptedUixtVerification, prepareInterruptedUixtVerification } from "../src/uixt-workflow-verification.mjs";
import { createSerialTaskQueue } from "../src/serial-task-queue.mjs";
import { createUixtWorkflowStore } from "../src/uixt-workflow-store.mjs";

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


test("an unresolved historical verification can later be finalized, but final decisions stay immutable", () => {
  const provisional = prepareInterruptedUixtVerification(
    interrupted(), "step-1", "unresolved", "Need another device inspection.", "2026-12-11T00:00:00.000Z",
  );
  assert.equal(provisional.status, "prepared");
  assert.equal(provisional.workflow.steps[0].status, "verification_required");

  const finalized = prepareInterruptedUixtVerification(
    provisional.workflow, "step-1", "confirmed_succeeded", "Observed the completed action.", "2026-12-11T00:05:00.000Z",
  );
  assert.equal(finalized.status, "prepared");
  assert.equal(finalized.workflow.steps[0].status, "succeeded");
  assert.equal(finalized.workflow.steps[0].verification.decision, "confirmed_succeeded");
  assert.equal(
    prepareInterruptedUixtVerification(finalized.workflow, "step-1", "confirmed_not_applied").status,
    "conflict",
  );
});

test("historical verification is published only after durable persistence succeeds", async () => {
  const original = interrupted();
  let writes = 0;
  await assert.rejects(
    persistInterruptedUixtVerification({
      workflow: original,
      stepId: "step-1",
      decision: "confirmed_succeeded",
      note: "Checked device.",
      save: async candidate => {
        writes += 1;
        assert.equal(candidate.steps[0].status, "succeeded");
        throw new Error("disk unavailable");
      },
    }),
    /disk unavailable/,
  );
  assert.equal(writes, 1);
  assert.equal(original.status, "interrupted");
  assert.equal(original.steps[0].status, "verification_required");
  assert.equal(original.steps[0].verification, undefined);

  const retried = await persistInterruptedUixtVerification({
    workflow: original,
    stepId: "step-1",
    decision: "confirmed_succeeded",
    note: "Checked device.",
    verifiedAt: "2026-12-11T00:00:00.000Z",
    save: async candidate => {
      writes += 1;
      assert.equal(candidate.steps[0].status, "succeeded");
    },
  });
  assert.equal(writes, 2);
  assert.equal(retried.status, "prepared");
  assert.equal(retried.workflow.steps[0].status, "succeeded");
  assert.equal(original.steps[0].status, "verification_required");
});


test("serialized concurrent historical decisions cannot overwrite a durable final verification", async () => {
  const queue = createSerialTaskQueue();
  let current = interrupted();
  const writes = [];
  const submit = (decision, note) => queue.run(async () => {
    const result = await persistInterruptedUixtVerification({
      workflow: current,
      stepId: "step-1",
      decision,
      note,
      save: async candidate => {
        writes.push(candidate.steps[0].verification.decision);
        await Promise.resolve();
      },
    });
    if (result.status === "prepared") current = result.workflow;
    return result;
  });

  const [first, second] = await Promise.all([
    submit("confirmed_succeeded", "Device shows completed."),
    submit("confirmed_not_applied", "Device shows no action."),
  ]);
  assert.equal(first.status, "prepared");
  assert.equal(second.status, "conflict");
  assert.deepEqual(writes, ["confirmed_succeeded"]);
  assert.equal(current.steps[0].status, "succeeded");
  assert.equal(current.steps[0].verification.decision, "confirmed_succeeded");
});


test("final historical verification survives store reload without making completed steps retryable", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-verification-reload-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    const historical = {
      id: "wf-reload",
      status: "interrupted",
      steps: [
        { id: "already-done", status: "succeeded", verification: { decision: "confirmed_succeeded", note: "Observed complete.", verifiedAt: "2026-12-11T00:00:00.000Z" } },
        { id: "not-applied", status: "verified_not_applied", verification: { decision: "confirmed_not_applied", note: "No action observed.", verifiedAt: "2026-12-11T00:01:00.000Z" } },
        { id: "not-started", status: "pending" },
      ],
    };
    await store.save(historical);

    const restartedStore = createUixtWorkflowStore({ filePath });
    const [reloaded] = await restartedStore.load();
    assert.equal(reloaded.status, "interrupted");
    assert.equal(reloaded.steps[0].status, "succeeded");
    assert.equal(reloaded.steps[0].verification.decision, "confirmed_succeeded");
    assert.equal(reloaded.steps[1].status, "verified_not_applied");
    assert.equal(reloaded.steps[1].verification.decision, "confirmed_not_applied");
    assert.equal(reloaded.steps[2].status, "pending");
    assert.equal(
      prepareInterruptedUixtVerification(reloaded, "already-done", "confirmed_not_applied").status,
      "conflict",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
