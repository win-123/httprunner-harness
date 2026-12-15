import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readWorkspaceTestcase, saveWorkspaceTestcase, inspectTestcaseContent, validateTestcaseContent, MAX_TESTCASE_BYTES } from "../src/testcase-file.mjs";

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
  assert.throws(() => validateTestcaseContent("x".repeat(MAX_TESTCASE_BYTES + 1)), /1 MB limit/);
  assert.throws(() => validateTestcaseContent("bad\0source"), /NUL/);
});

test("saves valid YAML and returns the new revision", async t => {
  const root = await fixture(t);
  const original = "config:\n  name: before\nteststeps: []\n";
  await writeFile(path.join(root, "smoke.yaml"), original);
  const opened = await readWorkspaceTestcase(root, "smoke.yaml");
  const updated = "config:\n  name: after\nteststeps: []\n";
  const saved = await saveWorkspaceTestcase(root, "smoke.yaml", updated, opened.sha256);
  assert.equal(saved.content, updated);
  assert.notEqual(saved.sha256, opened.sha256);
});

test("rejects stale revisions instead of overwriting external changes", async t => {
  const root = await fixture(t);
  await writeFile(path.join(root, "smoke.yaml"), "config: {}\nteststeps: []\n");
  const opened = await readWorkspaceTestcase(root, "smoke.yaml");
  await writeFile(path.join(root, "smoke.yaml"), "config:\n  name: external\nteststeps: []\n");
  await assert.rejects(
    () => saveWorkspaceTestcase(root, "smoke.yaml", "config: {}\nteststeps: []\n", opened.sha256),
    error => error.code === "TESTCASE_CONFLICT"
  );
  assert.match(await (await import("node:fs/promises")).readFile(path.join(root, "smoke.yaml"), "utf8"), /external/);
});

test("rejects malformed YAML and JSON before writing", async t => {
  const root = await fixture(t);
  await writeFile(path.join(root, "smoke.yaml"), "config: {}\nteststeps: []\n");
  const yaml = await readWorkspaceTestcase(root, "smoke.yaml");
  await assert.rejects(() => saveWorkspaceTestcase(root, "smoke.yaml", "config: [\n", yaml.sha256), /Invalid YAML/);
  await writeFile(path.join(root, "smoke.json"), '{"config":{},"teststeps":[]}');
  const json = await readWorkspaceTestcase(root, "smoke.json");
  await assert.rejects(() => saveWorkspaceTestcase(root, "smoke.json", '{"config":', json.sha256), /JSON|Unexpected/);
});

test("preserves YAML comments, anchors, aliases, and unknown upstream fields when saving", async t => {
  const root = await fixture(t);
  const original = [
    "# project-specific metadata must survive visual edits",
    "config: &shared_config",
    "  name: before",
    "  vendor_extension:",
    "    enabled: true",
    "    options: [alpha, beta]",
    "teststeps: []",
    "custom_root_field:",
    "  source: upstream-plugin",
    "  defaults: *shared_config",
    ""
  ].join("\n");
  await writeFile(path.join(root, "extended.yaml"), original);
  const opened = await readWorkspaceTestcase(root, "extended.yaml");
  const edited = original.replace("name: before", "name: after");
  const saved = await saveWorkspaceTestcase(root, "extended.yaml", edited, opened.sha256);
  assert.equal(saved.content, edited);
  assert.match(saved.content, /^# project-specific metadata must survive visual edits/m);
  assert.match(saved.content, /config: &shared_config/);
  assert.match(saved.content, /defaults: \*shared_config/);
  assert.match(saved.content, /vendor_extension:/);
  assert.match(saved.content, /custom_root_field:/);
});

test("preserves unknown JSON fields and nested extension payloads when saving", async t => {
  const root = await fixture(t);
  const original = JSON.stringify({
    config: { name: "before", vendor_extension: { enabled: true, options: ["alpha", "beta"] } },
    teststeps: [],
    custom_root_field: { source: "upstream-plugin", revision: 7 }
  }, null, 2) + "\n";
  await writeFile(path.join(root, "extended.json"), original);
  const opened = await readWorkspaceTestcase(root, "extended.json");
  const edited = original.replace('"name": "before"', '"name": "after"');
  const saved = await saveWorkspaceTestcase(root, "extended.json", edited, opened.sha256);
  assert.equal(saved.content, edited);
  assert.match(saved.content, /"vendor_extension"/);
  assert.match(saved.content, /"custom_root_field"/);
  assert.match(saved.content, /"revision": 7/);
});

test("reports YAML syntax errors with source coordinates", () => {
  const result = inspectTestcaseContent("config: [\nteststeps: []\n", ".yaml");
  assert.equal(result.valid, false);
  assert.equal(typeof result.errors[0].message, "string");
  assert.ok(result.errors[0].line >= 1);
  assert.ok(result.errors[0].column >= 1);
});

test("validates JSON syntax and rejects non-object roots", () => {
  assert.equal(inspectTestcaseContent('{"config":{},"teststeps":[]}', ".json").valid, true);
  const invalid = inspectTestcaseContent('{"value": nope}', ".json");
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors[0].line >= 1);
  assert.ok(invalid.errors[0].column >= 1);
  assert.match(inspectTestcaseContent("[]", ".json").errors[0].message, /root must be an object/);
});

test("rejects unsupported testcase extensions during validation", () => {
  const result = inspectTestcaseContent("anything", ".txt");
  assert.equal(result.valid, false);
  assert.match(result.errors[0].message, /Only YAML and JSON/);
});
