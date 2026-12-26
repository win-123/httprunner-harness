import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
const modulePath = new URL("../web/workbench.mjs", import.meta.url);
const workbenchModule = await readFile(modulePath, "utf8");
const workbench = html + "\n" + workbenchModule;

test("workflow editor exposes a selectable download node and dedicated configuration fields", () => {
  for (const item of ['<option value="download">下载文件</option>','id="workflowDownloadEditor"','id="workflowDownloadUrl"','id="workflowDownloadPath"','id="workflowDownloadHeaders"','id="workflowDownloadSha256"','id="workflowDownloadMaxBytes"','id="workflowDownloadTimeout"','workflowDownloadEditor" hidden']) assert.ok(workbench.includes(item));
});

test("download node editor loads persisted values and applies validated form values to config", () => {
  for (const item of ['downloadConfig=node?.type==="download"','workflowDownloadEditor").hidden=node?.type!=="download"','config.url=url;config.outputPath=outputPath;config.headers=headers','config[field]=number','下载节点必须填写 URL 和工作区保存路径','Headers 必须是 JSON 对象']) assert.ok(workbench.includes(item));
});

test("workflow run history renders download artifact path, size, digest, and content type", () => {
  for (const item of ['step.nodeType==="download"&&step.artifact','step.artifact.path','step.artifact.bytes','step.artifact.sha256','step.artifact.contentType']) assert.ok(workbench.includes(item));
});

test("embedded workbench browser module remains syntactically valid", () => {
  assert.ok(html.includes('<script type="module" src="/workbench.mjs"></script>'));
  const result = spawnSync(process.execPath, ["--check", fileURLToPath(modulePath)], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout || "Node rejected the external workbench module.");
});

test("workspace file browser safely lists files, previews text, and locates download artifacts", () => {
  for (const item of ['id="workspaceFilePath"','id="workspaceBrowse"','id="workspaceUp"','id="workspaceRefresh"','id="workspaceFileList"','id="workspacePreviewMeta"','id="workspacePreview"','/api/workspace/files','/api/workspace/file','此文件不属于安全文本预览类型','在工作区中定位','showWorkspaceFile(step.artifact.path)']) assert.ok(workbench.includes(item));
});
