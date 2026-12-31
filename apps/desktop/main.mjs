import { app, BrowserWindow, dialog, ipcMain, Menu } from "electron";
import { createServer } from "node:net";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configureWorkbench, listen as listenWorkbench, stopMcpService } from "../workbench/src/server.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
let windowRef;
let workbenchServer;
let workspace = path.resolve(process.env.HTTPRUNNER_HARNESS_WORKSPACE || path.join(app.getPath("documents"), "httprunner-harness"));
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
  await stopMcpService();
  if (!workbenchServer) return;
  const server = workbenchServer;
  workbenchServer = null;
  await new Promise(resolve => {
    try {
      server.close(resolve);
      server.closeAllConnections?.();
    } catch {
      resolve();
    }
  });
}

async function startWorkbench() {
  await mkdir(workspace, { recursive: true });
  port = Number(process.env.HTTPRUNNER_HARNESS_PORT) || await reservePort();
  process.env.HTTPRUNNER_HARNESS_PORT = String(port);
  process.env.HTTPRUNNER_HARNESS_WORKSPACE = workspace;
  process.env.APP_RESOURCES_DIR = process.resourcesPath;
  configureWorkbench({ port, workspace });
  workbenchServer = listenWorkbench();
  await new Promise((resolve, reject) => {
    if (workbenchServer.listening) return resolve();
    workbenchServer.once("listening", resolve);
    workbenchServer.once("error", reject);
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
    console.error("httprunner-harness desktop startup failed", error);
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