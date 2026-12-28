import test from "node:test";
import assert from "node:assert/strict";
import { createEmbeddedBrowserController } from "./embedded-browser-controller.mjs";

function createHarness() {
  const handlers = new Map();
  const events = new Map();
  const sent = [];
  const addedViews = [];
  const sessionHandlers = new Map();
  const session = {
    setPermissionRequestHandler: handler => sessionHandlers.set("permission-request", handler),
    setPermissionCheckHandler: handler => sessionHandlers.set("permission-check", handler),
    on: (name, handler) => sessionHandlers.set(name, handler),
  };
  const dialogCalls = [];
  const dialog = { showSaveDialog: async (...args) => { dialogCalls.push(args); return { canceled: false, filePath: "/tmp/approved-download.pdf" }; } };
  const guest = {
    isDestroyed: () => false,
    canGoBack: () => true,
    canGoForward: () => false,
    getURL: () => "https://example.com/",
    session,
    setWindowOpenHandler: handler => { guest.windowOpenHandler = handler; },
    on: (name, listener) => events.set(name, listener),
    loadURL: async url => { guest.url = url; },
    executeJavaScript: async source => {
      guest.executedSummaryScript = source;
      return { title: "Example", description: "Test page", text: "Visible page text" };
    },
    goBack: () => { guest.wentBack = true; },
    goForward: () => { guest.wentForward = true; },
    reload: () => { guest.reloaded = true; },
    stop: () => { guest.stopped = true; },
    close: () => { guest.closed = true; },
  };
  class FakeWebContentsView {
    constructor(options) { this.options = options; this.webContents = guest; }
    setBounds(value) { this.bounds = value; }
    setVisible(value) { this.visible = value; }
  }
  const window = {
    isDestroyed: () => false,
    webContents: { isDestroyed: () => false, send: (...args) => sent.push(args) },
    contentView: {
      addChildView: view => { window.added = view; addedViews.push(view); },
      removeChildView: view => { window.removed = view; },
    },
    getContentSize: () => [1000, 800],
  };
  const ipcMain = { handle: (name, handler) => handlers.set(name, handler) };
  const controller = createEmbeddedBrowserController({
    ipcMain,
    WebContentsView: FakeWebContentsView,
    getWindow: () => window,
    dialog,
  });
  const invoke = (name, ...args) => handlers.get("httprunner-browser:" + name)({ sender: window.webContents }, ...args);
  return { controller, handlers, invoke, guest, window, sent, addedViews, sessionHandlers, dialog, dialogCalls };
}

test("embedded browser creates its Chromium guest only when its tab becomes visible", async () => {
  const h = createHarness();
  h.controller.attach(h.window);
  await h.invoke("bounds", { x: 0, y: 0, width: 0, height: 0, visible: false });
  assert.equal(h.window.added, undefined);
  await h.invoke("bounds", { x: 20, y: 30, width: 600, height: 400, visible: true });
  assert.ok(h.window.added);
  assert.equal(h.window.added.visible, true);
  h.controller.detach(h.window);
});

test("embedded browser creates an isolated persistent WebContentsView", async () => {
  const h = createHarness();
  await h.invoke("navigate", "example.com");
  assert.equal(h.window.added.options.webPreferences.partition, "persist:httprunner-harness-browser");
  assert.equal(h.window.added.options.webPreferences.nodeIntegration, false);
  assert.equal(h.window.added.options.webPreferences.contextIsolation, true);
  assert.equal(h.window.added.options.webPreferences.sandbox, true);
  assert.equal(h.guest.url, "https://example.com/");
});

test("browser page summary is an explicit trusted IPC read of bounded visible page text", async () => {
  const h = createHarness();
  await h.invoke("navigate", "https://example.com");
  const summary = await h.invoke("page-summary");
  assert.deepEqual(summary, {
    url: "https://example.com/",
    title: "Example",
    description: "Test page",
    text: "Visible page text",
  });
  assert.match(h.guest.executedSummaryScript, /document\.body\?\.cloneNode\(true\)/);
  assert.match(h.guest.executedSummaryScript, /input, textarea, select, option, button/);
  assert.match(h.guest.executedSummaryScript, /slice\(0, 6000\)/);
  const handler = h.handlers.get("httprunner-browser:page-summary");
  await assert.rejects(handler({ sender: {} }), /Untrusted/);
});

test("embedded browser rejects unsafe protocols and untrusted IPC senders", async () => {
  const h = createHarness();
  await assert.rejects(h.invoke("navigate", "file:///etc/passwd"), /仅允许访问 HTTP\/HTTPS/);
  const handler = h.handlers.get("httprunner-browser:navigate");
  await assert.rejects(handler({ sender: {} }, "https://example.com"), /Untrusted/);
});

test("embedded browser clamps native view bounds to the workbench content area", async () => {
  const h = createHarness();
  const result = await h.invoke("bounds", { x: -10, y: 40, width: 2000, height: 1000, visible: true });
  assert.deepEqual(result.bounds, { x: 0, y: 40, width: 1000, height: 760 });
  assert.equal(h.window.added.visible, true);
});

