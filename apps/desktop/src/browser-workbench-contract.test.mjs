import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../");
const read = relative => readFile(path.join(root, relative), "utf8");

test("workbench exposes a first-class embedded browser tab", async () => {
  const html = await read("apps/workbench/web/index.html");
  const module = await read("apps/workbench/web/workbench.mjs");
  assert.ok(html.includes('<script type="module" src="/workbench.mjs"></script>'));
  assert.ok(module.includes('{id:"browser",label:"内置浏览器",description:'));
  for (const control of ["workbenchBrowserViewport","browserTabStrip","browserNewTab","browserNavigate","browserBack","browserForward","browserReload","browserStop","requestAnimationFrame"]) assert.ok(module.includes(control));
  assert.ok(module.includes("setBounds({"));
  assert.ok(module.includes("if(document.activeElement!==browserAddress)"));
  assert.ok(module.includes("const nextAddress=state.url||"));
  assert.ok(module.includes("browserAddress.value=nextAddress;"));
  assert.ok(module.includes("browserAvailable=Boolean(window.httprunnerBrowser"));
  const main = await read("apps/desktop/src/main.mjs");
  for (const item of ["Embedded browser local navigation failed", "Embedded browser new-tab lifecycle failed", "Embedded browser tab restoration failed", "Embedded browser tab close failed", "Embedded browser workspace tab is unavailable.", "const browserTab = document.querySelector", "if (!browserTab) throw new Error", "browserTab.click()", "api.openTab()", "api.activateTab(firstTabId)", "api.closeTab(blank.activeTabId)"]) assert.ok(main.includes(item));
  assert.ok(module.includes("内置浏览器需要使用 Windows/macOS 桌面安装版打开。"));
});

test("workbench sidebar provides real project context and shortcuts into every workspace area", async () => {
  const html = await read("apps/workbench/web/index.html");
  const module = await read("apps/workbench/web/workbench.mjs");
  for (const item of ['class="workbench-rail"','id="railProjectName"','data-workbench-target="execute"','data-workbench-target="browser"','data-workbench-target="convert"','data-workbench-target="workspace"','data-workbench-focus="agentWorkbench"']) assert.ok(html.includes(item));
  assert.ok(module.includes('setAttribute("aria-current",selected?"page":"false")'));
  assert.ok(module.includes("new MutationObserver(syncRailProject)"));
});

test("embedded browser delegates URL normalization to the isolated preload API", async () => {
  const preload = await read("apps/desktop/src/preload.cjs");
  const main = await read("apps/desktop/src/main.mjs");
  for (const item of ["httprunnerBrowser","navigate: address => ipcRenderer.invoke","openTab: address => ipcRenderer.invoke","activateTab: id => ipcRenderer.invoke","closeTab: id => ipcRenderer.invoke","setBounds: bounds => ipcRenderer.invoke","onState: callback"]) assert.ok(preload.includes(item));
  for (const item of ["WebContentsView","createEmbeddedBrowserController","embeddedBrowserController?.attach","embeddedBrowserController?.detach"]) assert.ok(main.includes(item));
});

test("browser page sharing requires explicit confirmation and sends a bounded summary to Agent", async () => {
  const module = await read("apps/workbench/web/workbench.mjs");
  const preload = await read("apps/desktop/src/preload.cjs");
  const controller = await read("apps/desktop/src/embedded-browser-controller.mjs");
  for (const item of ['id="browserSharePage"','window.confirm("将把当前网页标题、地址、描述和最多 6000 个字符','请分析下面由用户明确分享的网页内容']) assert.ok(module.includes(item));
  assert.ok(preload.includes('getPageSummary: () => ipcRenderer.invoke("httprunner-browser:page-summary")'));
  for (const item of ["document.body?.cloneNode(true)","input, textarea, select, option, button","slice(0, 6000)"]) assert.ok(controller.includes(item));
});

test("embedded browser controller blocks non-web navigation and popups", async () => {
  const controller = await read("apps/desktop/src/embedded-browser-controller.mjs");
  for (const item of ["will-navigate","will-redirect","setWindowOpenHandler",'url.protocol === "http:" || url.protocol === "https:"']) assert.ok(controller.includes(item));
});

