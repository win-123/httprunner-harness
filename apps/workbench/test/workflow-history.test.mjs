import test from "node:test";
import assert from "node:assert/strict";
import { serializeRunHistory } from "../src/run-store.mjs";

test("serializes workflow identity and per-node execution diagnostics", () => {
  const [run] = serializeRunHistory([{
    id: "run-1",
    command: "workflow",
    status: "failed",
    args: ["run", "tests/a.yaml"],
    startedAt: "2026-12-08T00:00:00.000Z",
    finishedAt: "2026-12-08T00:00:01.000Z",
    workflow: { id: "flow-a", name: "API smoke" },
    parentRunId: "parent-run", rerunMode: "from-node", startNodeId: "request-b",
    workflowResults: [
      { nodeId: "request-a", title: "Create item", testcase: "tests/a.yaml", status: "succeeded", exitCode: 0, startedAt: "2026-12-08T00:00:00.000Z", finishedAt: "2026-12-08T00:00:00.500Z", durationMs: 500 },
      { nodeId: "request-b", title: "Read item", testcase: "tests/b.yaml", status: "failed", exitCode: 1, durationMs: 500, error: "token: super-secret" },
      { nodeId: "request-c", title: "Cleanup", status: "skipped" },
    ],
  }]);
  assert.equal(run.workflow.id, "flow-a");
  assert.equal(run.workflow.name, "API smoke");
  assert.equal(run.parentRunId, "parent-run");
  assert.equal(run.rerunMode, "from-node");
  assert.equal(run.startNodeId, "request-b");
  assert.deepEqual(run.workflowResults.map(step => step.status), ["succeeded", "failed", "skipped"]);
  assert.match(run.workflowResults[1].error, /REDACTED/);
  assert.doesNotMatch(run.workflowResults[1].error, /super-secret/);
});

test("keeps legacy run history free of workflow-only fields", () => {
  const [run] = serializeRunHistory([{
    id: "run-legacy", command: "run", status: "succeeded",
    args: ["run", "tests/legacy.yaml"], startedAt: "2026-12-08T00:00:00.000Z",
    finishedAt: "2026-12-08T00:00:01.000Z",
  }]);
  assert.equal(Object.hasOwn(run, "workflow"), false);
  assert.equal(Object.hasOwn(run, "workflowResults"), false);
});
