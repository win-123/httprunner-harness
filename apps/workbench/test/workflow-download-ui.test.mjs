import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
const modulePath = new URL("../web/workbench.mjs", import.meta.url);
const workbenchModule = await readFile(modulePath, "utf8");
const workbench = html + "\\n" + workbenchModule;

test("workflow editor exposes a selectable download node and dedicated configuration fields", () => {
  assert.match(workbench, /<option value="download">下载文件<\/option>/);
  for (const id of [
    "workflowDownloadEditor", "workflowDownloadUrl", "workflowDownloadPath",
    "workflowDownloadHeaders", "workflowDownloadSha256",
    "workflowDownloadMaxBytes", "workflowDownloadTimeout",
  ]) assert.match(workbench, new RegExp('id="' + id + '"'));
  assert.match(workbench, /workflowDownloadEditor" hidden/);
});

test("download node editor loads persisted values and applies validated form values to config", () => {
  assert.match(workbench, /downloadConfig=node\?\.type==="download"/);
  assert.match(workbench, /workflowDownloadEditor"\)\.hidden=node\?\.type!=="download"/);
  assert.match(workbench, /config\.url=url;config\.outputPath=outputPath;config\.headers=headers/);
  assert.match(workbench, /config\[field\]=number/);
  assert.match(workbench, /下载节点必须填写 URL 和工作区保存路径/);
  assert.match(workbench, /Headers 必须是 JSON 对象/);
});

test("workflow run history renders download artifact path, size, digest, and content type", () => {
  assert.match(workbench, /step\.nodeType==="download"&&step\.artifact/);
  assert.match(workbench, /step\.artifact\.path/);
  assert.match(workbench, /step\.artifact\.bytes/);
  assert.match(workbench, /step\.artifact\.sha256/);
  assert.match(workbench, /step\.artifact\.contentType/);
});

test("embedded workbench browser module remains syntactically valid", async () => {
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  const directory = await mkdtemp(path.join(os.tmpdir(), "httprunner-workbench-script-"));
  const source = path.join(directory, "workbench-inline.mjs");
  try {
    await writeFile(source, scripts[0][1], "utf8");
    const result = spawnSync(process.execPath, ["--check", source], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr || result.stdout || "Node rejected the embedded browser module.");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("workspace file browser safely lists files, previews text, and locates download artifacts", () => {
  for (const id of ["workspaceFilePath", "workspaceBrowse", "workspaceUp", "workspaceRefresh", "workspaceFileList", "workspacePreviewMeta", "workspacePreview"]) {
    assert.match(workbench, new RegExp('id="' + id + '"'));
  }
  assert.match(workbench, /\/api\/workspace\/files/);
  assert.match(workbench, /\/api\/workspace\/file/);
  assert.match(workbench, /此文件不属于安全文本预览类型/);
  assert.match(workbench, /在工作区中定位/);
  assert.match(workbench, /showWorkspaceFile\(step\.artifact\.path\)/);
});
