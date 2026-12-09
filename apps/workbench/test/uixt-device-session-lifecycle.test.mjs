import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createUixtDeviceSessionStore } from "../src/uixt-device-session-store.mjs";
import { reconcileUixtSessionSelection, closeUixtSessionsForMcpReconnect } from "../src/uixt-device-session-lifecycle.mjs";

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
    assert.equal(closed.length, 2); // all active sessions belong to the old Workbench connection until the next scan.
    assert.equal(store.get(old.id).closeReason, "mcp-reconnected");
    assert.equal(store.get(current.id).status, "closed");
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
