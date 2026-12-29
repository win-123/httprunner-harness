import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../../../", import.meta.url);
const [html, workbench] = await Promise.all([
  readFile(new URL("apps/workbench/web/index.html", root), "utf8"),
  readFile(new URL("apps/workbench/web/workbench.mjs", root), "utf8"),
]);

const navIds = ["execute", "api", "convert", "workspace", "browser", "workflow", "services", "uixt", "python", "project", "plugins"];
const tabIds = ["project", "execute", "browser", "convert", "api", "workflow", "services", "uixt", "python", "workspace"];

test("left sidebar is the primary navigation and groups common tasks first", () => {
  assert.match(html, /\.workspace-tabs\{display:none!important\}/);
  const start = html.indexOf('<nav class="rail-nav"');
  const nav = html.slice(start, html.indexOf("</nav>", start));
  assert.ok(nav.indexOf('data-workbench-target="execute"') < nav.indexOf('data-workbench-target="browser"'));
  assert.ok(nav.indexOf('data-workbench-target="workspace"') < nav.indexOf('data-workbench-target="plugins"'));
  for (const id of navIds) {
    assert.match(nav, new RegExp('data-workbench-target="' + id + '"'));
    if (id !== "project") assert.match(nav, new RegExp('data-workbench-target="' + id + '" aria-label="[^"]+" title="[^"]+"'));
  }
  assert.match(nav, /data-workbench-focus="agentWorkbench" aria-label="AI Test Agent" title="AI Test Agent"/);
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
