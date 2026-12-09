import test from "node:test";
import assert from "node:assert/strict";
import { summarizeDeviceConnection } from "../src/device-state.mjs";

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
