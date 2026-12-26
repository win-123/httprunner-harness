import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../");
const read = relative => readFile(path.join(root, relative), "utf8");

test("workbench exposes a first-class embedded browser tab", async () => {
  const html = await read("apps/workbench/web/index.html");
  assert.match(html, /\{id:"browser",label:"内置浏览器"\}/);
  assert.match(html, /id="workbenchBrowserView"/);
  assert.match(html, /partition="persist:httprunner-harness-browser"/);
  assert.match(html, /browserNavigate/);
  assert.match(html, /browserBack/);
  assert.match(html, /browserForward/);
  assert.match(html, /browserReload/);
  assert.match(html, /browserStop/);
  assert.match(html, /browserAvailable=Boolean\(window\.httprunnerBrowser/);
  assert.match(html, /内置浏览器需要使用 Windows\/macOS 桌面安装版打开/);
});

test("embedded browser delegates URL normalization to the isolated preload API", async () => {
  const preload = await read("apps/desktop/src/preload.cjs");
  const main = await read("apps/desktop/src/main.mjs");
  assert.match(preload, /httprunnerBrowser/);
  assert.match(preload, /normalizeBrowserAddress/);
  assert.match(main, /webviewTag:\s*true/);
  assert.match(main, /will-attach-webview/);
  assert.match(main, /did-attach-webview/);
  assert.match(main, /webPreferences\.nodeIntegration\s*=\s*false/);
  assert.match(main, /webPreferences\.contextIsolation\s*=\s*true/);
  assert.match(main, /webPreferences\.sandbox\s*=\s*true/);
});

test("embedded browser UI blocks non-web navigation and popups", async () => {
  const html = await read("apps/workbench/web/index.html");
  assert.match(html, /will-navigate/);
  assert.match(html, /will-redirect/);
  assert.match(html, /new-window/);
  assert.match(html, /target\.protocol!=="http:"&&target\.protocol!=="https:"/);
});
