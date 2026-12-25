import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readWorkbenchAsset } from "../src/web-assets.mjs";

test("serves the browser-side API case builder as a JavaScript module", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-workbench-assets-"));
  try {
    const source = "export const ready = true;";
    await writeFile(path.join(root, "api-case-builder.mjs"), source);
    const asset = await readWorkbenchAsset({ webRoot: root, requestPath: "/api-case-builder.mjs" });
    assert.equal(asset.contentType, "text/javascript; charset=utf-8");
    assert.equal(asset.content.toString("utf8"), source);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("does not expose files outside the workbench web root", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "httprunner-workbench-assets-"));
  const root = path.join(parent, "web");
  try {
    await mkdir(root);
    await writeFile(path.join(parent, "secret.mjs"), "export const secret = true;");
    assert.equal(await readWorkbenchAsset({ webRoot: root, requestPath: "/../secret.mjs" }), null);
    assert.equal(await readWorkbenchAsset({ webRoot: root, requestPath: "/%2e%2e/secret.mjs" }), null);
    if (process.platform !== "win32") {
      await symlink(path.join(parent, "secret.mjs"), path.join(root, "linked.mjs"));
      assert.equal(await readWorkbenchAsset({ webRoot: root, requestPath: "/linked.mjs" }), null);
    }
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("rejects unsupported extensions, malformed paths, and missing assets", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-workbench-assets-"));
  try {
    await writeFile(path.join(root, "notes.txt"), "not executable");
    assert.equal(await readWorkbenchAsset({ webRoot: root, requestPath: "/notes.txt" }), null);
    assert.equal(await readWorkbenchAsset({ webRoot: root, requestPath: "/missing.mjs" }), null);
    assert.equal(await readWorkbenchAsset({ webRoot: root, requestPath: "/%E0%A4%A.mjs" }), null);
    assert.equal(await readWorkbenchAsset({ webRoot: root, requestPath: "api-case-builder.mjs" }), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
