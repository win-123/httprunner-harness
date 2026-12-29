import { app, BrowserWindow, WebContentsView, dialog, shell, ipcMain, safeStorage, Menu } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { focusWorkbenchWindow, getListeningPort, getWorkbenchWindowOpenDecision, isAllowedReportPreviewNavigation, restoreWindow, waitForListening } from "./startup.mjs";
import { BUILT_IN_RUNTIME_MANIFEST_URL } from "../../../packages/httprunner-runtime/src/trust-anchor.mjs";
import { loadBundledNodeRuntime } from "./bundled-node-runtime.mjs";
import { resolveBundledRuntimeLayout } from "./bundled-runtime-layout.mjs";
import { prepareManagedNodeRuntime } from "./managed-node-runtime.mjs";
import { createManagedToolPathEnvironment, prepareManagedPnpm } from "./managed-pnpm.mjs";
import { createAgentSidecarSupervisor } from "./agent-sidecar-supervisor.mjs";
import { createDshPluginBundleRemover, runDshPluginRemove } from "./dsh-plugin-bundle-removal.mjs";
import { registerAgentIpcHandlers } from "./agent-ipc.mjs";
import { createAgentConfigStore } from "./agent-config-store.mjs";
import { createAgentApprovalBroker } from "./agent-approval-broker.mjs";
import { createEmbeddedBrowserController } from "./embedded-browser-controller.mjs";
import { createProjectTemplate } from "./project-template.mjs";
import { access, appendFile, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";

const here = path.dirname(fileURLToPath(import.meta.url));

async function writeDesktopDiagnostic(kind, details = {}) {
  try {
    const directory = path.join(app.getPath("userData"), "logs");
    await mkdir(directory, { recursive: true });
    const record = {
      timestamp: new Date().toISOString(),
      kind,
      ...details,
    };
    await appendFile(path.join(directory, "desktop-diagnostics.log"), JSON.stringify(record) + "\n", { mode: 0o600 });
  } catch (error) {
    console.error("[desktop] Could not persist diagnostic record:", error);
  }
}
let server;
let mainWindow;
let shutdownWorkbench;
let managedNodeRuntime;
let agentSidecarSupervisor;
let agentConfigStore;
let agentApprovalBroker;
let embeddedBrowserController;
let workbenchModule;
let agentSidecarFactoryOptions;
let agentSidecarStartConfig;
let dshPluginBundleRemover;
let dshBundleRemovalInProgress = false;
let dshBundleRemovalPromise;
let dshBundleRemovalQuitPending = false;
let recentProjectsFile;
let quitting = false;
const desktopSmokeTest = process.argv.includes("--smoke-test");
const hasSingleInstanceLock = app.requestSingleInstanceLock();
let secondInstancePending = false;
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!focusWorkbenchWindow(mainWindow)) secondInstancePending = true;
  });
}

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
  if (dshBundleRemovalInProgress) return { state: "error", message: "DSH Bundle removal is in progress; project switching is temporarily unavailable." };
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

