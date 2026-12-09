import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createWorkflow, createWorkflowNode } from "../../../packages/workflow-model/src/index.mjs";
import { listStoredWorkflows, readStoredWorkflow, saveStoredWorkflow, deleteStoredWorkflow } from "../src/workflow-store.mjs";

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "hrh-workflows-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
function sample() {
  const workflow = createWorkflow({ id: "login-flow", name: "Login flow", description: "Smoke test" });
  workflow.nodes.push(createWorkflowNode({ id: "request-1", type: "request", config: { method: "GET" } }));
  return workflow;
}

test("saves, lists, loads, and deletes a workflow", async t => {
  const root = await fixture(t);
  const saved = await saveStoredWorkflow(root, sample());
  assert.equal(saved.id, "login-flow");
  assert.ok(saved.updatedAt);
  assert.equal((await listStoredWorkflows(root))[0].nodeCount, 1);
  assert.equal((await readStoredWorkflow(root, "login-flow")).name, "Login flow");
  assert.deepEqual(await deleteStoredWorkflow(root, "login-flow"), { deleted: "login-flow" });
  assert.deepEqual(await listStoredWorkflows(root), []);
});

test("rejects unsafe identifiers and invalid workflow schemas", async t => {
  const root = await fixture(t);
  await assert.rejects(() => readStoredWorkflow(root, "../outside"), /safe characters/);
  await assert.rejects(() => saveStoredWorkflow(root, { ...sample(), id: "../outside" }), /Invalid workflow/);
});

test("does not follow symlink workflow entries", async t => {
  const root = await fixture(t);
  const target = path.join(root, "target.json");
  await writeFile(target, JSON.stringify(sample()));
  await symlink(target, path.join(root, "login-flow.json"));
  await assert.rejects(() => readStoredWorkflow(root, "login-flow"), /regular file/);
  await assert.rejects(() => deleteStoredWorkflow(root, "login-flow"), /regular file/);
});
