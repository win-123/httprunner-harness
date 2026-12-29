import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import test from "node:test";
import { focusWorkbenchWindow, getListeningPort, getWorkbenchWindowOpenDecision, isAllowedReportPreviewNavigation, restoreWindow, waitForListening } from "./startup.mjs";

test("allows only the local report preview route to open in a child window", () => {
  assert.deepEqual(
    getWorkbenchWindowOpenDecision("http://127.0.0.1:4321/api/reports/view?path=reports%2Fresult.html", 4321),
    { action: "allow" },
  );
  assert.deepEqual(getWorkbenchWindowOpenDecision("http://127.0.0.1:4321/", 4321), { action: "deny" });
  assert.deepEqual(getWorkbenchWindowOpenDecision("http://127.0.0.1:4321/api/reports/view", 4321), { action: "deny" });
  assert.deepEqual(getWorkbenchWindowOpenDecision("http://127.0.0.1:4322/api/reports/view?path=reports%2Fx.html", 4321), { action: "deny" });
  assert.deepEqual(getWorkbenchWindowOpenDecision("http://localhost:4321/api/reports/view?path=reports%2Fx.html", 4321), { action: "deny" });
  assert.deepEqual(getWorkbenchWindowOpenDecision("http://127.0.0.1:4321@attacker.test/api/reports/view?path=reports%2Fx.html", 4321), { action: "deny" });
  assert.deepEqual(getWorkbenchWindowOpenDecision("not a URL", 4321), { action: "deny" });
});

test("keeps report preview child windows on their original isolated report URL", () => {
  const initial = "http://127.0.0.1:4321/api/reports/view?path=reports%2Fresult.html";
  assert.equal(isAllowedReportPreviewNavigation(initial, initial, 4321), true);
  assert.equal(isAllowedReportPreviewNavigation(`${initial}#section`, initial, 4321), true);
  assert.equal(isAllowedReportPreviewNavigation("http://127.0.0.1:4321/", initial, 4321), false);
  assert.equal(isAllowedReportPreviewNavigation("http://127.0.0.1:4321/api/reports/view?path=reports%2Fother.html", initial, 4321), false);
  assert.equal(isAllowedReportPreviewNavigation("https://example.com/", initial, 4321), false);
  assert.equal(isAllowedReportPreviewNavigation("not a URL", initial, 4321), false);
});

test("opens HTTPS links externally but denies other popup destinations", () => {
  assert.deepEqual(getWorkbenchWindowOpenDecision("https://example.com/docs", 4321), {
    action: "external",
    url: "https://example.com/docs",
  });
  assert.deepEqual(getWorkbenchWindowOpenDecision("https://user:secret@example.com/docs", 4321), { action: "deny" });
  assert.deepEqual(getWorkbenchWindowOpenDecision("https://user@example.com/docs", 4321), { action: "deny" });
  assert.deepEqual(getWorkbenchWindowOpenDecision("file:///etc/passwd", 4321), { action: "deny" });
  assert.deepEqual(getWorkbenchWindowOpenDecision("javascript:alert(1)", 4321), { action: "deny" });
});

test("waits for a real workbench server to listen on an ephemeral loopback port", async t => {
  const server = http.createServer((_request, response) => response.end("ready"));
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  assert.equal(await waitForListening(server), server);
  const port = getListeningPort(server);
  assert.ok(port > 0);
  const response = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "ready");
});

test("returns immediately when the workbench server is already listening", async t => {
  const server = http.createServer();
  t.after(() => server.close());
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  assert.equal(await waitForListening(server), server);
  assert.ok(getListeningPort(server) > 0);
});

test("rejects startup when the workbench server emits an error and removes listeners", async () => {
  const server = new EventEmitter();
  server.listening = false;
  const pending = waitForListening(server);
  const failure = new Error("address already in use");
  server.emit("error", failure);
  await assert.rejects(pending, error => error === failure);
  assert.equal(server.listenerCount("error"), 0);
  assert.equal(server.listenerCount("listening"), 0);
});

test("rejects an unavailable or non-TCP listening address", () => {
  assert.throws(() => getListeningPort({ address: () => null }), /Could not determine/);
  assert.throws(() => getListeningPort({ address: () => "/tmp/workbench.sock" }), /Could not determine/);
});

test("restores a window on the existing workbench port when no windows remain", async () => {
  const server = { listening: true, address: () => ({ port: 4321 }) };
  const opened = [];
  const restored = await restoreWindow({
    windowCount: 0,
    server,
    createWindow: async port => opened.push(port),
  });
  assert.equal(restored, true);
  assert.deepEqual(opened, [4321]);
});

test("does not create duplicate windows or restore against a stopped workbench", async () => {
  let attempts = 0;
  const createWindow = async () => { attempts += 1; };
  assert.equal(await restoreWindow({ windowCount: 1, server: { listening: true, address: () => ({ port: 1 }) }, createWindow }), false);
  assert.equal(await restoreWindow({ windowCount: 0, server: { listening: false }, createWindow }), false);
  assert.equal(attempts, 0);
});

test("contains window restoration failures and awaits error reporting", async () => {
  const failure = new Error("renderer failed to load");
  let reported;
  const restored = await restoreWindow({
    windowCount: 0,
    server: { listening: true, address: () => ({ port: 4321 }) },
    createWindow: async () => { throw failure; },
    onError: async error => { reported = error; },
  });
  assert.equal(restored, false);
  assert.equal(reported, failure);
});

test("coalesces concurrent window restoration requests into one window creation", async () => {
  let resolveCreate;
  let attempts = 0;
  const createWindow = () => {
    attempts += 1;
    return new Promise(resolve => { resolveCreate = resolve; });
  };
  const options = {
    windowCount: 0,
    server: { listening: true, address: () => ({ port: 4321 }) },
    createWindow,
  };
  const first = restoreWindow(options);
  const second = restoreWindow(options);
  assert.equal(first, second);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts, 1);
  resolveCreate();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
});

test("does not restore a window once application shutdown has started", async () => {
  let attempts = 0;
  const restored = await restoreWindow({
    windowCount: 0,
    server: { listening: true, address: () => ({ port: 4321 }) },
    createWindow: async () => { attempts += 1; },
    canRestore: () => false,
  });
  assert.equal(restored, false);
  assert.equal(attempts, 0);
});

test("reports restoration cancelled when shutdown begins during window creation", async () => {
  let allowed = true;
  const restored = await restoreWindow({
    windowCount: 0,
    server: { listening: true, address: () => ({ port: 4321 }) },
    createWindow: async () => { allowed = false; },
    canRestore: () => allowed,
  });
  assert.equal(restored, false);
});


test("focuses the existing workbench window when a second desktop instance starts", () => {
  const calls = [];
  const window = {
    isDestroyed: () => false,
    isMinimized: () => true,
    restore: () => calls.push("restore"),
    show: () => calls.push("show"),
    focus: () => calls.push("focus"),
  };
  assert.equal(focusWorkbenchWindow(window), true);
  assert.deepEqual(calls, ["restore", "show", "focus"]);
});

test("does not focus a missing or destroyed workbench window", () => {
  assert.equal(focusWorkbenchWindow(null), false);
  assert.equal(focusWorkbenchWindow({ isDestroyed: () => true }), false);
});
