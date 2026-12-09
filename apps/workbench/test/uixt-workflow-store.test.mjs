import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createUixtWorkflowStore } from "../src/uixt-workflow-store.mjs";

test("persists workflow snapshots atomically and reloads them", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    await store.save({ id: "wf-1", status: "running", steps: [{ id: "a" }] });
    const loaded = await store.load();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].steps[0].id, "a");
    assert.equal((await stat(filePath)).mode & 0o777, 0o600);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("serializes concurrent workflow history updates without losing records", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  try {
    const store = createUixtWorkflowStore({ filePath: path.join(root, "history.json") });
    await Promise.all(Array.from({ length: 12 }, (_, i) => store.save({ id: "wf-" + i, status: "succeeded", steps: [] })));
    assert.equal((await store.load()).length, 12);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects corrupt and unsupported workflow history", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-workflows-"));
  const filePath = path.join(root, "history.json");
  try {
    const store = createUixtWorkflowStore({ filePath });
    await writeFile(filePath, "{broken", "utf8");
    await assert.rejects(store.load(), SyntaxError);
    await writeFile(filePath, JSON.stringify({ version: 99, workflows: [] }), "utf8");
    await assert.rejects(store.load(), /Unsupported UIXT workflow history format/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
