import test from "node:test";
import assert from "node:assert/strict";
import { summarizeUixtDeviceLab } from "../src/uixt-device-lab.mjs";

const devices = {
  androidDevices: ["emulator-1"],
  iosDevices: ["ios-1"],
  refreshedAt: "2026-12-09T10:00:00.000Z",
  mcpProcessGeneration: 7,
  deviceListStale: false,
};
const mcpStatus = { state: "ready", processGeneration: 7 };

test("summarizes current device discovery and per-device operation quality", () => {
  const report = summarizeUixtDeviceLab({
    devices, mcpStatus, now: "2026-12-09T10:00:05.000Z",
    selectedDevice: { platform: "android", serial: "emulator-1" },
    history: [
      { kind: "uixt", finishedAt: "now", status: "succeeded", durationMs: 100, device: { platform: "android", serial: "emulator-1" } },
      { kind: "uixt", finishedAt: "now", status: "failed", durationMs: 300, device: { platform: "android", serial: "emulator-1" }, uixt: { failureCategory: "timeout" } },
    ],
  });
  assert.equal(report.state, "ready");
  assert.deepEqual(report.summary, { total: 2, online: 2, offline: 0, selected: 1 });
  const android = report.devices.find(item => item.serial === "emulator-1");
  assert.equal(android.state, "online");
  assert.equal(android.successRate, 50);
  assert.equal(android.averageDurationMs, 200);
  assert.equal(android.selected, true);
});

test("marks discovery stale after age limit or MCP generation change", () => {
  const aged = summarizeUixtDeviceLab({ devices, mcpStatus, now: "2026-12-09T10:01:00.000Z" });
  assert.equal(aged.state, "stale");
  const restarted = summarizeUixtDeviceLab({ devices, mcpStatus: { ...mcpStatus, processGeneration: 8 }, now: "2026-12-09T10:00:01.000Z" });
  assert.equal(restarted.state, "stale");
  assert.equal(restarted.devices[0].state, "stale");
});

test("distinguishes unavailable MCP, offline selection and empty discovery", () => {
  const unavailable = summarizeUixtDeviceLab({ devices, mcpStatus: { state: "stopped", processGeneration: 7 }, now: "2026-12-09T10:00:01.000Z" });
  assert.equal(unavailable.state, "mcp_unavailable");
  const offline = summarizeUixtDeviceLab({ devices: { ...devices, androidDevices: [] }, mcpStatus, selectedDevice: { platform: "android", serial: "gone" }, now: "2026-12-09T10:00:01.000Z" });
  assert.equal(offline.state, "selected_offline");
  assert.equal(offline.devices.find(item => item.serial === "gone").state, "offline");
  const empty = summarizeUixtDeviceLab({ devices: { ...devices, androidDevices: [], iosDevices: [] }, mcpStatus, now: "2026-12-09T10:00:01.000Z" });
  assert.equal(empty.state, "no_devices");
});

test("does not report stale discovery as an online hardware health check", () => {
  const report = summarizeUixtDeviceLab({ devices: { ...devices, deviceListStale: true }, mcpStatus, now: "2026-12-09T10:00:01.000Z" });
  assert.equal(report.stale, true);
  assert.ok(report.devices.every(item => item.state === "stale"));
});
