import test from "node:test";
import assert from "node:assert/strict";
import { cancelUixtWorkflowsForShutdown, waitForUixtWorkflowsAfterShutdown } from "../src/uixt-shutdown.mjs";

test("shutdown cancels queued and active workflows before waiting for their in-flight steps", async () => {
  const events = [];
  const manager = {
    list: () => [
      { id: "queued", status: "queued" },
      { id: "running", status: "running" },
      { id: "paused", status: "paused" },
      { id: "uncertain", status: "verification_required" },
      { id: "done", status: "succeeded" },
    ],
    cancel: async id => { events.push("cancel:" + id); },
    wait: async id => { events.push("wait:" + id); },
  };
  const ids = await cancelUixtWorkflowsForShutdown(manager);
  assert.deepEqual(ids, ["queued", "running", "paused"]);
  assert.deepEqual(events, ["cancel:queued", "cancel:running", "cancel:paused"]);
  await waitForUixtWorkflowsAfterShutdown(manager, ids);
  assert.deepEqual(events.slice(3), ["wait:queued", "wait:running", "wait:paused"]);
});

test("shutdown waits for an in-flight workflow to settle without replaying its uncertain step", async () => {
  let rejectStep;
  let executions = 0;
  const { createUixtWorkflowManager } = await import("../src/uixt-workflow.mjs");
  const manager = createUixtWorkflowManager({ executeStep: async () => {
    executions += 1;
    await new Promise((resolve, reject) => { rejectStep = reject; });
  } });
  const workflow = await manager.start({ steps: [{ id: "tap", toolName: "tap", arguments: {}, device: { platform: "android", serial: "device-1" } }] });
  for (let attempt = 0; attempt < 50 && !rejectStep; attempt += 1) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(typeof rejectStep, "function", "the workflow must enter its in-flight step before shutdown");
  const ids = await cancelUixtWorkflowsForShutdown(manager);
  assert.deepEqual(ids, [workflow.id]);
  const waiting = waitForUixtWorkflowsAfterShutdown(manager, ids);
  const error = new Error("MCP stopped during in-flight device operation");
  error.uixtOutcomeAssessment = { requiresVerification: true };
  rejectStep(error);
  await waiting;
  const result = manager.get(workflow.id);
  assert.equal(result.status, "verification_required");
  assert.equal(result.steps[0].status, "verification_required");
  assert.equal(executions, 1);
});
