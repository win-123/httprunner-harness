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
  const source = html + "\n" + module;
  assert.match(html, /\{id:"browser",label:"内置浏览器"\}/);
  assert.match(module, /id="workbenchBrowserViewport"/);
  assert.match(html, /setBounds\(\{/);
  assert.match(module, /browserNavigate/);
  assert.match(module, /browserBack/);
  assert.match(module, /browserForward/);
  assert.match(module, /browserReload/);
  assert.match(module, /browserStop/);
  assert.match(html, /browserAvailable=Boolean\(window\.httprunnerBrowser/);
  assert.match(module, /workbenchBrowserViewport/);
  assert.match(module, /requestAnimationFrame/);
  assert.match(html, /内置浏览器需要使用 Windows\/macOS 桌面安装版打开/);
});

test("workbench sidebar provides real project context and shortcuts into every workspace area", async () => {
  const html = await read("apps/workbench/web/index.html");
  assert.match(html, /class="workbench-rail"/);
  assert.match(html, /id="railProjectName"/);
  assert.match(html, /data-workbench-target="execute"/);
  assert.match(html, /data-workbench-target="browser"/);
  assert.match(html, /data-workbench-target="convert"/);
  assert.match(html, /data-workbench-target="workspace"/);
  assert.match(html, /data-workbench-focus="agentWorkbench"/);
  assert.match(html, /setAttribute\("aria-current",selected\?"page":"false"\)/);
  assert.match(html, /new MutationObserver\(syncRailProject\)/);
});

test("embedded browser delegates URL normalization to the isolated preload API", async () => {
  const preload = await read("apps/desktop/src/preload.cjs");
  const main = await read("apps/desktop/src/main.mjs");
  assert.match(preload, /httprunnerBrowser/);
  assert.match(preload, /navigate: address => ipcRenderer\.invoke/);
  assert.match(preload, /setBounds: bounds => ipcRenderer\.invoke/);
  assert.match(preload, /onState: callback/);
  assert.match(main, /WebContentsView/);
  assert.match(main, /createEmbeddedBrowserController/);
  assert.match(main, /embeddedBrowserController\?\.attach/);
  assert.match(main, /embeddedBrowserController\?\.detach/);
});

test("browser page sharing requires explicit confirmation and sends a bounded summary to Agent", async () => {
  const html = await read("apps/workbench/web/index.html");
  const preload = await read("apps/desktop/src/preload.cjs");
  const controller = await read("apps/desktop/src/embedded-browser-controller.mjs");
  assert.match(module, /id="browserSharePage"/);
  assert.match(html, /window\.confirm\("将把当前网页标题、地址、描述和最多 6000 个字符/);
  assert.match(module, /请分析下面由用户明确分享的网页内容/);
  assert.match(preload, /getPageSummary: \(\) => ipcRenderer\.invoke\("httprunner-browser:page-summary"\)/);
  assert.match(controller, /document\.body\?\.cloneNode\(true\)/);
  assert.match(controller, /input, textarea, select, option, button/);
  assert.match(controller, /slice\(0, 6000\)/);
});

test("embedded browser controller blocks non-web navigation and popups", async () => {
  const controller = await read("apps/desktop/src/embedded-browser-controller.mjs");
  assert.match(controller, /will-navigate/);
  assert.match(controller, /will-redirect/);
  assert.match(controller, /setWindowOpenHandler/);
  assert.match(controller, /url\.protocol === "http:" \|\| url\.protocol === "https:"/);
});
