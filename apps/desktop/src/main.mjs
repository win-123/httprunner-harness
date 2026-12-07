import { app, BrowserWindow, dialog, shell } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
let server;
let mainWindow;

function waitForListening(instance) {
  return new Promise((resolve, reject) => {
    instance.once("listening", resolve);
    instance.once("error", reject);
  });
}

async function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: "#0b1020",
    title: "HttpRunner Harness",
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    const allowed = `http://127.0.0.1:${port}/`;
    if (url !== allowed && !url.startsWith(`${allowed}#`)) event.preventDefault();
  });
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  await mainWindow.loadURL(`http://127.0.0.1:${port}/`);
  mainWindow.on("closed", () => { mainWindow = null; });
}

app.whenReady().then(async () => {
  try {
    app.setAppUserModelId("com.httprunner.harness");
    process.env.HTTPRUNNER_HARNESS_DATA_DIR = app.getPath("userData");
    process.env.HTTPRUNNER_HARNESS_WORKSPACE =
      process.env.HTTPRUNNER_HARNESS_WORKSPACE || path.join(app.getPath("documents"), "HttpRunner Harness");
    process.env.HTTPRUNNER_RUNTIME_MANIFEST_URL =
      process.env.HTTPRUNNER_RUNTIME_MANIFEST_URL ||
      "https://github.com/win-123/httprunner-harness/releases/download/httprunner-runtime-latest/manifest.json";
    const { listen } = await import("../../workbench/src/server.mjs");
    server = listen({ port: 0, host: "127.0.0.1" });
    await waitForListening(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Could not determine local workbench port.");
    await createWindow(address.port);
  } catch (error) {
    console.error("[desktop] Startup failed:", error);
    await dialog.showMessageBox({
      type: "error",
      title: "HttpRunner Harness could not start",
      message: "The local workbench could not be started.",
      detail: error.message,
    });
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0 && server?.listening) {
    const address = server.address();
    if (address && typeof address !== "string") void createWindow(address.port);
  }
});

app.on("before-quit", () => {
  if (server?.listening) server.close();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
