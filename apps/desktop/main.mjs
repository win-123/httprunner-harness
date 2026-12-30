import { app, BrowserWindow, dialog, ipcMain, Menu } from "electron";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
let windowRef;
let workbench;
let workspace = path.join(app.getPath("documents"), "httprunner-harness");
let port = 4317;
let stopping = false;

async function chooseWorkspace() {
  const result = await dialog.showOpenDialog(windowRef, {
    title: "选择 HttpRunner 工作目录",
    defaultPath: workspace,
    properties: ["openDirectory", "createDirectory"]
  });
  if (!result.canceled && result.filePaths[0]) {
    workspace = result.filePaths[0];
    await mkdir(workspace, { recursive: true });
    await restartWorkbench();
    windowRef?.webContents.send("workspace-changed", workspace);
  }
  return workspace;
}

async function reservePort() {
  return await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const selected = address.port;
      probe.close(error => error ? reject(error) : resolve(selected));
    });
  });
}

async function stopWorkbench() {
  if (!workbench || workbench.killed) return;
  const child = workbench;
  workbench = null;
  await new Promise(resolve => {
    const timer = setTimeout(() => { child.kill(); resolve(); }, 2500);
    child.once("exit", () => { clearTimeout(timer); resolve(); });
    child.kill("SIGTERM");
  });
}

async function startWorkbench() {
  await mkdir(workspace, { recursive: true });
  port = await reservePort();
  const entry = path.join(app.getAppPath(), "apps/workbench/src/server.mjs");
  workbench = spawn(process.execPath, [entry], {
    cwd: workspace,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      HTTPRUNNER_HARNESS_PORT: String(port),
      HTTPRUNNER_HARNESS_WORKSPACE: workspace,
      APP_RESOURCES_DIR: process.resourcesPath
    },
    stdio: "ignore",
    windowsHide: true
  });
  workbench.once("error", error => dialog.showErrorBox("工作台启动失败", error.message));
  workbench.once("exit", (code, signal) => {
    if (!stopping && code !== 0) console.error("Workbench exited", { code, signal });
  });
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/status`);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error("本地工作台启动超时，请重启应用或检查应用文件。");
}

async function restartWorkbench() {
  await stopWorkbench();
  await startWorkbench();
  if (windowRef && !windowRef.isDestroyed()) await windowRef.loadURL(`http://127.0.0.1:${port}`);
}

function createWindow() {
  windowRef = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 620,
    title: "httprunner-harness",
    webPreferences: {
      preload: path.join(HERE, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  const appOrigin = `http://127.0.0.1:${port}`;
  windowRef.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  windowRef.webContents.on("will-navigate", (event, target) => {
    try {
      if (new URL(target).origin !== appOrigin) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });
  windowRef.loadURL(appOrigin);
  windowRef.on("closed", () => { windowRef = null; });
}

ipcMain.handle("workspace:choose", chooseWorkspace);
ipcMain.handle("workspace:get", () => workspace);

app.whenReady().then(async () => {
  try {
    await mkdir(workspace, { recursive: true });
    await startWorkbench();
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: "文件", submenu: [
        { label: "选择工作目录…", click: () => chooseWorkspace() },
        { type: "separator" },
        { role: "quit" }
      ] },
      { label: "编辑", submenu: [{ role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
      { label: "视图", submenu: [{ role: "reload" }, { role: "toggleDevTools" }, { role: "resetZoom" }] }
    ]));
    createWindow();
  } catch (error) {
    dialog.showErrorBox("httprunner-harness 启动失败", error.message);
    app.quit();
  }
});

let quitting = false;
app.on("before-quit", event => {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  stopping = true;
  void stopWorkbench().finally(() => app.exit(0));
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0 && port) createWindow(); });
