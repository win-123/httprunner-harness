import test from "node:test";
import assert from "node:assert/strict";
import { summarizeDeviceConnection, reconcileSelectedDevice } from "../src/device-state.mjs";

const devices = {
  androidDevices: ["emulator-5554"],
  iosDevices: ["ios-device-1"],
  refreshedAt: "2026-12-09T00:00:00.000Z",
  mcpProcessGeneration: 4,
};
const selected = { platform: "android", serial: "emulator-5554" };

test("reports connected only when device discovery belongs to the current MCP process", () => {
  assert.equal(summarizeDeviceConnection(devices, selected, "ready", 4).state, "connected");
  assert.equal(summarizeDeviceConnection(devices, selected, "ready", 5).state, "refresh_required");
});

test("requires a fresh device scan after MCP restarts even when cached serial still exists", () => {
  const result = summarizeDeviceConnection(devices, selected, "ready", 5);
  assert.deepEqual(result, { state: "refresh_required", checkedAt: devices.refreshedAt });
});

test("reports disconnected only from a current process device snapshot", () => {
  assert.equal(summarizeDeviceConnection(devices, { platform: "android", serial: "missing" }, "ready", 4).state, "disconnected");
});

test("does not report cached devices connected while MCP is unavailable", () => {
  assert.equal(summarizeDeviceConnection(devices, selected, "restarting", 4).state, "mcp_unavailable");
});

test("distinguishes unknown and no-selection states", () => {
  assert.equal(summarizeDeviceConnection({ androidDevices: [], iosDevices: [], refreshedAt: null }, null, "ready", 4).state, "unknown");
  assert.equal(summarizeDeviceConnection(devices, null, "ready", 4).state, "no_selection");
});

test("refreshes the selected device UUID on every successful device scan", async () => {
  const selectedDevice = { platform: "android", serial: "emulator-5554", deviceUUID: "old-uuid", selectedAt: "old-time" };
  const result = await reconcileSelectedDevice({
    devices,
    selectedDevice,
    processGeneration: 4,
    selectDevice: async target => {
      assert.deepEqual(target, { platform: "android", serial: "emulator-5554" });
      return { success: true, deviceUUID: "new-uuid" };
    },
    now: () => "2026-12-09T01:00:00.000Z",
  });
  assert.deepEqual(result, {
    selectedDevice: { ...selectedDevice, deviceUUID: "new-uuid", selectedAt: "2026-12-09T01:00:00.000Z" },
    selectionRestoreError: null,
  });
});

test("clears selection when the selected device disappears from discovery", async () => {
  let selectionCalls = 0;
  const result = await reconcileSelectedDevice({
    devices: { androidDevices: [], iosDevices: [], refreshedAt: "now" },
    selectedDevice: selected,
    processGeneration: 4,
    selectDevice: async () => { selectionCalls += 1; return { success: true }; },
  });
  assert.equal(result.selectedDevice, null);
  assert.equal(result.selectionRestoreError, null);
  assert.equal(selectionCalls, 0);
});

test("clears selection and reports an error when device re-selection fails", async () => {
  const result = await reconcileSelectedDevice({
    devices,
    selectedDevice: selected,
    processGeneration: 4,
    selectDevice: async () => { throw new Error("device disconnected during selection"); },
  });
  assert.equal(result.selectedDevice, null);
  assert.match(result.selectionRestoreError, /device disconnected/);
});

test("treats an unsuccessful selection payload as a failed device rebind", async () => {
  const result = await reconcileSelectedDevice({
    devices,
    selectedDevice: selected,
    processGeneration: 4,
    selectDevice: async () => ({ success: false, message: "device is offline" }),
  });
  assert.equal(result.selectedDevice, null);
  assert.equal(result.selectionRestoreError, "device is offline");
});

test("does not invoke device selection when there is no prior selection", async () => {
  let selectionCalls = 0;
  const result = await reconcileSelectedDevice({
    devices,
    selectedDevice: null,
    processGeneration: 4,
    selectDevice: async () => { selectionCalls += 1; },
  });
  assert.deepEqual(result, { selectedDevice: null, selectionRestoreError: null });
  assert.equal(selectionCalls, 0);
});

test("never reports a selected device connected when the latest discovery failed", () => {
  const stale = { ...devices, deviceListStale: true, deviceListError: "USB transport timed out" };
  assert.equal(summarizeDeviceConnection(stale, selected, "ready", 4).state, "refresh_required");
});

test("reports a device disconnected after a successful scan no longer contains it", () => {
  const current = { ...devices, androidDevices: [], deviceListStale: false };
  assert.equal(summarizeDeviceConnection(current, selected, "ready", 4).state, "disconnected");
});

test("marks the cached device snapshot stale after a device operation fails", async () => {
  const { markDeviceListStale } = await import("../src/device-state.mjs");
  const previous = { ...devices, deviceListStale: false, deviceListError: null };
  const stale = markDeviceListStale(previous, new Error("device disconnected during tap"));
  assert.equal(stale.deviceListStale, true);
  assert.equal(stale.deviceListError, "device disconnected during tap");
  assert.equal(stale.refreshedAt, previous.refreshedAt);
  assert.equal(summarizeDeviceConnection(stale, selected, "ready", 4).state, "refresh_required");
});

test("restores a pending device selection when the device reappears in a fresh scan", async () => {
  const intended = { platform: "android", serial: "emulator-5554" };
  const result = await reconcileSelectedDevice({
    devices: { ...devices, androidDevices: ["emulator-5554"] },
    selectedDevice: intended,
    processGeneration: 4,
    selectDevice: async () => ({ success: true, deviceUUID: "reconnected-uuid" }),
    now: () => "2026-12-09T02:00:00.000Z",
  });
  assert.equal(result.selectedDevice.serial, intended.serial);
  assert.equal(result.selectedDevice.deviceUUID, "reconnected-uuid");
  assert.equal(result.selectionRestoreError, null);
});
