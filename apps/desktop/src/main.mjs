import { app, BrowserWindow, dialog, shell, ipcMain, safeStorage, Menu } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getListeningPort, getWorkbenchWindowOpenDecision, isAllowedReportPreviewNavigation, restoreWindow, waitForListening } from "./startup.mjs";
import { BUILT_IN_RUNTIME_MANIFEST_URL } from "../../../packages/httprunner-runtime/src/trust-anchor.mjs";
import { loadBundledNodeRuntime } from "./bundled-node-runtime.mjs";
import { prepareManagedNodeRuntime } from "./managed-node-runtime.mjs";
import { createAgentSidecarSupervisor } from "./agent-sidecar-supervisor.mjs";
import { registerAgentIpcHandlers } from "./agent-ipc.mjs";
import { createAgentConfigStore } from "./agent-config-store.mjs";
import { createAgentApprovalBroker } from "./agent-approval-broker.mjs";
import { createProjectTemplate } from "./project-template.mjs";
import { access, readFile, rm, stat, writeFile } from "node:fs/promises";

const here = path.dirname(fileURLToPath(import.meta.url));
let server;
let mainWindow;
let shutdownWorkbench;
let managedNodeRuntime;
let agentSidecarSupervisor;
let agentConfigStore;
let agentApprovalBroker;
let workbenchModule;
let agentSidecarFactoryOptions;
let agentSidecarStartConfig;
let recentProjectsFile;
let quitting = false;

async function getRecentProjects() {
  if (!recentProjectsFile) return [];
  try {
    const value = JSON.parse(await readFile(recentProjectsFile, "utf8"));
    if (!Array.isArray(value)) return [];
    const valid = [];
    for (const item of value) {
      if (typeof item !== "string" || !path.isAbsolute(item)) continue;
      try { if ((await stat(item)).isDirectory()) valid.push(item); } catch {}
      if (valid.length >= 10) break;
    }
    return valid;
  } catch { return []; }
}

async function rememberProject(workspace) {
  const recent = await getRecentProjects();
  const next = [workspace, ...recent.filter(item => item !== workspace)].slice(0, 10);
  await writeFile(recentProjectsFile, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  return next;
}

async function restartAgentForWorkspace(workspace) {
  if (!agentSidecarFactoryOptions || !agentSidecarStartConfig) return { state: "idle" };
  try {
    await agentSidecarSupervisor?.close();
    agentSidecarSupervisor = createAgentSidecarSupervisor(agentSidecarFactoryOptions);
    agentSidecarStartConfig = { ...agentSidecarStartConfig, workspace };
    await agentSidecarSupervisor.start(agentSidecarStartConfig);
    console.info("[desktop] Agent sidecar restarted for active project", workspace);
    return { state: "ready" };
  } catch (error) {
    console.error("[desktop] Agent sidecar could not follow the active project:", error);
    agentSidecarSupervisor = null;
    return { state: "error", message: error.message };
  }
}

function createBrowserWindow() {
  if (quitting) return null;
  const browserWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 760,
    minHeight: 520,
    title: "HttpRunner Harness - 内置浏览器",
    backgroundColor: "#0b1020",
    parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
    webPreferences: {
      preload: path.join(here, "browser-preload.cjs"),
      webviewTag: true,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  browserWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") void shell.openExternal(parsed.href);
    } catch {}
    return { action: "deny" };
  });
  void browserWindow.loadFile(path.join(here, "browser-window.html")).catch(error => {
    console.error("[desktop] Built-in browser window failed to load:", error);
    if (!browserWindow.isDestroyed()) browserWindow.close();
  });
  return browserWindow;
}

