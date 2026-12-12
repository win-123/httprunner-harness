import test from "node:test";
import assert from "node:assert/strict";
import { assertRunAdmission } from "../src/run-admission.mjs";

test("run admission allows a new run when no run is active", () => {
  assert.equal(assertRunAdmission(null), undefined);
});

test("run admission returns a conflict for an active run without mutating it", () => {
  assert.throws(
    () => assertRunAdmission("active-run-id"),
    error => error.code === "RUN_ALREADY_ACTIVE"
      && error.statusCode === 409
      && /already active/.test(error.message),
  );
});

test("all execution entry points submit work to the shared serial scheduler", async () => {
  const { readFile } = await import("node:fs/promises");
  const { fileURLToPath } = await import("node:url");
  const serverPath = fileURLToPath(new URL("../src/server.mjs", import.meta.url));
  const server = await readFile(serverPath, "utf8");
  for (const entryPoint of ["function startRun(", "function startWorkflowRun(", "function startCommand("]) {
    const start = server.indexOf(entryPoint);
    assert.notEqual(start, -1, entryPoint + " exists");
    const nextStarts = ["function startRun(", "function startWorkflowRun(", "function startCommand(", "async function finishRun("]
      .map(name => server.indexOf(name, start + entryPoint.length))
      .filter(index => index > start);
    const end = Math.min(...nextStarts);
    assert.notEqual(end, -1, entryPoint + " has a following function");
    const body = server.slice(start, end);
    assert.ok(body.includes("runScheduler.enqueue(run, async () =>"), entryPoint + " queues execution");
    assert.ok(body.includes('status: "queued"'), entryPoint + " creates a queued run");
    assert.equal(body.includes("assertRunAdmission(activeRunId)"), false);
  }
  assert.ok(server.includes('url.pathname === "/api/runs/queue"'));
  assert.ok(server.includes("queuePosition: run.finishedAt ? null : runScheduler.getQueuePosition(run.id)"));
});
