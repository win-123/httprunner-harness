import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../../../", import.meta.url);
const [html, workbench] = await Promise.all([
  readFile(new URL("apps/workbench/web/index.html", root), "utf8"),
  readFile(new URL("apps/workbench/web/workbench.mjs", root), "utf8"),
]);

const tabIds = ["project", "execute", "browser", "convert", "api", "workflow", "services", "uixt", "python", "workspace"];

test("workbench exposes all ten functional areas as horizontal tabs", () => {
  assert.match(html, /\.workspace-tabs\{display:flex;gap:8px;overflow-x:auto/);
  for (const id of tabIds) {
    assert.match(workbench, new RegExp('id:"' + id + '",label:'));
    assert.match(html, new RegExp('data-workbench-target="' + id + '"'));
  }
});

test("every workspace tab has a concise functional description", () => {
  for (const id of tabIds) {
    const definition = workbench.match(new RegExp('\{id:"' + id + '",label:"[^"]+",description:"([^"]+)"\}'));
    assert.ok(definition, "missing tab description for " + id);
    assert.ok(definition[1].length >= 12, "tab description too short for " + id);
  }
  assert.match(workbench, /workspace-panel-description/);
});

test("browser and converter descriptions survive their panel templates", () => {
  assert.match(workbench, /for\\(const id of \\[\"browser\",\"convert\"\\]\\)/);
  assert.match(workbench, /panel\\.insertBefore\\(description,panel\\.firstChild\\)/);
});

test("tabs and panels expose linked accessible semantics", () => {
  assert.match(workbench, /setAttribute\("role","tablist"\)/);
  assert.match(workbench, /setAttribute\("role","tab"\)/);
  assert.match(workbench, /setAttribute\("role","tabpanel"\)/);
  assert.match(workbench, /panel\.setAttribute\("aria-labelledby",button\.id\)/);
  assert.match(workbench, /button\.setAttribute\("aria-controls",panel\.id\)/);
});

test("tab activation hides inactive panels and keeps the active tab in view", () => {
  assert.match(workbench, /panels\.get\(item\.id\)\.hidden=!selected/);
  assert.match(workbench, /if\(selected\)item\.button\.scrollIntoView\?\.\(\{block:"nearest",inline:"nearest"\}\)/);
  assert.match(workbench, /item\.button\.setAttribute\("aria-selected",String\(selected\)\)/);
});

test("tab navigation supports arrow keys and Home/End", () => {
  assert.match(workbench, /\["ArrowLeft","ArrowRight","Home","End"\]/);
  assert.match(workbench, /event\.key==="Home"\?0:event\.key==="End"\?definitions\.length-1/);
});