test("embedded browser exposes navigation state and destroys the guest on detach", async () => {
  const h = createHarness();
  await h.invoke("navigate", "https://example.com");
  await h.invoke("back");
  await h.invoke("reload");
  await h.invoke("stop");
  assert.equal(h.guest.wentBack, true);
  assert.equal(h.guest.reloaded, true);
  assert.equal(h.guest.stopped, true);
  h.controller.detach(h.window);
  assert.equal(h.window.removed !== undefined, true);
  assert.equal(h.guest.closed, true);
});

test("embedded browser supports independent tab navigation with a shared persistent login session", async () => {
  const h = createHarness();
  h.controller.attach(h.window);
  const first = await h.invoke("state");
  const firstId = first.activeTabId;
  await h.invoke("navigate", "https://example.com/one");
  const second = await h.invoke("open-tab", "https://example.org/two");
  assert.equal(second.tabs.length, 2);
  assert.notEqual(second.activeTabId, firstId);
  assert.equal(h.addedViews.length, 2);
  assert.equal(h.addedViews[0].options.webPreferences.partition, "persist:httprunner-harness-browser");
  assert.equal(h.addedViews[1].options.webPreferences.partition, "persist:httprunner-harness-browser");
  const restored = await h.invoke("activate-tab", firstId);
  assert.equal(restored.activeTabId, firstId);
  assert.equal(restored.url, "https://example.com/one");
  const closed = await h.invoke("close-tab", firstId);
  assert.equal(closed.tabs.length, 1);
  assert.equal(closed.activeTabId, second.activeTabId);
  h.controller.detach(h.window);
});

test("closing the final browser tab leaves a usable blank tab", async () => {
  const h = createHarness();
  h.controller.attach(h.window);
  const state = await h.invoke("state");
  const closed = await h.invoke("close-tab", state.activeTabId);
  assert.equal(closed.tabs.length, 1);
  assert.notEqual(closed.activeTabId, state.activeTabId);
  assert.equal(closed.status, "idle");
});

test("web popups open as isolated workbench tabs and unsafe popup protocols stay blocked", async () => {
  const h = createHarness();
  await h.invoke("navigate", "https://example.com/start");
  const before = await h.invoke("state");
  const decision = h.guest.windowOpenHandler({ url: "https://example.org/popup", frameName: "_blank" });
  assert.deepEqual(decision, { action: "deny" });
  await Promise.resolve();
  const after = await h.invoke("state");
  assert.equal(after.tabs.length, before.tabs.length + 1);
  assert.notEqual(after.activeTabId, before.activeTabId);
  assert.equal(after.url, "https://example.org/popup");
  assert.equal(h.guest.url, "https://example.org/popup");
  const unsafe = h.guest.windowOpenHandler({ url: "file:///etc/passwd" });
  assert.deepEqual(unsafe, { action: "deny" });
  const finalState = await h.invoke("state");
  assert.equal(finalState.tabs.length, after.tabs.length);
  h.controller.detach(h.window);
});

test("embedded browser denies device permissions and asks before saving downloads", async () => {
  const h = createHarness();
  await h.invoke("navigate", "https://example.com");
  const requestPermission = h.sessionHandlers.get("permission-request");
  let permissionGranted;
  requestPermission(h.guest, "media", value => { permissionGranted = value; });
  assert.equal(permissionGranted, false);
  assert.equal(h.sessionHandlers.get("permission-check")(h.guest, "geolocation"), false);

  const downloadHandler = h.sessionHandlers.get("will-download");
  let savedPath = "";
  let cancelled = false;
  const downloadEvents = [];
  const item = {
    getFilename: () => "report.pdf",
    pause: () => downloadEvents.push("pause"),
    setSavePath: value => { savedPath = value; downloadEvents.push("set-path"); },
    resume: () => downloadEvents.push("resume"),
    cancel: () => { cancelled = true; downloadEvents.push("cancel"); },
  };
  await downloadHandler({}, item, h.guest);
  assert.equal(h.dialogCalls.length, 1);
  assert.equal(h.dialogCalls[0][1].defaultPath, "report.pdf");
  assert.equal(savedPath, "/tmp/approved-download.pdf");
  assert.deepEqual(downloadEvents, ["pause", "set-path", "resume"]);
  assert.equal(cancelled, false);
  h.controller.detach(h.window);
});

test("embedded browser cancels downloads when the user cancels the save dialog", async () => {
  const h = createHarness();
  await h.invoke("navigate", "https://example.com");
  h.dialog.showSaveDialog = async () => ({ canceled: true });
  let cancelled = false;
  const downloadEvents = [];
  await h.sessionHandlers.get("will-download")({}, {
    getFilename: () => "private.zip",
    pause: () => downloadEvents.push("pause"),
    setSavePath: () => assert.fail("cancelled download must not be saved"),
    resume: () => assert.fail("cancelled download must not resume"),
    cancel: () => { cancelled = true; downloadEvents.push("cancel"); },
  }, h.guest);
  assert.equal(cancelled, true);
  assert.deepEqual(downloadEvents, ["pause", "cancel"]);
  h.controller.detach(h.window);
});
