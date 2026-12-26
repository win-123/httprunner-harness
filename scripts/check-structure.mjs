import { access, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import assert from "node:assert/strict";

const requiredFiles = [
  "README.md",
  "NOTICE.md",
  "assets/branding/logo.svg",
  "docs/architecture.md",
  "docs/keploy-integration.md",
  "plugins/keploy/README.md",
  "docs/product-ux.md",
  "docs/httprunner-compatibility.md",
  "docs/roadmap.md",
  "docs/runtime-signing.md",
  "packages/contracts/src/index.ts",
  "plugins/httprunner/README.md",
  "native/desktop-runtime/README.md",
  "docs/architecture/embedded-browser.md",
  "apps/desktop/src/browser-navigation.mjs",
  "apps/desktop/src/browser-navigation.test.mjs",
  "apps/desktop/src/embedded-browser-controller.mjs",
  "apps/desktop/src/embedded-browser-controller.test.mjs",
  "apps/desktop/src/browser-workbench-contract.test.mjs",
];

for (const file of requiredFiles) {
  await access(new URL(`../${file}`, import.meta.url), constants.R_OK);
}

const pkg = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
assert.equal(pkg.name, "httprunner-harness");
assert.ok(pkg.workspaces.includes("packages/*"));
assert.ok(pkg.workspaces.includes("plugins/*"));
const keployPlugin = JSON.parse(await readFile(new URL("../plugins/keploy/package.json", import.meta.url), "utf8"));
assert.equal(keployPlugin.name, "@httprunner-harness/keploy");

const logo = await readFile(new URL("../assets/branding/logo.svg", import.meta.url), "utf8");
assert.match(logo, /#534AB7/i);
assert.match(logo, /#EF9F27/i);
const workbenchHtml = await readFile(new URL("../apps/workbench/web/index.html", import.meta.url), "utf8");
assert.match(workbenchHtml, /src="\/logo\.svg"/);
assert.match(workbenchHtml, /<details class="about">/);
assert.match(workbenchHtml, /class="about-brand"><img src="\/logo\.svg"/);
const workbenchServer = await readFile(new URL("../apps/workbench/src/server.mjs", import.meta.url), "utf8");
assert.match(workbenchServer, /url\.pathname === "\/logo\.svg"/);
const iconGenerator = await readFile(new URL("../scripts/runtime/generate-platform-icons.mjs", import.meta.url), "utf8");
assert.ok(iconGenerator.includes("@resvg/resvg-js"));
assert.ok(iconGenerator.includes("icon-1024.png"));
const windowsIconGenerator = await readFile(new URL("../scripts/runtime/create-windows-icon.py", import.meta.url), "utf8");
assert.match(windowsIconGenerator, /format="ICO"/);
const desktopBuilder = await readFile(new URL("../electron-builder.yml", import.meta.url), "utf8");
assert.ok(desktopBuilder.includes("icon: assets/branding/icon.icns"));
assert.ok(desktopBuilder.includes("icon: assets/branding/icon.ico"));


const desktopMain = await readFile(new URL("../apps/desktop/src/main.mjs", import.meta.url), "utf8");
assert.match(desktopMain, /WebContentsView/);
assert.match(desktopMain, /createEmbeddedBrowserController/);
assert.match(desktopMain, /打开内置浏览器/);
assert.match(desktopMain, /CmdOrCtrl\+Shift\+B/);
const browserController = await readFile(new URL("../apps/desktop/src/embedded-browser-controller.mjs", import.meta.url), "utf8");
assert.match(browserController, /WebContentsView/);
assert.match(browserController, /persist:httprunner-harness-browser/);
assert.match(browserController, /will-navigate/);
assert.match(browserController, /will-redirect/);
assert.match(browserController, /setWindowOpenHandler/);
assert.match(browserController, /safeBounds/);
const browserNavigation = await readFile(new URL("../apps/desktop/src/browser-navigation.mjs", import.meta.url), "utf8");
assert.ok(browserNavigation.includes("仅允许访问 HTTP/HTTPS"));
assert.ok(browserNavigation.includes("localhost"));
const browserPreload = await readFile(new URL("../apps/desktop/src/preload.cjs", import.meta.url), "utf8");
assert.ok(browserPreload.includes("httprunnerBrowser"));
const workbenchBrowserHtml = await readFile(new URL("../apps/workbench/web/index.html", import.meta.url), "utf8");
assert.ok(workbenchBrowserHtml.includes('<script type="module" src="/workbench.mjs"></script>'));
const workbenchBrowser = await readFile(new URL("../apps/workbench/web/workbench.mjs", import.meta.url), "utf8");
assert.match(workbenchBrowser, /\{id:"browser",label:"内置浏览器",description:"[^"]+"\}/);
assert.ok(workbenchBrowser.includes("workbenchBrowserViewport"));
assert.ok(workbenchBrowser.includes("window.httprunnerBrowser.navigate"));


const contracts = await readFile(
  new URL("../packages/contracts/src/index.ts", import.meta.url),
  "utf8",
);
assert.match(contracts, /interface DesktopRuntime/);
assert.match(contracts, /interface PermissionDecision/);
console.log("HttpRunner Harness workspace structure: OK");
