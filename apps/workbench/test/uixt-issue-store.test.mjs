import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createUixtIssueStore } from "../src/uixt-issue-store.mjs";

test("persists issue lifecycle and audit history across store instances", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-issues-"));
  const filePath = path.join(root, "issues.json");
  let clock = 0;
  const create = () => createUixtIssueStore({ filePath, now: () => new Date(1_800_000_000_000 + clock++).toISOString() });
  try {
    const first = create();
    const opened = await first.update({ id: "workflow-1:step-a", status: "open", note: "Device disconnected" });
    const active = await first.update({ id: opened.id, status: "in_progress", note: "Reconnected and checking", expectedUpdatedAt: opened.updatedAt });
    const closed = await first.update({ id: opened.id, status: "resolved", note: "Verified recovered", expectedUpdatedAt: active.updatedAt });
    assert.equal(closed.resolvedAt, closed.updatedAt);
    assert.deepEqual(closed.audit.map(event => event.status), ["open", "in_progress", "resolved"]);
    const reloaded = await create().get(opened.id);
    assert.deepEqual(reloaded, closed);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects stale concurrent updates and invalid lifecycle transitions", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-issues-"));
  let clock = 0;
  const store = createUixtIssueStore({ filePath: path.join(root, "issues.json"), now: () => new Date(1_800_000_000_000 + clock++).toISOString() });
  try {
    const opened = await store.update({ id: "wf:step", status: "open" });
    await store.update({ id: "wf:step", status: "in_progress", expectedUpdatedAt: opened.updatedAt });
    await assert.rejects(
      store.update({ id: "wf:step", status: "resolved", expectedUpdatedAt: opened.updatedAt }),
      error => error.statusCode === 409,
    );
    await assert.rejects(store.update({ id: "wf:step", status: "deleted" }), error => error.statusCode === 400);
    await assert.rejects(store.update({ id: "bad/id", status: "open" }), error => error.statusCode === 400);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("redacts credential-like values and bounds notes in issue audit records", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-issues-"));
  const filePath = path.join(root, "issues.json");
  const store = createUixtIssueStore({ filePath });
  try {
    const issue = await store.update({ id: "wf:step", status: "open", note: "token=super-secret" });
    assert.equal(issue.note, "token=[REDACTED]");
    const persisted = await readFile(filePath, "utf8");
    assert.equal(persisted.includes("super-secret"), false);
    await assert.rejects(store.update({ id: "wf:step", status: "resolved", note: "x".repeat(501), expectedUpdatedAt: issue.updatedAt }), error => error.statusCode === 400);
  } finally { await rm(root, { recursive: true, force: true }); }
});
