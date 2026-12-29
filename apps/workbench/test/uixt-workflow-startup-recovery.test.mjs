import test from "node:test";
import assert from "node:assert/strict";
import { recoverInterruptedUixtWorkflowHistory } from "../src/uixt-workflow-startup-recovery.mjs";

test("isolates startup recovery failures and retains failed records for retry", async () => {
  const history = [
    { id: "wf-fail", status: "running", steps: [{ id: "a", status: "running" }] },
    { id: "wf-ok", status: "queued", steps: [{ id: "b", status: "pending" }] },
    { id: "wf-done", status: "succeeded", steps: [] },
  ];
  const originalFailedRecord = structuredClone(history[0]);
  const attempted = [];
  const diagnostics = [];
  const result = await recoverInterruptedUixtWorkflowHistory(history, {
    save: async candidate => {
      attempted.push(candidate.id);
      if (candidate.id === "wf-fail") throw new Error("disk unavailable");
    },
    onError: (error, workflow) => diagnostics.push({ message: error.message, id: workflow.id }),
  });

  assert.deepEqual(attempted, ["wf-fail", "wf-ok"]);
  assert.deepEqual(result, { recovered: 1, failed: 1 });
  assert.deepEqual(history[0], originalFailedRecord);
  assert.equal(history[1].status, "interrupted");
  assert.equal(history[1].steps[0].status, "pending");
  assert.equal(history[2].status, "succeeded");
  assert.deepEqual(diagnostics, [{ message: "disk unavailable", id: "wf-fail" }]);
});

test("a failing diagnostic callback cannot prevent later startup recovery", async () => {
  const history = [
    { id: "wf-one", status: "paused", steps: [] },
    { id: "wf-two", status: "cancelling", steps: [] },
  ];
  const saved = [];
  const result = await recoverInterruptedUixtWorkflowHistory(history, {
    save: async workflow => {
      if (workflow.id === "wf-one") throw new Error("disk unavailable");
      saved.push(workflow.id);
    },
    onError: () => { throw new Error("logger failure"); },
  });
  assert.deepEqual(result, { recovered: 1, failed: 1 });
  assert.equal(history[0].status, "paused");
  assert.equal(history[1].status, "interrupted");
  assert.deepEqual(saved, ["wf-two"]);
});
