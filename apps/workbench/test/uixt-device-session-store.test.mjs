import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createUixtDeviceSessionStore } from "../src/uixt-device-session-store.mjs";

async function fixture(options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-device-sessions-"));
  const filePath = path.join(root, "sessions.json");
  const store = createUixtDeviceSessionStore({ filePath, ...options });
  await store.initialize();
  return { root, filePath, store };
}

test("opens stable sessions for the same MCP generation and closes them on reconnect", async () => {
  const { root, store } = await fixture();
  try {
    const device = { platform: "android", serial: "emulator-5554" };
    const first = await store.open({ device, mcpProcessGeneration: 3 });
    const same = await store.open({ device, mcpProcessGeneration: 3, reason: "reselected" });
    assert.equal(same.id, first.id);
    const next = await store.open({ device, mcpProcessGeneration: 4, reason: "mcp-reconnected" });
    assert.notEqual(next.id, first.id);
    assert.equal(store.get(first.id).status, "closed");
    assert.equal(store.get(first.id).closeReason, "mcp-reconnected");
    assert.equal(store.getActive(device, 4).id, next.id);
    assert.equal(store.getActive(device, 3), null);
    assert.deepEqual(store.timeline(next.id).events.map(event => event.type), ["session-opened"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("records close events and filters bounded session history", async () => {
  const { root, store } = await fixture();
  try {
    const a = await store.open({ device: { platform: "ios", serial: "phone-a" }, mcpProcessGeneration: 1 });
    await store.close(a.id, { reason: "user-stopped", details: { source: "workbench" } });
    await store.open({ device: { platform: "android", serial: "device-b" }, mcpProcessGeneration: 2 });
    assert.equal(store.list({ platform: "ios", status: "closed" }).total, 1);
    assert.equal(store.list({ serial: "device", limit: 1 }).sessions.length, 1);
    assert.deepEqual(store.timeline(a.id).events.map(event => event.type), ["session-opened", "session-closed"]);
    assert.equal(await store.close(a.id), null);
    assert.equal((await store.closeActive({ reason: "mcp-stopped" })).length, 1);
    assert.equal(store.list({ status: "active" }).total, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("closes active sessions after application restart and persists private metadata", async () => {
  const { root, filePath, store } = await fixture();
  try {
    const active = await store.open({ device: { platform: "android", serial: "private-device" }, mcpProcessGeneration: 9 });
    assert.equal((await stat(filePath)).mode & 0o777, 0o600);
    const restarted = createUixtDeviceSessionStore({ filePath });
    await restarted.initialize();
    assert.equal(restarted.get(active.id).status, "closed");
    assert.equal(restarted.get(active.id).closeReason, "application-restarted");
    const raw = await readFile(filePath, "utf8");
    assert.equal(raw.includes("deviceUUID"), false);
    assert.equal(restarted.timeline(active.id).events.at(-1).type, "application-restarted");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects invalid devices and pagination", async () => {
  const { root, store } = await fixture();
  try {
    await assert.rejects(store.open({ device: { platform: "windows", serial: "x" } }), /valid Android or iOS/);
    assert.throws(() => store.list({ limit: 501 }), /pagination/);
    assert.throws(() => store.list({ offset: -1 }), /pagination/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("recovers a corrupt device session history from its last valid backup", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uixt-device-sessions-"));
  const filePath = path.join(root, "sessions.json");
  try {
    const first = createUixtDeviceSessionStore({ filePath });
    await first.initialize();
    const session = await first.open({ device: { platform: "android", serial: "backup-device" }, mcpProcessGeneration: 12 });
    await writeFile(filePath, "{corrupt", "utf8");
    const recovered = createUixtDeviceSessionStore({ filePath });
    await recovered.initialize();
    assert.equal(recovered.get(session.id).status, "closed");
    assert.equal(recovered.get(session.id).closeReason, "application-restarted");
    assert.equal(recovered.timeline(session.id).events.at(-1).type, "application-restarted");
    const backup = await readFile(filePath + ".bak", "utf8");
    assert.doesNotThrow(() => JSON.parse(backup));
  } finally { await rm(root, { recursive: true, force: true }); }
});