test("embedded browser exposes a horizontal multi-tab strip with tab lifecycle actions", async () => {
  const module = await read("apps/workbench/web/workbench.mjs");
  const preload = await read("apps/desktop/src/preload.cjs");
  const controller = await read("apps/desktop/src/embedded-browser-controller.mjs");
  for (const item of ['id="browserTabStrip"', 'id="browserNewTab"', 'role="tablist"', 'activateTab(tab.id)', 'closeTab(tab.id)', 'openTab()']) assert.ok(module.includes(item));
  for (const item of [':open-tab', ':activate-tab', ':close-tab', 'SESSION_PARTITION']) assert.ok(controller.includes(item));
  assert.ok(preload.includes('openTab: address => ipcRenderer.invoke("httprunner-browser:open-tab", address)'));
});

test("embedded browser defaults web permissions to denied and routes downloads through a save dialog", async () => {
  const controller = await read("apps/desktop/src/embedded-browser-controller.mjs");
  const main = await read("apps/desktop/src/main.mjs");
  for (const item of ["setPermissionRequestHandler", "setPermissionCheckHandler", '"will-download"', "showSaveDialog", "item.setSavePath(choice.filePath)", "item.cancel()"]) assert.ok(controller.includes(item));
  assert.ok(main.includes("dialog,\n      getWindow: () => mainWindow"));
});

test("HAR import requires a fresh request preview and submits only explicitly selected entries", async () => {
  const module = await read("apps/workbench/web/workbench.mjs");
  const server = await read("apps/workbench/src/server.mjs");
  const harRoutes = await read("apps/workbench/src/har-http-routes.mjs");
  const workspaceFiles = await read("apps/workbench/src/workspace-files.mjs");
  const harConversion = await read("apps/workbench/src/har-conversion.mjs");
  for (const item of [
    'id="harPreview"', 'id="harSelection"', 'id="harFilterText"',
    'id="harFilterMethod"', 'id="harFilterType"', 'id="harSelectVisible"',
    'id="harDeselectVisible"', 'id="harSelectSuggested"', 'id="harRequestList"',
    '/api/har/preview', 'sourceSha256:harInventory.sourceSha256',
    'selectedIndices:[...harSelected].sort((a,b)=>a-b)',
    'HAR 文件路径已变化，请重新解析请求。',
  ]) assert.ok(module.includes(item), "HAR request selection UI must retain " + item);
  assert.match(module, /convertInput\.addEventListener\("input",\(\)=>\{[\s\S]*?harInventory=null;harSelected\.clear\(\)/,
    "changing the HAR path must invalidate the old request inventory and selection");
  assert.match(module, /catch\(error\)\{convertStatus\.textContent="HAR 解析失败："\+error\.message;harInventory=null;harSelected\.clear\(\);harSelection\.hidden=true;convertStart\.disabled=true\}/,
    "a failed HAR preview must clear stale selections and disable conversion");
  assert.ok(server.includes('createHarHttpRouteHandler({') && server.includes('await handleHarHttpRoute(req, res, url.pathname);'),
    "the Workbench server must delegate HTTP requests to the HAR route handler");
  assert.ok(harRoutes.includes('pathname === "/api/har/preview"'),
    "the HAR route handler must expose the preview endpoint");
  assert.ok(harRoutes.includes("HAR 转换前必须先预览并明确选择请求"),
    "the conversion API must reject HAR requests without explicit selection");
  assert.match(harRoutes, /expectedSha256: body\.sourceSha256[\s\S]*?selectedIndices: body\.selectedIndices/,
    "the conversion API must verify the preview hash and selected original indices");
  assert.ok(workspaceFiles.includes("export function inspectHarRequests"),
    "the request inventory must be parsed by the shared HAR inspection helper");
  assert.ok(workspaceFiles.includes("export function selectHarEntries"),
    "the selected HAR archive must be built by the shared selection helper");
  assert.ok(harConversion.includes("HAR_SOURCE_CHANGED"),
    "the conversion helper must reject a HAR changed after preview");
});
