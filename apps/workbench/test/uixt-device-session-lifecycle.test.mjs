import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import os from "node:os";
import path from "node:path";
import { createUixtDeviceSessionStore } from "../src/uixt-device-session-store.mjs";
import { reconcileUixtSessionSelection, closeUixtSessionsForMcpReconnect } from "../src/uixt-device-session-lifecycle.mjs";
import { createUixtScreenshotStore } from "../src/uixt-screenshot-store.mjs";

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-session-lifecycle-"));
  const store = createUixtDeviceSessionStore({ filePath: path.join(root, "sessions.json") });
  await store.initialize();
  return { root, store };
}

test("closes a selected device session when a fresh scan reports the device missing", async () => {
  const { root, store } = await fixture();
  try {
    const device = { platform: "android", serial: "emulator-5554" };
    const first = await reconcileUixtSessionSelection({ store, nextDevice: device, processGeneration: 10 });
    const result = await reconcileUixtSessionSelection({ store, previousDevice: device, nextDevice: null, processGeneration: 10 });
    assert.equal(result, null);
    assert.equal(store.get(first.id).status, "closed");
    assert.equal(store.get(first.id).closeReason, "device-no-longer-selected");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("creates a fresh session when a missing device reappears in the same MCP generation", async () => {
  const { root, store } = await fixture();
  try {
    const device = { platform: "android", serial: "emulator-5554" };
    const first = await reconcileUixtSessionSelection({ store, nextDevice: device, processGeneration: 10 });
    await reconcileUixtSessionSelection({ store, previousDevice: device, nextDevice: null, processGeneration: 10 });
    const restored = await reconcileUixtSessionSelection({ store, nextDevice: device, processGeneration: 10, reason: "device-reappeared" });
    assert.notEqual(restored.id, first.id);
    assert.equal(restored.status, "active");
    assert.equal(restored.events[0].details.reason, "device-reappeared");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("closes all old-generation sessions on MCP reconnect without touching same-generation sessions", async () => {
  const { root, store } = await fixture();
  try {
    const old = await store.open({ device: { platform: "android", serial: "old-device" }, mcpProcessGeneration: 10 });
    const current = await store.open({ device: { platform: "ios", serial: "current-device" }, mcpProcessGeneration: 11 });
    const closed = await closeUixtSessionsForMcpReconnect(store, 10, 11);
    assert.equal(closed.length, 1); // only sessions from the old process generation are closed.
    assert.equal(store.get(old.id).closeReason, "mcp-reconnected");
    assert.equal(store.get(current.id).status, "active");
    assert.deepEqual(await closeUixtSessionsForMcpReconnect(store, 11, 11), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("keeps a stable session when a scan confirms the same device in the same MCP generation", async () => {
  const { root, store } = await fixture();
  try {
    const device = { platform: "ios", serial: "phone-1" };
    const first = await reconcileUixtSessionSelection({ store, nextDevice: device, processGeneration: 3 });
    const same = await reconcileUixtSessionSelection({ store, previousDevice: device, nextDevice: device, processGeneration: 3 });
    assert.equal(same.id, first.id);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("MCP auto-restart closes the old device session without reassigning its screenshots", async () => {
  const { root, store } = await fixture();
  const screenshots = createUixtScreenshotStore({ root: path.join(root, "screenshots") });
  await screenshots.initialize();
  const children = [];
  const runtimeManager = { spawnHrp: async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = signal => { queueMicrotask(() => child.emit("close", null, signal)); return true; };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "generation-" + (children.length + 1) } }
          : { tools: [] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    children.push(child);
    return child;
  } };
  const device = { platform: "android", serial: "emulator-session-restart" };
  const oldSession = await store.open({ device, mcpProcessGeneration: 1, reason: "device-selected" });
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from("test-image")]).toString("base64");
  const screenshot = await screenshots.save({
    data: png, mimeType: "image/png", runId: "old-run", operationId: "old-operation",
    requestId: "old-request", sessionId: oldSession.id, device, toolName: "screenshot",
  });
  const { HttpRunnerMcpService } = await import("../../../packages/engine-service/src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager, restartDelayMs: 5, restartStableMs: 10000,
    onProcessExit: async ({ processGeneration }) => {
      await closeUixtSessionsForMcpReconnect(store, processGeneration, processGeneration + 1, { reason: "mcp-process-exited" });
    },
  });
  try {
    await service.start();
    children[0].emit("close", 1, "SIGTERM");
    for (let attempt = 0; attempt < 100 && (service.getStatus().processGeneration < 2 || store.get(oldSession.id).status !== "closed"); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 2));
    }
    assert.equal(service.getStatus().state, "ready");
    assert.equal(service.getStatus().processGeneration, 2);
    assert.equal(store.get(oldSession.id).status, "closed");
    assert.equal(store.get(oldSession.id).closeReason, "mcp-process-exited");

    const newSession = await store.open({ device, mcpProcessGeneration: 2, reason: "device-reconfirmed-after-scan" });
    assert.notEqual(newSession.id, oldSession.id);
    const oldScreenshots = await screenshots.list({ sessionId: oldSession.id });
    const newScreenshots = await screenshots.list({ sessionId: newSession.id });
    assert.equal(oldScreenshots.total, 1);
    assert.equal(oldScreenshots.items[0].id, screenshot.id);
    assert.equal(oldScreenshots.items[0].runId, "old-run");
    assert.equal(newScreenshots.total, 0);
  } finally {
    await service.stop();
    await rm(root, { recursive: true, force: true });
  }
});