function getDshPluginBundleRemover() {
  if (dshPluginBundleRemover) return dshPluginBundleRemover;
  dshPluginBundleRemover = createDshPluginBundleRemover({
    getSupervisor: () => agentSidecarSupervisor,
    setSupervisor: supervisor => { agentSidecarSupervisor = supervisor; },
    createSupervisor: () => createAgentSidecarSupervisor(agentSidecarFactoryOptions),
    getStartConfig: () => agentSidecarStartConfig,
    runRemove: async (target, config) => {
      if (!agentSidecarFactoryOptions?.sidecarEntrypoint || !managedNodeRuntime?.executable) {
        throw new Error("The managed DSH runtime is unavailable.");
      }
      const sidecarRequire = createRequire(agentSidecarFactoryOptions.sidecarEntrypoint);
      const packageJsonPath = sidecarRequire.resolve("@deepseek-ai/dsh/package.json");
      const packageRoot = path.dirname(packageJsonPath);
      const dshPackage = JSON.parse(await readFile(packageJsonPath, "utf8"));
      if (dshPackage.version !== "0.3.0-rc.4") {
        throw new Error("The bundled DSH CLI version does not match the pinned SDK runtime.");
      }
      const relativeBin = typeof dshPackage.bin === "string" ? dshPackage.bin : dshPackage.bin?.dsh;
      if (typeof relativeBin !== "string" || !relativeBin) throw new Error("The pinned DSH package does not declare its dsh CLI entrypoint.");
      const cliEntrypoint = path.resolve(packageRoot, relativeBin);
      const relativeEntry = path.relative(packageRoot, cliEntrypoint);
      if (!relativeEntry || relativeEntry.startsWith("..") || path.isAbsolute(relativeEntry)) {
        throw new Error("The DSH CLI entrypoint escaped its installed package directory.");
      }
      await access(cliEntrypoint);
      const manifestPath = path.join(config.dshHome, "profiles", "sdk", "package.json");
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      const dependencies = {
        ...(manifest.dependencies || {}),
        ...(manifest.devDependencies || {}),
        ...(manifest.optionalDependencies || {}),
      };
      if (!Object.hasOwn(dependencies, target)) {
        throw new Error("The exact target is not a direct dependency of the SDK Profile.");
      }
      const bundlePackagePath = path.join(config.dshHome, "profiles", "sdk", "node_modules", ...target.split("/"), "package.json");
      const bundlePackage = JSON.parse(await readFile(bundlePackagePath, "utf8"));
      if (typeof bundlePackage.dsh?.bundle?.patch !== "string" || !bundlePackage.dsh.bundle.patch) {
        throw new Error("The exact target does not declare a DSH Bundle patch and cannot be removed through this control.");
      }
      const result = await runDshPluginRemove({
        nodeExecutable: managedNodeRuntime.executable,
        cliEntrypoint,
        target,
        workspace: config.workspace,
        dshHome: config.dshHome,
        env: config.env || {},
      });
      if (result.exitCode === 0) {
        const after = JSON.parse(await readFile(manifestPath, "utf8"));
        const afterDependencies = {
          ...(after.dependencies || {}),
          ...(after.devDependencies || {}),
          ...(after.optionalDependencies || {}),
        };
        const stillSelected = Array.isArray(after.dsh?.profile?.bundles)
          && after.dsh.profile.bundles.includes(target);
        if (Object.hasOwn(afterDependencies, target) || stillSelected) {
          return {
            ...result,
            exitCode: 1,
            stderr: (result.stderr || "") + "\nDSH CLI exited successfully, but the SDK Profile manifest still references the target Bundle.",
          };
        }
      }
      return result;
    },
  });
  return dshPluginBundleRemover;
}

