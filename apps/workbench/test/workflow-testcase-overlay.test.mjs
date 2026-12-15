import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parse } from "yaml";
import { createWorkflowTestcaseOverlay, validateWorkflowOverlayOwnerRecord } from "../src/workflow-testcase-overlay.mjs";

async function fixture(extension, source) {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-overlay-test-"));
  const testcase = path.join(root, "case" + extension);
  await (await import("node:fs/promises")).writeFile(testcase, source, "utf8");
  return { root, testcase, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test("injects JSON workflow variables without modifying the source testcase", async () => {
  const f = await fixture(".json", JSON.stringify({ config: { name: "case", variables: { existing: 1, token: "old" } }, teststeps: [] }, null, 2));
  try {
    const original = await readFile(f.testcase, "utf8");
    const overlay = await createWorkflowTestcaseOverlay({ testcasePath: f.testcase, workspaceRoot: f.root, variables: { token: "secret", userId: 42 } });
    assert.ok(overlay);
    assert.match(path.basename(overlay.absolute), /^harness-workflow-/ , "HttpRunner overlays must not use hidden dot-prefixed filenames");
    const data = JSON.parse(await readFile(overlay.absolute, "utf8"));
    assert.deepEqual(data.config.variables, { existing: 1, token: "secret", userId: 42 });
    assert.equal(await readFile(f.testcase, "utf8"), original);
    assert.equal((await stat(overlay.absolute)).mode & 0o777, 0o600);
    await overlay.cleanup();
    await assert.rejects(() => stat(overlay.absolute), { code: "ENOENT" });
  } finally { await f.cleanup(); }
});

test("injects YAML workflow variables and preserves unrelated testcase data", async () => {
  const f = await fixture(".yaml", "config:\n  name: sample\n  variables:\n    region: us\nteststeps:\n  - name: ping\n    request:\n      url: https://example.com\n");
  try {
    const overlay = await createWorkflowTestcaseOverlay({ testcasePath: f.testcase, workspaceRoot: f.root, variables: { accessToken: "secret", count: 2 } });
    assert.match(path.basename(overlay.absolute), /^harness-workflow-/ , "HttpRunner overlays must not use hidden dot-prefixed filenames");
    const data = parse(await readFile(overlay.absolute, "utf8"));
    assert.deepEqual(data.config.variables, { region: "us", accessToken: "secret", count: 2 });
    assert.equal(data.teststeps[0].name, "ping");
    await overlay.cleanup();
  } finally { await f.cleanup(); }
});

test("does not create an overlay when there is no workflow context", async () => {
  const f = await fixture(".json", '{"config":{"variables":{}}}');
  try {
    assert.equal(await createWorkflowTestcaseOverlay({ testcasePath: f.testcase, workspaceRoot: f.root, variables: {} }), null);
  } finally { await f.cleanup(); }
});

test("rejects testcase paths outside the workspace", async () => {
  const f = await fixture(".json", '{"config":{"variables":{}}}');
  const outside = await mkdtemp(path.join(os.tmpdir(), "harness-outside-"));
  try {
    await assert.rejects(() => createWorkflowTestcaseOverlay({ testcasePath: f.testcase, workspaceRoot: outside, variables: { token: "x" } }), /outside the workspace/);
  } finally { await f.cleanup(); await rm(outside, { recursive: true, force: true }); }
});

test("rejects malformed YAML and non-object config variables", async () => {
  const malformed = await fixture(".yaml", "config: [unterminated");
  const invalid = await fixture(".json", '{"config":{"variables":"not-an-object"}}');
  try {
    await assert.rejects(() => createWorkflowTestcaseOverlay({ testcasePath: malformed.testcase, workspaceRoot: malformed.root, variables: { token: "x" } }), /cannot be safely parsed/);
    await assert.rejects(() => createWorkflowTestcaseOverlay({ testcasePath: invalid.testcase, workspaceRoot: invalid.root, variables: { token: "x" } }), /config.variables must be a plain object/);
  } finally { await malformed.cleanup(); await invalid.cleanup(); }
});

test("rejects unsafe variable names and excessive context", async () => {
  const f = await fixture(".json", '{"config":{"variables":{}}}');
  try {
    const unsafe = Object.create(null); unsafe.__proto__ = "x";
    await assert.rejects(() => createWorkflowTestcaseOverlay({ testcasePath: f.testcase, workspaceRoot: f.root, variables: unsafe }), /invalid variable name/);
    const values = Object.fromEntries(Array.from({ length: 101 }, (_, i) => ["v" + i, i]));
    await assert.rejects(() => createWorkflowTestcaseOverlay({ testcasePath: f.testcase, workspaceRoot: f.root, variables: values }), /100-variable limit/);
  } finally { await f.cleanup(); }
});

test("preserves nested objects and arrays during workflow variable injection", async () => {
  const source = JSON.stringify({
    config: { variables: { existing: { nested: [1, { keep: true }] } } },
    teststeps: [{ name: "unchanged", request: { params: { ids: [3, 5, 8] } } }],
  }, null, 2);
  const f = await fixture(".json", source);
  const nested = JSON.parse('{"profile":{"roles":["reader","writer"],"settings":{"enabled":true}},"items":[1,{"key":"value"}],"__proto__":{"polluted":true}}');
  try {
    const overlay = await createWorkflowTestcaseOverlay({
      testcasePath: f.testcase, workspaceRoot: f.root,
      variables: { payload: nested, identifiers: [10, 20, { active: false }] },
    });
    try {
      const data = JSON.parse(await readFile(overlay.absolute, "utf8"));
      assert.deepEqual(data.config.variables.payload, nested);
      assert.deepEqual(data.config.variables.identifiers, [10, 20, { active: false }]);
      assert.deepEqual(data.config.variables.existing, { nested: [1, { keep: true }] });
      assert.deepEqual(data.teststeps[0].request.params.ids, [3, 5, 8]);
      assert.equal(({}).polluted, undefined);
      assert.equal(await readFile(f.testcase, "utf8"), source);
    } finally {
      await overlay.cleanup();
    }
  } finally { await f.cleanup(); }
});

test("rejects prototype-sensitive top-level workflow variable names", async () => {
  const f = await fixture(".json", '{"config":{"variables":{}}}');
  try {
    for (const name of ["__proto__", "constructor", "prototype"]) {
      const variables = Object.create(null);
      variables[name] = "blocked";
      await assert.rejects(
        () => createWorkflowTestcaseOverlay({ testcasePath: f.testcase, workspaceRoot: f.root, variables }),
        /invalid variable name/,
      );
    }
  } finally { await f.cleanup(); }
});

test("preserves YAML anchors and aliases when injecting workflow context", async () => {
  const source = [
    "config:",
    "  name: anchored",
    "  variables:",
    "    defaults: &defaults",
    "      retries: 3",
    "      headers:",
    "        accept: application/json",
    "    inherited: *defaults",
    "teststeps:",
    "  - name: anchored-step",
    "    request:",
    "      headers: *defaults",
    "",
  ].join("\n");
  const f = await fixture(".yaml", source);
  try {
    const overlay = await createWorkflowTestcaseOverlay({
      testcasePath: f.testcase, workspaceRoot: f.root, variables: { workflowToken: "injected" },
    });
    try {
      const data = parse(await readFile(overlay.absolute, "utf8"));
      assert.deepEqual(data.config.variables.defaults, {
        retries: 3, headers: { accept: "application/json" },
      });
      assert.deepEqual(data.config.variables.inherited, data.config.variables.defaults);
      assert.deepEqual(data.teststeps[0].request.headers, data.config.variables.defaults);
      assert.equal(data.config.variables.workflowToken, "injected");
    } finally { await overlay.cleanup(); }
  } finally { await f.cleanup(); }
});

test("rejects circular and oversized workflow context before creating an overlay", async () => {
  const f = await fixture(".json", '{"config":{"variables":{}}}');
  try {
    const circular = {};
    circular.self = circular;
    await assert.rejects(
      () => createWorkflowTestcaseOverlay({ testcasePath: f.testcase, workspaceRoot: f.root, variables: { circular } }),
      /circular|cyclic/i,
    );
    await assert.rejects(
      () => createWorkflowTestcaseOverlay({
        testcasePath: f.testcase, workspaceRoot: f.root, variables: { payload: "x".repeat(1024 * 1024) },
      }),
      /1 MB overlay limit/,
    );
    const names = (await import("node:fs/promises")).readdir;
    assert.deepEqual((await names(f.root)).sort(), ["case.json"]);
  } finally { await f.cleanup(); }
});


test("rejects values that JSON serialization would silently change", async () => {
  const f = await fixture(".json", '{"config":{"variables":{}}}');
  try {
    for (const [label, value] of [
      ["undefined", { nested: undefined }],
      ["NaN", { nested: Number.NaN }],
      ["infinity", { nested: Number.POSITIVE_INFINITY }],
      ["date", new Date("2026-01-01T00:00:00.000Z")],
      ["sparse array", [, "value"]],
    ]) {
      await assert.rejects(
        () => createWorkflowTestcaseOverlay({
          testcasePath: f.testcase, workspaceRoot: f.root, variables: { payload: value },
        }),
        /non-JSON|non-finite|non-plain|sparse array/,
        label,
      );
    }
    assert.deepEqual(await (await import("node:fs/promises")).readdir(f.root), ["case.json"]);
  } finally { await f.cleanup(); }
});

test("allows shared references while rejecting actual cycles", async () => {
  const f = await fixture(".json", '{"config":{"variables":{}}}');
  try {
    const shared = { enabled: true };
    const overlay = await createWorkflowTestcaseOverlay({
      testcasePath: f.testcase, workspaceRoot: f.root,
      variables: { first: shared, second: shared },
    });
    try {
      const data = JSON.parse(await readFile(overlay.absolute, "utf8"));
      assert.deepEqual(data.config.variables.first, shared);
      assert.deepEqual(data.config.variables.second, shared);
    } finally { await overlay.cleanup(); }

    const circular = {};
    circular.self = circular;
    await assert.rejects(
      () => createWorkflowTestcaseOverlay({
        testcasePath: f.testcase, workspaceRoot: f.root, variables: { circular },
      }),
      /circular value/,
    );
  } finally { await f.cleanup(); }
});


test("refuses to remove a replacement file at the temporary overlay path", async () => {
  const { unlink, writeFile: replaceFile } = await import("node:fs/promises");
  const f = await fixture(".json", '{"config":{"variables":{}}}');
  try {
    const overlay = await createWorkflowTestcaseOverlay({
      testcasePath: f.testcase, workspaceRoot: f.root, variables: { token: "temporary" },
    });
    await unlink(overlay.absolute);
    const replacement = "user-owned replacement";
    await replaceFile(overlay.absolute, replacement, { encoding: "utf8", flag: "wx" });
    await assert.rejects(() => overlay.cleanup(), /was replaced/);
    assert.equal(await readFile(overlay.absolute, "utf8"), replacement);
  } finally { await f.cleanup(); }
});

test("refuses to remove an overlay whose contents changed after creation", async () => {
  const f = await fixture(".json", '{"config":{"variables":{}}}');
  try {
    const overlay = await createWorkflowTestcaseOverlay({
      testcasePath: f.testcase, workspaceRoot: f.root, variables: { token: "temporary" },
    });
    const changed = '{"config":{"variables":{"user":"data"}}}';
    await (await import("node:fs/promises")).writeFile(overlay.absolute, changed, "utf8");
    await assert.rejects(() => overlay.cleanup(), /was modified/);
    assert.equal(await readFile(overlay.absolute, "utf8"), changed);
  } finally { await f.cleanup(); }
});


test("persists a per-run ownership record and removes it after verified cleanup", async () => {
  const f = await fixture(".json", '{"config":{"variables":{}}}');
  try {
    const overlay = await createWorkflowTestcaseOverlay({
      testcasePath: f.testcase, workspaceRoot: f.root, variables: { token: "temporary" },
    });
    const owner = JSON.parse(await readFile(overlay.ownerPath, "utf8"));
    assert.equal(owner.schemaVersion, 1);
    assert.equal(owner.runId, overlay.runId);
    assert.equal(owner.pid, process.pid);
    assert.equal(owner.overlay, overlay.absolute);
    assert.match(owner.file.sha256, /^[a-f0-9]{64}$/);
    await overlay.cleanup();
    await assert.rejects(() => readFile(overlay.ownerPath), { code: "ENOENT" });
  } finally { await f.cleanup(); }
});

test("refuses to remove a modified ownership record", async () => {
  const f = await fixture(".json", '{"config":{"variables":{}}}');
  try {
    const overlay = await createWorkflowTestcaseOverlay({
      testcasePath: f.testcase, workspaceRoot: f.root, variables: { token: "temporary" },
    });
    await (await import("node:fs/promises")).writeFile(overlay.ownerPath, '{"owner":"changed"}', "utf8");
    await assert.rejects(() => overlay.cleanup(), /ownership record was replaced or modified/);
    assert.equal(await readFile(overlay.absolute, "utf8").then(() => true), true);
    assert.equal(await readFile(overlay.ownerPath, "utf8"), '{"owner":"changed"}');
  } finally { await f.cleanup(); }
});


test("validates ownership record schema and workspace containment", () => {
  const record = {
    schemaVersion: 1,
    runId: "123e4567-e89b-12d3-a456-426614174000",
    pid: 123,
    createdAt: "2026-12-15T00:00:00.000Z",
    workspace: path.resolve("/tmp/workspace"),
    overlay: path.resolve("/tmp/workspace/case/harness-workflow-test.json"),
    file: { device: "1", inode: "2", birthtimeNs: "3", sha256: "a".repeat(64) },
  };
  assert.equal(validateWorkflowOverlayOwnerRecord(record), record);
  assert.throws(() => validateWorkflowOverlayOwnerRecord({ ...record, schemaVersion: 2 }), /invalid schema/);
  assert.throws(() => validateWorkflowOverlayOwnerRecord({ ...record, pid: 0 }), /invalid schema/);
  assert.throws(() => validateWorkflowOverlayOwnerRecord({
    ...record, overlay: path.resolve("/tmp/outside/test.json"),
  }), /outside its workspace/);
  assert.throws(() => validateWorkflowOverlayOwnerRecord(record, {
    workspaceRoot: path.resolve("/tmp/other"),
  }), /different workspace/);
  assert.throws(() => validateWorkflowOverlayOwnerRecord(record, {
    overlayPath: path.resolve("/tmp/workspace/other.json"),
  }), /different overlay/);
});
