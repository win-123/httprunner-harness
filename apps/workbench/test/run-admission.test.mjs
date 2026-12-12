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

test("ordinary test runs enter the scheduler while workflow and command retain admission guards", async () => {
  const { readFile } = await import("node:fs/promises");
  const { fileURLToPath } = await import("node:url");
  const serverPath = fileURLToPath(new URL("../src/server.mjs", import.meta.url));
  const server = await readFile(serverPath, "utf8");
  const ordinaryStart = server.slice(server.indexOf("function startRun("), server.indexOf("\nfunction startWorkflowRun("));
  assert.ok(ordinaryStart.includes("runScheduler.enqueue(run, async () =>"));
  assert.ok(ordinaryStart.includes('status: "queued"'));
  assert.equal(ordinaryStart.includes("assertRunAdmission(activeRunId)"), false);

  for (const entryPoint of ["function startWorkflowRun(", "function startCommand("]) {
    const start = server.indexOf(entryPoint);
    assert.notEqual(start, -1, entryPoint + " exists");
    const end = server.indexOf("\nfunction ", start + 1);
    assert.notEqual(end, -1, entryPoint + " has a following function");
    assert.ok(server.slice(start, end).includes("assertRunAdmission(activeRunId);"), entryPoint + " keeps admission guard");
  }
});
