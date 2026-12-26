import { normalizeBrowserAddress } from "./browser-navigation.mjs";

const CHANNEL = "httprunner-browser";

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

export function createEmbeddedBrowserController({ ipcMain, WebContentsView, getWindow }) {
  if (!ipcMain || !WebContentsView || typeof getWindow !== "function") {
    throw new TypeError("Embedded browser dependencies are required.");
  }

  let view = null;
  let ownerWindow = null;
  let bounds = { x: 0, y: 0, width: 0, height: 0 };
  let visible = false;
  let state = {
    url: "",
    title: "",
    status: "idle",
    canGoBack: false,
    canGoForward: false,
    error: "",
  };

  function requireTrustedWindow(event) {
    const window = getWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) {
      throw new Error("Untrusted embedded browser request.");
    }
    return window;
  }

  function publish(patch = {}) {
    state = { ...state, ...patch };
    if (ownerWindow && !ownerWindow.isDestroyed() && !ownerWindow.webContents.isDestroyed()) {
      ownerWindow.webContents.send(CHANNEL + ":state", state);
    }
    return state;
  }

  function syncHistory() {
    if (!view || view.webContents.isDestroyed()) {
      publish({ canGoBack: false, canGoForward: false });
      return;
    }
    publish({
      canGoBack: view.webContents.canGoBack(),
      canGoForward: view.webContents.canGoForward(),
    });
  }

  function ensureView(window) {
    if (view && !view.webContents.isDestroyed()) return view;
    ownerWindow = window;
    view = new WebContentsView({
      webPreferences: {
        partition: "persist:httprunner-harness-browser",
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
      },
    });
    window.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    view.setVisible(false);
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    view.webContents.on("will-navigate", (event, url) => {
      if (!isWebUrl(url)) event.preventDefault();
    });
    view.webContents.on("will-redirect", (event, url) => {
      if (!isWebUrl(url)) event.preventDefault();
    });
    view.webContents.on("did-start-loading", () => publish({ status: "loading", error: "" }));
    view.webContents.on("did-stop-loading", () => {
      publish({ status: "ready", url: view.webContents.getURL() });
      syncHistory();
    });
    view.webContents.on("did-navigate", (_event, url) => {
      publish({ url, status: "ready", error: "" });
      syncHistory();
    });
    view.webContents.on("did-navigate-in-page", (_event, url) => {
      publish({ url });
      syncHistory();
    });
    view.webContents.on("page-title-updated", (_event, title) => publish({ title }));
    view.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
      if (errorCode === -3) return;
      publish({ status: "error", error: errorDescription, url: validatedURL || state.url });
    });
    view.webContents.on("render-process-gone", (_event, details) => {
      publish({ status: "crashed", error: details?.reason || "网页进程已退出。" });
    });
    return view;
  }

  function updateBounds(event, value) {
    const window = requireTrustedWindow(event);
    bounds = safeBounds(value, window.getContentSize());
    visible = bounds.width > 0 && bounds.height > 0 && value.visible !== false;
    // Do not create a Chromium guest just to measure an inactive/hidden tab.
    if (!view && !visible) {
      ownerWindow = window;
      return { bounds, visible };
    }
    const browserView = ensureView(window);
    browserView.setBounds(bounds);
    browserView.setVisible(visible);
    return { bounds, visible };
  }

  ipcMain.handle(CHANNEL + ":navigate", async (event, address) => {
    const window = requireTrustedWindow(event);
    const target = normalizeBrowserAddress(address);
    const browserView = ensureView(window);
    publish({ status: "loading", error: "", url: target });
    await browserView.webContents.loadURL(target);
    return state;
  });
  ipcMain.handle(CHANNEL + ":back", event => {
    requireTrustedWindow(event);
    if (view && view.webContents.canGoBack()) view.webContents.goBack();
    return syncHistory();
  });
  ipcMain.handle(CHANNEL + ":forward", event => {
    requireTrustedWindow(event);
    if (view && view.webContents.canGoForward()) view.webContents.goForward();
    return syncHistory();
  });
  ipcMain.handle(CHANNEL + ":reload", event => {
    requireTrustedWindow(event);
    if (view && !view.webContents.isDestroyed()) view.webContents.reload();
    return state;
  });
  ipcMain.handle(CHANNEL + ":stop", event => {
    requireTrustedWindow(event);
    if (view && !view.webContents.isDestroyed()) view.webContents.stop();
    return publish({ status: "stopped" });
  });
  ipcMain.handle(CHANNEL + ":state", event => {
    requireTrustedWindow(event);
    syncHistory();
    return state;
  });
  ipcMain.handle(CHANNEL + ":page-summary", async event => {
    requireTrustedWindow(event);
    if (!view || view.webContents.isDestroyed() || !isWebUrl(view.webContents.getURL())) {
      throw new Error("请先在内置浏览器中打开一个网页。");
    }
    const page = await view.webContents.executeJavaScript(`(() => {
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
      url: view.webContents.getURL(),
      title: page.title,
      description: page.description,
      text: page.text
    };
  });
  ipcMain.handle(CHANNEL + ":bounds", (event, value) => updateBounds(event, value));

  function attach(window) {
    if (!window || window.isDestroyed()) throw new Error("A live workbench window is required.");
    ownerWindow = window;
  }

  function detach(window) {
    if (ownerWindow !== window) return;
    visible = false;
    if (view) {
      try { view.setVisible(false); } catch {}
      try { window.contentView.removeChildView(view); } catch {}
      try { view.webContents.close(); } catch {}
    }
    view = null;
    ownerWindow = null;
    bounds = { x: 0, y: 0, width: 0, height: 0 };
    publish({ status: "idle", url: "", title: "", canGoBack: false, canGoForward: false, error: "" });
  }

  return Object.freeze({ attach, detach });
}