function installApplicationMenu() {
  const template = [
    {
      label: app.name,
      submenu: [
        { label: "关于 HttpRunner Harness", role: "about" },
        { type: "separator" },
        { label: "退出", role: "quit" },
      ],
    },
    {
      label: "窗口",
      submenu: [
        {
          label: "打开内置浏览器",
          accelerator: "CmdOrCtrl+Shift+B",
          click: () => createBrowserWindow(),
        },
        { type: "separator" },
        { role: "minimize" },
        { role: "close" },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function showShutdownDialog(options) {
  return mainWindow
    ? dialog.showMessageBox(mainWindow, options)
    : dialog.showMessageBox(options);
}

async function createWindow(port) {
  if (quitting) return false;
  const window = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: "#0b1020",
    title: "HttpRunner Harness",
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      webviewTag: true,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  mainWindow = window;
  // The workbench is trusted local UI. External pages are isolated in Electron
  // webview guests and never inherit the workbench's preload or Node privileges.
  window.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    const partitionAllowed = params.partition === "persist:httprunner-harness-browser";
    let sourceAllowed = false;
    try {
      const source = new URL(params.src || "about:blank");
      sourceAllowed = source.protocol === "http:" || source.protocol === "https:" || source.href === "about:blank";
    } catch {}
    if (!partitionAllowed || !sourceAllowed) {
      event.preventDefault();
      return;
    }
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    webPreferences.allowRunningInsecureContent = false;
  });
  window.webContents.on("did-attach-webview", (_event, guestContents) => {
    guestContents.setWindowOpenHandler(({ url }) => {
      try {
        const target = new URL(url);
        if (target.protocol === "https:" || target.protocol === "http:") {
          void shell.openExternal(target.href);
        }
      } catch {}
      return { action: "deny" };
    });
    guestContents.on("will-navigate", (event, url) => {
      try {
        const target = new URL(url);
        if (target.protocol !== "https:" && target.protocol !== "http:") event.preventDefault();
      } catch { event.preventDefault(); }
    });
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    const decision = getWorkbenchWindowOpenDecision(url, port);
    if (decision.action === "external") void shell.openExternal(decision.url);
    return { action: decision.action === "allow" ? "allow" : "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    const allowed = `http://127.0.0.1:${port}/`;
    if (url !== allowed && !url.startsWith(`${allowed}#`)) event.preventDefault();
  });
  window.webContents.on("did-create-window", (childWindow, details) => {
    const initialUrl = details.url;
    childWindow.webContents.setWindowOpenHandler(({ url }) => {
      const decision = getWorkbenchWindowOpenDecision(url, port);
      if (decision.action === "external") void shell.openExternal(decision.url);
      return { action: "deny" };
    });
    childWindow.webContents.on("will-navigate", (event, url) => {
      if (!isAllowedReportPreviewNavigation(url, initialUrl, port)) event.preventDefault();
    });
  });
  window.once("ready-to-show", () => {
    if (!window.isDestroyed()) window.show();
  });
  window.on("closed", () => {
    agentApprovalBroker?.rejectAll();
    if (mainWindow === window) mainWindow = null;
  });
  try {
    await window.loadURL(`http://127.0.0.1:${port}/`);
    if (quitting) {
      if (!window.isDestroyed()) window.destroy();
      if (mainWindow === window) mainWindow = null;
      return false;
    }
    return true;
  } catch (error) {
    if (!window.isDestroyed()) window.destroy();
    if (mainWindow === window) mainWindow = null;
    throw error;
  }
}

app.whenReady().then(async () => {
  try {
    app.setAppUserModelId("com.httprunner.harness");
    installApplicationMenu();
    process.env.HTTPRUNNER_HARNESS_DATA_DIR = app.getPath("userData");
    recentProjectsFile = path.join(app.getPath("userData"), "recent-projects.json");
    agentConfigStore = createAgentConfigStore({ safeStorage, filePath: path.join(app.getPath("userData"), "agent-config.enc") });
    agentApprovalBroker = createAgentApprovalBroker({ sendToRenderer: approval => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) throw new Error("No trusted workbench window is available.");
      mainWindow.webContents.send("httprunner-agent:approval:request", approval);
    } });
    const isTrustedProjectSender = sender => Boolean(sender && mainWindow && !mainWindow.isDestroyed()
      && sender === mainWindow.webContents);
    ipcMain.handle("httprunner-project:recent:list", async event => {
      if (!isTrustedProjectSender(event.sender)) throw new Error("Untrusted project history request.");
      return getRecentProjects();
    });
    ipcMain.handle("httprunner-project:recent:open", async (event, workspace) => {
      if (!isTrustedProjectSender(event.sender)) throw new Error("Untrusted recent project request.");
      const recent = await getRecentProjects();
      if (typeof workspace !== "string" || !recent.includes(workspace)) {
        throw new Error("所选项目不在最近打开记录中，请通过“打开项目目录”重新选择。");
      }
      const selected = await workbenchModule.setWorkspace(workspace);
      const agent = await restartAgentForWorkspace(selected.workspace);
      await rememberProject(selected.workspace);
      return { ...selected, agent };
    });
    ipcMain.handle("httprunner-project:open", async event => {
      if (!isTrustedProjectSender(event.sender)) throw new Error("Untrusted project dialog request.");
      const result = await dialog.showOpenDialog(mainWindow, {
        title: "打开 HttpRunner 项目",
        properties: ["openDirectory"],
      });
      if (result.canceled || !result.filePaths[0]) return { canceled: true };
      const selected = await workbenchModule.setWorkspace(result.filePaths[0]);
      const agent = await restartAgentForWorkspace(selected.workspace);
      await rememberProject(selected.workspace);
      return { canceled: false, ...selected, agent };
    });
    ipcMain.handle("httprunner-project:create", async (event, projectName) => {
      if (!isTrustedProjectSender(event.sender)) throw new Error("Untrusted project dialog request.");
      if (typeof projectName !== "string" || !/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,63}$/u.test(projectName.trim())
        || projectName.trim() === "." || projectName.trim() === "..") {
        throw new TypeError("项目名称只能包含字母、数字、空格、点、下划线和短横线。");
      }
      const parent = await dialog.showOpenDialog(mainWindow, {
        title: "选择新项目的存放位置",
        properties: ["openDirectory", "createDirectory"],
      });
      if (parent.canceled || !parent.filePaths[0]) return { canceled: true };
      const projectPath = path.join(parent.filePaths[0], projectName.trim());
      let selected;
      let projectCreated = false;
      try {
        await createProjectTemplate(projectPath);
        projectCreated = true;
        selected = await workbenchModule.setWorkspace(projectPath);
      } catch (error) {
        // Do not remove a pre-existing directory when mkdir rejects with EEXIST.
        if (projectCreated) await rm(projectPath, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
      const agent = await restartAgentForWorkspace(selected.workspace);
      await rememberProject(selected.workspace);
      return { canceled: false, ...selected, agent };
    });
    registerAgentIpcHandlers({
      ipcMain,
      configStore: agentConfigStore,
      getSupervisor: () => agentSidecarSupervisor,
      getApprovalBroker: () => agentApprovalBroker,
      isTrustedSender: sender => Boolean(sender && mainWindow && !mainWindow.isDestroyed()
        && sender === mainWindow.webContents),
    });
    const recentProjects = await getRecentProjects();
    process.env.HTTPRUNNER_HARNESS_WORKSPACE =
      process.env.HTTPRUNNER_HARNESS_WORKSPACE || recentProjects[0] || path.join(app.getPath("documents"), "HttpRunner Harness");
    managedNodeRuntime = app.isPackaged
      ? await loadBundledNodeRuntime({ resourcesPath: process.resourcesPath })
      : await prepareManagedNodeRuntime({ appDataDir: app.getPath("userData") });
    console.info("[desktop] Loaded", managedNodeRuntime.bundled ? "bundled" : "development-managed",
      "Node.js runtime", managedNodeRuntime.version, managedNodeRuntime.target || "");
    process.env.HTTPRUNNER_NODE_RUNTIME_EXECUTABLE = managedNodeRuntime.executable;
    process.env.HTTPRUNNER_NODE_RUNTIME_VERSION = managedNodeRuntime.version;
    if (app.isPackaged) {
      // Windows ARM64 uses the bundled x64 CPython build under Windows 11
      // ARM64 emulation; its offline wheelhouse remains keyed to the native app.
      const bundledPythonArch = process.platform === "win32" && process.arch === "arm64" ? "x64" : process.arch;
      process.env.HTTPRUNNER_BUNDLED_PYTHON_DIR = path.join(process.resourcesPath, "managed-python", bundledPythonArch);
      process.env.HTTPRUNNER_BUNDLED_PYTHON_WHEELHOUSE = path.join(process.resourcesPath, "python-wheelhouse", `${process.platform}-${process.arch}`);
      // Windows ARM64 runs the x64 HttpRunner CLI through Windows 11 ARM64 emulation.
      const bundledHttpRunnerArch = process.platform === "win32" && process.arch === "arm64" ? "x64" : process.arch;
      process.env.HTTPRUNNER_BUNDLED_HTTPRUNNER_DIR = path.join(process.resourcesPath, "managed-httprunner", bundledHttpRunnerArch);
    }

    let savedAgentConfig = null;
    try { savedAgentConfig = await agentConfigStore.getRuntimeConfig(); }
    catch (configError) { console.error("[desktop] Agent secure configuration is unavailable:", configError.message); }
    const agentProvider = savedAgentConfig?.provider || process.env.HTTPRUNNER_AGENT_PROVIDER;
    const agentModel = savedAgentConfig?.model || process.env.HTTPRUNNER_AGENT_MODEL;
    if (agentProvider && agentModel) {
      const sidecarRoot = app.isPackaged
        ? path.join(process.resourcesPath, "agent-sidecar")
        : path.resolve(here, "../../../build/agent-sidecar");
      const sidecarEntrypoint = path.join(sidecarRoot, "apps", "agent-sidecar", "src", "main.mjs");
      try {
        await access(sidecarEntrypoint);
        agentSidecarFactoryOptions = {
          resolveNodeRuntime: async () => ({
            executable: managedNodeRuntime.executable,
            version: managedNodeRuntime.version,
          }),
          sidecarEntrypoint,
          onApprovalRequest: approval => agentApprovalBroker.request(approval),
          onNotification: (method, params) => {
            if (method === "runtime/log") console.info("[agent-sidecar]", params?.message || "");
            else console.info("[agent-sidecar]", method, params);
          },
        };
        agentSidecarStartConfig = {
          workspace: process.env.HTTPRUNNER_HARNESS_WORKSPACE,
          dshHome: path.join(app.getPath("userData"), "agent-home"),
          provider: agentProvider,
          model: agentModel,
          env: savedAgentConfig?.apiKey ? { DEEPSEEK_API_KEY: savedAgentConfig.apiKey } : {},
        };
        agentSidecarSupervisor = createAgentSidecarSupervisor(agentSidecarFactoryOptions);
        await agentSidecarSupervisor.start(agentSidecarStartConfig);
        console.info("[desktop] Agent sidecar started with managed Node.js", managedNodeRuntime.version);
      } catch (agentError) {
        console.error("[desktop] Agent sidecar could not be started; the HttpRunner workbench will remain available:", agentError);
        try { await agentSidecarSupervisor?.close(); } catch {}
        agentSidecarSupervisor = null;
      }
    } else {
      console.info("[desktop] Agent sidecar is idle; configure HTTPRUNNER_AGENT_PROVIDER and HTTPRUNNER_AGENT_MODEL to enable it.");
    }

    process.env.HTTPRUNNER_RUNTIME_MANIFEST_URL =
      process.env.HTTPRUNNER_RUNTIME_MANIFEST_URL ||
      BUILT_IN_RUNTIME_MANIFEST_URL ||
      "https://github.com/win-123/httprunner-harness/releases/download/httprunner-runtime-latest/manifest.json";
    workbenchModule = await import("../../workbench/src/server.mjs");
    const { listen } = workbenchModule;
    shutdownWorkbench = workbenchModule.shutdown;
    server = listen({ port: 0, host: "127.0.0.1" });
    await waitForListening(server);
    await createWindow(getListeningPort(server));
  } catch (error) {
    console.error("[desktop] Startup failed:", error);
    try { await agentSidecarSupervisor?.close(); } catch (sidecarError) {
      console.error("[desktop] Agent sidecar cleanup after startup failure:", sidecarError);
    }
    if (shutdownWorkbench) {
      await shutdownWorkbench();
    } else if (server?.listening) {
      await new Promise(resolve => server.close(resolve));
    }
    await dialog.showMessageBox({
      type: "error",
      title: "HttpRunner Harness could not start",
      message: "The managed runtime or local workbench could not be started.",
      detail: error.message,
    });
    app.quit();
  }
});

app.on("activate", () => {
  if (quitting) return;
  void restoreWindow({
    canRestore: () => !quitting,
    windowCount: BrowserWindow.getAllWindows().length,
    server,
    createWindow,
    onError: async error => {
      console.error("[desktop] Window restoration failed:", error);
      await dialog.showMessageBox({
        type: "error",
        title: "HttpRunner Harness window could not be restored",
        message: "The local workbench is still running, but its window could not be opened.",
        detail: error.message,
      });
    },
  });
});

app.on("before-quit", event => {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  void (async () => {
    try {
      agentApprovalBroker?.rejectAll();
      if (agentSidecarSupervisor) {
        await agentSidecarSupervisor.close();
        agentSidecarSupervisor = null;
      }
      const result = shutdownWorkbench ? await shutdownWorkbench() : null;
      if (result?.stopped === false) {
        quitting = false;
        await showShutdownDialog({
          type: "warning",
          title: "HttpRunner Harness is still shutting down",
          message: "A managed MCP process has not confirmed that it exited.",
          detail: "The workbench remains available so you can retry shutdown after checking the managed process.",
          buttons: ["Retry shutdown", "Keep app open"],
          defaultId: 0,
          cancelId: 1,
        }).then(({ response }) => {
          if (response === 0) app.quit();
        });
        if (!quitting && !mainWindow && server?.listening) {
          await createWindow(getListeningPort(server));
        }
        return;
      }
      if (!shutdownWorkbench && server?.listening) {
        await new Promise((resolve, reject) => {
          server.close(error => error ? reject(error) : resolve());
          server.closeIdleConnections?.();
          server.closeAllConnections?.();
        });
      }
      app.quit();
    } catch (error) {
      console.error("[desktop] Shutdown failed:", error);
      quitting = false;
      await showShutdownDialog({
        type: "error",
        title: "Shutdown could not be completed",
        message: "HttpRunner Harness is still running.",
        detail: error.message,
        buttons: ["Keep app open"],
      });
      if (!mainWindow && server?.listening) await createWindow(getListeningPort(server));
    }
  })();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
