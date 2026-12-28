import { normalizeBrowserAddress } from "./browser-navigation.mjs";

const CHANNEL = "httprunner-browser";
const SESSION_PARTITION = "persist:httprunner-harness-browser";

function isWebUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function safeBounds(value, [contentWidth, contentHeight]) {
  if (!value || typeof value !== "object") throw new TypeError("浏览器视图边界无效。");
  const finite = key => Number.isFinite(value[key]) ? Math.round(value[key]) : 0;
  const x = Math.max(0, Math.min(contentWidth, finite("x")));
  const y = Math.max(0, Math.min(contentHeight, finite("y")));
  const width = Math.max(0, Math.min(contentWidth - x, finite("width")));
  const height = Math.max(0, Math.min(contentHeight - y, finite("height")));
  return { x, y, width, height };
}

export function createEmbeddedBrowserController({ ipcMain, WebContentsView, getWindow, dialog }) {
  if (!ipcMain || !WebContentsView || typeof getWindow !== "function") {
    throw new TypeError("Embedded browser dependencies are required.");
  }

  const tabs = new Map();
  let ownerWindow = null;
  let activeTabId = null;
  let nextTabNumber = 1;
  let bounds = { x: 0, y: 0, width: 0, height: 0 };
  let visible = false;
  const configuredSessions = new WeakSet();

  function configureSession(browserSession) {
    if (!browserSession || configuredSessions.has(browserSession)) return;
    configuredSessions.add(browserSession);
    // Browser permissions stay denied unless a future, explicit in-app consent flow is implemented.
    browserSession.setPermissionRequestHandler?.((_contents, _permission, callback) => callback(false));
    browserSession.setPermissionCheckHandler?.(() => false);
    browserSession.on?.("will-download", async (_event, item) => {
      try {
        item.pause();
        if (!dialog?.showSaveDialog || !ownerWindow || ownerWindow.isDestroyed()) {
          item.cancel();
          return;
        }
        const suggestedName = String(item.getFilename?.() || "download").replace(/[\\/]/g, "_").replace(/[\u0000-\u001f\u007f]/g, "_").slice(0, 180) || "download";
        const choice = await dialog.showSaveDialog(ownerWindow, { defaultPath: suggestedName, title: "保存下载文件" });
        if (choice?.canceled || !choice?.filePath) {
          item.cancel();
          return;
        }
        item.setSavePath(choice.filePath);
        item.resume();
      } catch {
        try { item.cancel(); } catch {}
      }
    });
  }

  function requireTrustedWindow(event) {
    const window = getWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) {
      throw new Error("Untrusted embedded browser request.");
    }
    return window;
  }

  function activeTab() {
    return activeTabId ? tabs.get(activeTabId) || null : null;
  }

  function snapshot() {
    const items = [...tabs.values()].map(tab => ({
      id: tab.id,
      url: tab.url,
      title: tab.title,
      status: tab.status,
      canGoBack: tab.canGoBack,
      canGoForward: tab.canGoForward,
      error: tab.error,
      label: tab.title || (tab.url ? new URL(tab.url).hostname : "新标签页"),
    }));
    const current = activeTab();
    return {
      tabs: items,
      activeTabId,
      url: current?.url || "",
      title: current?.title || "",
      status: current?.status || "idle",
      canGoBack: current?.canGoBack || false,
      canGoForward: current?.canGoForward || false,
      error: current?.error || "",
    };
  }

  function publish() {
    const state = snapshot();
    if (ownerWindow && !ownerWindow.isDestroyed() && !ownerWindow.webContents.isDestroyed()) {
      ownerWindow.webContents.send(CHANNEL + ":state", state);
    }
    return state;
  }

  function syncHistory(tab = activeTab()) {
    if (!tab?.view || tab.view.webContents.isDestroyed()) {
      if (tab) {
        tab.canGoBack = false;
        tab.canGoForward = false;
      }
      return;
    }
    tab.canGoBack = tab.view.webContents.canGoBack();
    tab.canGoForward = tab.view.webContents.canGoForward();
  }

  function applyVisibility() {
    for (const tab of tabs.values()) {
      if (!tab.view || tab.view.webContents.isDestroyed()) continue;
      const active = tab.id === activeTabId && visible && bounds.width > 0 && bounds.height > 0;
      tab.view.setBounds(active ? bounds : { x: 0, y: 0, width: 0, height: 0 });
      tab.view.setVisible(active);
    }
  }

  function createTab() {
    const id = "browser-tab-" + nextTabNumber++;
    const tab = {
      id,
      view: null,
      url: "",
      title: "",
      status: "idle",
      canGoBack: false,
      canGoForward: false,
      error: "",
    };
    tabs.set(id, tab);
    return tab;
  }

  function ensureView(window, tab) {
    ownerWindow = window;
    if (tab.view && !tab.view.webContents.isDestroyed()) return tab.view;
    const view = new WebContentsView({
      webPreferences: {
        partition: SESSION_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
      },
    });
    tab.view = view;
    configureSession(view.webContents.session);
    window.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    view.setVisible(false);
    view.webContents.setWindowOpenHandler(({ url }) => {
      // Route ordinary web popups into a fresh isolated workbench tab instead
      // of allowing Chromium to create an unmanaged BrowserWindow.
      if (isWebUrl(url) && ownerWindow && !ownerWindow.isDestroyed()) {
        const popupTab = createTab();
        activeTabId = popupTab.id;
        const popupView = ensureView(ownerWindow, popupTab);
        popupTab.url = url;
        popupTab.status = "loading";
        popupTab.error = "";
        applyVisibility();
        publish();
        void popupView.webContents.loadURL(url).catch(error => {
          popupTab.status = "error";
          popupTab.error = error.message;
          publish();
        });
      }
      return { action: "deny" };
    });
    view.webContents.on("will-navigate", (event, url) => {
      if (!isWebUrl(url)) event.preventDefault();
    });
    view.webContents.on("will-redirect", (event, url) => {
      if (!isWebUrl(url)) event.preventDefault();
    });
    view.webContents.on("did-start-loading", () => {
      tab.status = "loading";
      tab.error = "";
      publish();
    });
    view.webContents.on("did-stop-loading", () => {
      tab.status = "ready";
      tab.url = view.webContents.getURL();
      syncHistory(tab);
      publish();
    });
    view.webContents.on("did-navigate", (_event, url) => {
      tab.url = url;
      tab.status = "ready";
      tab.error = "";
      syncHistory(tab);
      publish();
    });
    view.webContents.on("did-navigate-in-page", (_event, url) => {
      tab.url = url;
      syncHistory(tab);
      publish();
    });
    view.webContents.on("page-title-updated", (_event, title) => {
      tab.title = title;
      publish();
    });
    view.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
      if (errorCode === -3) return;
      tab.status = "error";
      tab.error = errorDescription;
      tab.url = validatedURL || tab.url;
      publish();
    });
    view.webContents.on("render-process-gone", (_event, details) => {
      tab.status = "crashed";
      tab.error = details?.reason || "网页进程已退出。";
      publish();
    });
    applyVisibility();
    return view;
  }

  function updateBounds(event, value) {
    const window = requireTrustedWindow(event);
    bounds = safeBounds(value, window.getContentSize());
    visible = bounds.width > 0 && bounds.height > 0 && value.visible !== false;
    if (!activeTab() && visible) {
      const tab = createTab();
      activeTabId = tab.id;
    }
    if (visible && activeTab()) ensureView(window, activeTab());
    applyVisibility();
    return { bounds, visible, state: publish() };
  }

  async function navigate(event, address) {
    const window = requireTrustedWindow(event);
    const target = normalizeBrowserAddress(address);
    if (!activeTab()) {
      const tab = createTab();
      activeTabId = tab.id;
    }
    const tab = activeTab();
    const browserView = ensureView(window, tab);
    tab.status = "loading";
    tab.error = "";
    tab.url = target;
    publish();
    await browserView.webContents.loadURL(target);
    return publish();
  }

  ipcMain.handle(CHANNEL + ":navigate", navigate);
  ipcMain.handle(CHANNEL + ":open-tab", async (event, address = "") => {
    const window = requireTrustedWindow(event);
    const tab = createTab();
    activeTabId = tab.id;
    if (typeof address === "string" && address.trim()) {
      await navigate(event, address);
    } else {
      applyVisibility();
      publish();
    }
    return snapshot();
  });
  ipcMain.handle(CHANNEL + ":activate-tab", (event, id) => {
    requireTrustedWindow(event);
    if (typeof id !== "string" || !tabs.has(id)) throw new Error("所选浏览器标签页不存在。");
    activeTabId = id;
    if (visible) ensureView(getWindow(), activeTab());
    applyVisibility();
    syncHistory();
    return publish();
  });
  ipcMain.handle(CHANNEL + ":close-tab", (event, id = activeTabId) => {
    const window = requireTrustedWindow(event);
    if (typeof id !== "string" || !tabs.has(id)) throw new Error("所选浏览器标签页不存在。");
    const tab = tabs.get(id);
    if (tab.view) {
      try { window.contentView.removeChildView(tab.view); } catch {}
      try { tab.view.webContents.close(); } catch {}
    }
    tabs.delete(id);
    if (activeTabId === id) activeTabId = [...tabs.keys()].at(-1) || null;
    if (!activeTab()) {
      const replacement = createTab();
      activeTabId = replacement.id;
    }
    if (visible && activeTab()) ensureView(window, activeTab());
    applyVisibility();
    return publish();
  });
  ipcMain.handle(CHANNEL + ":back", event => {
    requireTrustedWindow(event);
    const tab = activeTab();
    if (tab?.view && tab.view.webContents.canGoBack()) tab.view.webContents.goBack();
    syncHistory(tab);
    return publish();
  });
  ipcMain.handle(CHANNEL + ":forward", event => {
    requireTrustedWindow(event);
    const tab = activeTab();
    if (tab?.view && tab.view.webContents.canGoForward()) tab.view.webContents.goForward();
    syncHistory(tab);
    return publish();
  });
  ipcMain.handle(CHANNEL + ":reload", event => {
    requireTrustedWindow(event);
    const tab = activeTab();
    if (tab?.view && !tab.view.webContents.isDestroyed()) tab.view.webContents.reload();
    return publish();
  });
  ipcMain.handle(CHANNEL + ":stop", event => {
    requireTrustedWindow(event);
    const tab = activeTab();
    if (tab?.view && !tab.view.webContents.isDestroyed()) tab.view.webContents.stop();
    if (tab) tab.status = "stopped";
    return publish();
  });
  ipcMain.handle(CHANNEL + ":state", event => {
    requireTrustedWindow(event);
    syncHistory();
    return snapshot();
  });
  ipcMain.handle(CHANNEL + ":page-summary", async event => {
    requireTrustedWindow(event);
    const tab = activeTab();
    if (!tab?.view || tab.view.webContents.isDestroyed() || !isWebUrl(tab.view.webContents.getURL())) {
      throw new Error("请先在内置浏览器中打开一个网页。");
    }
    const page = await tab.view.webContents.executeJavaScript(`(() => {
      const clean = value => String(value || "").replace(/[\\u0000-\\u001f\\u007f]/g, " ").replace(/\\s+/g, " ").trim();
      const description = document.querySelector('meta[name="description"]')?.content || "";
      const pageCopy = document.body?.cloneNode(true);
      pageCopy?.querySelectorAll("input, textarea, select, option, button, script, style, noscript, [contenteditable]").forEach(node => node.remove());
      const visibleText = pageCopy?.innerText || "";
      return {
        title: clean(document.title).slice(0, 300),
        description: clean(description).slice(0, 1000),
        text: clean(visibleText).slice(0, 6000)
      };
    })()`, true);
    return {
      url: tab.view.webContents.getURL(),
      title: page.title,
      description: page.description,
      text: page.text,
    };
  });
  ipcMain.handle(CHANNEL + ":bounds", (event, value) => updateBounds(event, value));

  function attach(window) {
    if (!window || window.isDestroyed()) throw new Error("A live workbench window is required.");
    ownerWindow = window;
    if (!activeTab()) {
      const tab = createTab();
      activeTabId = tab.id;
    }
    publish();
  }

  function detach(window) {
    if (ownerWindow !== window) return;
    visible = false;
    for (const tab of tabs.values()) {
      if (!tab.view) continue;
      try { tab.view.setVisible(false); } catch {}
      try { window.contentView.removeChildView(tab.view); } catch {}
      try { tab.view.webContents.close(); } catch {}
    }
    tabs.clear();
    activeTabId = null;
    ownerWindow = null;
    bounds = { x: 0, y: 0, width: 0, height: 0 };
    publish();
  }

  return Object.freeze({ attach, detach });
}
