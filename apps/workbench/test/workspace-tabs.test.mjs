import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../../../", import.meta.url);
const [html, workbench] = await Promise.all([
  readFile(new URL("apps/workbench/web/index.html", root), "utf8"),
  readFile(new URL("apps/workbench/web/workbench.mjs", root), "utf8"),
]);

const primaryNavIds = ["execute", "api", "convert", "workspace"];
const moreToolIds = ["browser", "workflow", "services", "uixt", "python", "project", "plugins"];
const tabIds = ["project", "execute", "browser", "convert", "api", "workflow", "services", "uixt", "python", "workspace"];

test("left sidebar is the primary navigation and groups common tasks first", () => {
  assert.match(html, /\.workspace-tabs\{display:none!important\}/);
  const start = html.indexOf('<nav class="rail-nav"');
  const nav = html.slice(start, html.indexOf("</nav>", start));
  assert.ok(nav.indexOf('data-workbench-target="execute"') < nav.indexOf('data-workbench-target="browser"'));
  assert.ok(nav.indexOf('data-workbench-target="workspace"') < nav.indexOf('data-workbench-target="plugins"'));
  const moreStart = nav.indexOf('<details class="rail-more">');
  assert.ok(moreStart > -1, "secondary tools should be inside a collapsed disclosure");
  assert.match(nav, /<summary aria-label="展开更多工具" title="更多工具">/);
  const primary = nav.slice(0, moreStart);
  const more = nav.slice(moreStart);
  for (const id of primaryNavIds) {
    assert.match(primary, new RegExp('data-workbench-target="' + id + '" aria-label="[^"]+" title="[^"]+"'));
  }
  for (const id of moreToolIds) {
    assert.match(more, new RegExp('data-workbench-target="' + id + '"'));
    if (id !== "project") assert.match(more, new RegExp('data-workbench-target="' + id + '" aria-label="[^"]+" title="[^"]+"'));
  }
  assert.match(more, /data-workbench-focus="agentWorkbench" aria-label="AI Test Agent" title="AI Test Agent"/);
  assert.match(html, /\.rail-more-items\{display:grid/);
  assert.match(html, /\.rail-collapsed \.rail-more-items button/);
  assert.match(html, /rail-toggle/);
  assert.match(workbench, /httprunner-workbench-rail-collapsed/);
});

test("workspace panel definitions remain available behind simplified navigation", () => {
  for (const id of tabIds) assert.match(workbench, new RegExp('id:"' + id + '",label:'));
  assert.match(workbench, /workspace-panel-description/);
  assert.match(workbench, /panels\.get\(item\.id\)\.hidden=!selected/);
});

test("project overview is the default landing page while preserving saved selection", () => {
  assert.match(workbench, /let initial="project"/);
  assert.match(workbench, /httprunner-workbench-tab/);
});

test("first-run guide and project tutorial are collapsed by default", () => {
  assert.ok(html.includes(".workflow-guide-details[open] .workflow-guide-step .guide-detail{display:block}"));
  assert.doesNotMatch(html, /padding-top:12px" open>/);
  assert.ok(html.includes(".workflow-guide-details:not([open]) .workflow-guide-step .guide-detail{display:none}"));
  assert.ok(html.includes(".workflow-guide-details[open] .workflow-guide-step .guide-detail{display:block}"));
});

test("collapsed navigation remains keyboard and screen-reader discoverable", () => {
  assert.match(workbench, /setAttribute\("aria-expanded",String\(!collapsed\)\)/);
  assert.match(workbench, /setAttribute\("aria-label",collapsed\?"展开左侧导航栏":"收起左侧导航栏"\)/);
  assert.match(html, /aria-label="工作台快捷导航"/);
});

test("sidebar activation preserves tab and panel accessibility semantics", () => {
  assert.match(workbench, /setAttribute\("role","tablist"\)/);
  assert.match(workbench, /setAttribute\("role","tabpanel"\)/);
  assert.match(workbench, /setAttribute\("aria-selected",String\(selected\)\)/);
  assert.match(workbench, /setAttribute\("aria-current",selected\?"page":"false"\)/);
  assert.match(workbench, /\["ArrowLeft","ArrowRight","Home","End"\]/);
  assert.match(workbench, /navigable\.length-1/);
});

test("project overview exposes live project, testcase and recent-run summaries with clear next actions", () => {
  assert.match(html, /class="project-overview" aria-label="项目概览"/);
  for (const id of ["overviewProjectState", "overviewProjectPath", "overviewCaseCount", "overviewLastRun", "overviewRun", "overviewCases", "overviewReports"]) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.match(workbench, /overviewCaseCount/);
  assert.match(workbench, /overviewLastRunDetail/);
  assert.match(workbench, /latestStatusLabels/);
  assert.match(workbench, /activate\("execute"\);\$\("case"\)\.focus\(\)/);
  assert.match(workbench, /activate\("workspace"\);\$\("workspaceFilePath"\)\.value="reports"/);
});

test("project overview shows explicit empty and error states without inventing metrics", () => {
  assert.match(workbench, /尚未发现用例，可导入或新建/);
  assert.match(workbench, /扫描失败，请刷新项目/);
  assert.match(workbench, /当前项目还没有执行历史/);
  assert.match(workbench, /overviewRun"\)\.disabled=!guideWorkspacePath\|\|scan\.files\.length===0/);
});

test("project setup area avoids duplicating the five-step guide and keeps a compact YAML example", () => {
  assert.match(html, /id="guideFocusNext">前往下一步/);
  assert.match(html, /查看最小 YAML 用例示例/);
  assert.match(html, /testcases\/example\.yaml/);
  assert.doesNotMatch(html, /第一次使用：从项目到执行结果/);
  assert.doesNotMatch(html, /点击“打开项目目录”选择已有 HttpRunner 项目/);
  assert.match(html, /id="workflowGuide"/);
  assert.match(html, /查看完整五步上手说明/);
});
