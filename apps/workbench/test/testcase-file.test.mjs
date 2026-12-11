import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readWorkspaceTestcase, validateTestcaseContent, MAX_TESTCASE_BYTES } from "../src/testcase-file.mjs";

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "hrh-testcases-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("reads YAML and JSON testcase source without changing its contents", async t => {
  const root = await fixture(t);
  await mkdir(path.join(root, "cases"));
  const source = "config:\n  name: 中文用例\nteststeps: []\n";
  await writeFile(path.join(root, "cases", "smoke.yaml"), source);
  const result = await readWorkspaceTestcase(root, "cases/smoke.yaml");
  assert.equal(result.path, "cases/smoke.yaml");
  assert.equal(result.content, source);
  assert.equal(result.size, Buffer.byteLength(source));
  assert.ok(result.modifiedAt);
});

test("rejects traversal, absolute paths, and unsupported extensions", async t => {
  const root = await fixture(t);
  await assert.rejects(() => readWorkspaceTestcase(root, "../outside.yaml"), /escapes the workspace/);
  await assert.rejects(() => readWorkspaceTestcase(root, path.join(root, "outside.yaml")), /relative testcase path/);
  await assert.rejects(() => readWorkspaceTestcase(root, "notes.txt"), /Only YAML and JSON/);
});

test("rejects symlinks resolving outside the workspace", async t => {
  const root = await fixture(t);
  const outside = path.join(os.tmpdir(), `hrh-outside-${process.pid}.yaml`);
  await writeFile(outside, "teststeps: []\n");
  t.after(() => rm(outside, { force: true }));
  await symlink(outside, path.join(root, "escape.yaml"));
  await assert.rejects(() => readWorkspaceTestcase(root, "escape.yaml"), /outside the workspace/);
});

test("enforces the one megabyte source limit and rejects NUL bytes", async t => {
  await assert.rejects(() => validateTestcaseContent("x".repeat(MAX_TESTCASE_BYTES + 1)), /1 MB limit/);
  assert.throws(() => validateTestcaseContent("bad\0source"), /NUL/);
});