async function confirmAndRemoveDshBundle(target) {
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error("No trusted workbench window is available.");
  const confirmation = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    title: "停止 Profile 并移除 DSH Bundle",
    message: "此操作会暂时停止 AI Test Agent 的 DSH SDK Profile，移除指定 Bundle，然后重新启动 Profile。",
    detail: "当前 Agent 会话会中断。将使用应用内托管的 DSH CLI 和 pnpm，不会调用系统 Shell。目标： " + target,
    buttons: ["停止并移除", "取消"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (confirmation.response !== 0) return { application: "cancelled", target };
  if (dshBundleRemovalInProgress) throw new Error("A DSH Bundle removal is already in progress.");
  dshBundleRemovalInProgress = true;
  agentApprovalBroker?.rejectAll();
  dshBundleRemovalPromise = getDshPluginBundleRemover().remove(target);
  try { return await dshBundleRemovalPromise; }
  finally {
    dshBundleRemovalInProgress = false;
    dshBundleRemovalPromise = undefined;
  }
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
          click: () => {
            if (!mainWindow || mainWindow.isDestroyed()) return;
            mainWindow.show();
            mainWindow.focus();
            void mainWindow.webContents.executeJavaScript(
              'document.querySelector(\'.workspace-tab[aria-controls="workspace-panel-browser"]\')?.click()'
            ).catch(error => console.error("[desktop] Could not activate embedded browser tab:", error));
          },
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
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  mainWindow = window;
  const rendererErrors = [];
  // Keep packaged-renderer failures in the user's application data directory.
  // This captures ReferenceErrors (including "workbench is not defined") with
  // their source file and line, rather than relying on a visible DevTools console.
  window.webContents.on("console-message", (event, detailsOrLevel, legacyMessage, legacyLine, legacySource) => {
    // Electron's deprecated callback can still deliver (event, level, message,
    // line, sourceId), including on Electron 38. The replacement callback
    // delivers a details object; some builds also expose fields on event.
    // Normalize every supported shape so a failed module import is not hidden
    // behind an empty renderer diagnostic list.
    const details = detailsOrLevel && typeof detailsOrLevel === "object"
      ? detailsOrLevel
      : Number.isInteger(detailsOrLevel)
        ? { level: detailsOrLevel, message: legacyMessage, lineNumber: legacyLine, sourceId: legacySource }
        : event;
    // Chromium console levels: 0=verbose, 1=info, 2=warning, 3=error.
    if (!details || !Number.isInteger(details.level) || details.level < 2) return;
    const diagnostic = {
      level: details.level,
      severity: details.level >= 3 ? "error" : "warning",
      message: String(details.message || "").slice(0, 12000),
      source: String(details.sourceId || "").slice(0, 2000),
      line: Number.isInteger(details.lineNumber) ? details.lineNumber : null,
    };
    rendererErrors.push(diagnostic);
    void writeDesktopDiagnostic("renderer-console-message", diagnostic);
  });
  window.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    void writeDesktopDiagnostic("renderer-load-failed", {
      errorCode,
      errorDescription: String(errorDescription || "").slice(0, 2000),
      url: String(validatedURL || "").slice(0, 2000),
      isMainFrame: Boolean(isMainFrame),
    });
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    void writeDesktopDiagnostic("renderer-process-gone", {
      reason: details?.reason || "unknown",
      exitCode: Number.isInteger(details?.exitCode) ? details.exitCode : null,
    });
  });
  embeddedBrowserController?.attach(window);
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
    if (!desktopSmokeTest && !window.isDestroyed()) window.show();
  });
  window.on("closed", () => {
    embeddedBrowserController?.detach(window);
    agentApprovalBroker?.rejectAll();
    if (mainWindow === window) mainWindow = null;
  });
  try {
    await window.loadURL(`http://127.0.0.1:${port}/`);
    if (secondInstancePending && focusWorkbenchWindow(window)) secondInstancePending = false;
    if (desktopSmokeTest) {
      // Module scripts and their imports can finish just after the document load
      // event. Wait for the workbench's actual navigation to be constructed,
      // rather than taking a single snapshot that can report a false failure.
      const page = await window.webContents.executeJavaScript(`(async () => {
        const startedAt = Date.now();
        const snapshot = () => ({
          readyState: document.readyState,
          title: document.title,
          rail: Boolean(document.querySelector(".workbench-rail")),
          tabCount: document.querySelectorAll(".workspace-tab").length,
          panelCount: document.querySelectorAll(".workspace-panel").length,
          browserPanel: Boolean(document.querySelector("#workspace-panel-browser")),
          workflowGuide: Boolean(document.querySelector("#workflowGuide"))
        });
        let result = snapshot();
        while (Date.now() - startedAt < 10000) {
          if (result.tabCount >= 8 && result.panelCount >= 8) break;
          await new Promise(resolve => setTimeout(resolve, 100));
          result = snapshot();
        }
        return { ...result, waitedMs: Date.now() - startedAt };
      })()`);
      const fatalRendererErrors = rendererErrors.filter(item =>
        item.severity === "error"
        || /workbench is not defined|Uncaught (ReferenceError|TypeError|SyntaxError)/i.test(item.message));
      if (page.readyState !== "complete" || !page.rail || page.tabCount < 8
        || page.panelCount < 8 || !page.browserPanel || !page.workflowGuide || fatalRendererErrors.length) {
        throw new Error("Packaged desktop smoke test failed: " + JSON.stringify({
          page,
          rendererMessages: rendererErrors.slice(-30),
          fatalRendererErrors,
        }));
      }
      const browserSmoke = await window.webContents.executeJavaScript(`(async () => {
        const api = window.httprunnerBrowser;
        if (!api) throw new Error("Embedded browser preload API is unavailable.");
        const browserTab = document.querySelector('.workspace-tab[aria-controls="workspace-panel-browser"]');
        if (!browserTab) throw new Error("Embedded browser workspace tab is unavailable.");
        browserTab.click();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const target = "http://127.0.0.1:${port}/";
        await api.navigate(target);
        let state = await api.getState();
        const startedAt = Date.now();
        while (state.status !== "ready" && Date.now() - startedAt < 10000) {
          await new Promise(resolve => setTimeout(resolve, 100));
          state = await api.getState();
        }
        if (state.status !== "ready" || state.url !== target) {
          throw new Error("Embedded browser local navigation failed: " + JSON.stringify(state));
        }
        const firstTabId = state.activeTabId;
        const blank = await api.openTab();
        if (blank.tabs.length !== 2 || blank.activeTabId === firstTabId || blank.url !== "") {
          throw new Error("Embedded browser new-tab lifecycle failed: " + JSON.stringify(blank));
        }
        const restored = await api.activateTab(firstTabId);
        if (restored.activeTabId !== firstTabId || restored.url !== target) {
          throw new Error("Embedded browser tab restoration failed: " + JSON.stringify(restored));
        }
        const closed = await api.closeTab(blank.activeTabId);
        if (closed.tabs.length !== 1 || closed.activeTabId !== firstTabId || closed.url !== target) {
          throw new Error("Embedded browser tab close failed: " + JSON.stringify(closed));
        }
        return { status: "passed", url: state.url, tabCountAfterClose: closed.tabs.length };
      })()`);
      console.info("[desktop-smoke-test] Embedded browser navigation and tab lifecycle passed:", JSON.stringify(browserSmoke));
      console.info("[desktop-smoke-test] Packaged workbench rendered successfully:", JSON.stringify(page));
      app.quit();
    }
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

if (hasSingleInstanceLock) app.whenReady().then(async () => {
  try {
    app.setAppUserModelId("com.httprunner.harness");
    installApplicationMenu();
    process.env.HTTPRUNNER_HARNESS_DATA_DIR = app.getPath("userData");
    recentProjectsFile = path.join(app.getPath("userData"), "recent-projects.json");
    agentConfigStore = createAgentConfigStore({ safeStorage, filePath: path.join(app.getPath("userData"), "agent-config.enc") });
    embeddedBrowserController = createEmbeddedBrowserController({
      ipcMain,
      WebContentsView,
      dialog,
      getWindow: () => mainWindow,
    });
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
    ipcMain.handle("httprunner-project:input-file:choose", async event => {
      if (!isTrustedProjectSender(event.sender)) throw new Error("Untrusted project input file dialog request.");
      const workspace = await workbenchModule.getWorkspace();
      const result = await dialog.showOpenDialog(mainWindow, {
        title: "选择格式转换输入文件",
        defaultPath: workspace,
        properties: ["openFile"],
        filters: [
          { name: "支持的测试文件", extensions: ["har", "json", "yaml", "yml", "txt", "curl"] },
          { name: "HAR 文件", extensions: ["har"] },
          { name: "Postman / JSON 文件", extensions: ["json"] },
          { name: "HttpRunner YAML 文件", extensions: ["yaml", "yml"] },
          { name: "cURL 文件", extensions: ["txt", "curl"] },
          { name: "所有文件", extensions: ["*"] },
        ],
      });
      if (result.canceled || !result.filePaths[0]) return { canceled: true };
      const selected = await realpath(result.filePaths[0]);
      const relative = path.relative(workspace, selected);
      if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
        throw new Error("请选择当前项目目录内的文件；项目外文件不能直接用于格式转换。");
      }
      const info = await stat(selected);
      if (!info.isFile()) throw new Error("请选择文件，而不是目录。");
      return { canceled: false, inputPath: relative.split(path.sep).join("/"), extension: path.extname(selected).slice(1).toLowerCase() };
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
      removeBundle: target => confirmAndRemoveDshBundle(target),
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
      const bundledLayout = resolveBundledRuntimeLayout(process.platform, process.arch);
      process.env.HTTPRUNNER_BUNDLED_PYTHON_DIR = path.join(process.resourcesPath, "managed-python", bundledLayout.pythonArch);
      process.env.HTTPRUNNER_BUNDLED_PYTHON_TARGET = bundledLayout.pythonTarget;
      process.env.HTTPRUNNER_BUNDLED_PYTHON_WHEELHOUSE = path.join(process.resourcesPath, "python-wheelhouse", bundledLayout.pythonWheelhouseTarget);
      process.env.HTTPRUNNER_BUNDLED_HTTPRUNNER_DIR = path.join(process.resourcesPath, "managed-httprunner", bundledLayout.httpRunnerArch);
      // HttpRunner's embedded metadata must be checked against the actual binary
      // architecture (x64 under Windows ARM64 emulation), not Electron's host arch.
      process.env.HTTPRUNNER_BUNDLED_HTTPRUNNER_ARCH = bundledLayout.httpRunnerArch;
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
        let managedPnpm = null;
        try {
          managedPnpm = await prepareManagedPnpm({
            nodeExecutable: managedNodeRuntime.executable,
            appDataDir: app.getPath("userData"),
            timeoutMs: 60_000,
          });
          console.info("[desktop] Managed pnpm", managedPnpm.version, "is ready for DSH profile plugins.");
        } catch (pnpmError) {
          console.warn("[desktop] Managed pnpm bootstrap is unavailable; DSH plugin package installation may be unavailable:", pnpmError.message);
        }
        const managedToolPath = createManagedToolPathEnvironment(process.env, [
          managedPnpm?.binDirectory,
          path.dirname(managedNodeRuntime.executable),
        ].filter(Boolean));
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
          env: {
            ...managedToolPath,
            ...(savedAgentConfig?.apiKey ? { DEEPSEEK_API_KEY: savedAgentConfig.apiKey } : {}),
          },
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
    if (desktopSmokeTest) {
      console.error("[desktop-smoke-test] Packaged application startup failed:", error);
      app.exit(1);
      return;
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
  if (dshBundleRemovalInProgress && dshBundleRemovalPromise) {
    event.preventDefault();
    if (!dshBundleRemovalQuitPending) {
      dshBundleRemovalQuitPending = true;
      void dshBundleRemovalPromise.finally(() => {
        dshBundleRemovalQuitPending = false;
        app.quit();
      }).catch(() => {});
    }
    return;
  }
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



}
