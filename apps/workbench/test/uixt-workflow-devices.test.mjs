import test from "node:test";
import assert from "node:assert/strict";
import { validateUixtWorkflowDevice } from "../src/uixt-workflow-devices.mjs";

const status = { state: "ready", processGeneration: 7 };
const devices = {
  androidDevices: ["android-A", "android-B"],
  iosDevices: ["ios-C"],
  refreshedAt: "2026-12-09T00:00:00.000Z",
  mcpProcessGeneration: 7,
  deviceListStale: false,
};
const tool = { name: "tap", inputSchema: { properties: { platform: {}, serial: {}, x: {} } } };

test("binds a workflow step to any discovered device without relying on global selection", () => {
  const binding = validateUixtWorkflowDevice({
    step: { device: { platform: "ios", serial: "ios-C" } }, tool, devices, status,
  });
  assert.equal(binding.valid, true);
  assert.equal(binding.requiresDevice, true);
  assert.deepEqual(binding.device, { platform: "ios", serial: "ios-C" });
});

test("rejects a device-bound step without an explicit device", () => {
  const binding = validateUixtWorkflowDevice({ step: {}, tool, devices, status });
  assert.equal(binding.valid, false);
  assert.equal(binding.code, "DEVICE_REQUIRED");
});

test("rejects devices absent from the latest scan", () => {
  const binding = validateUixtWorkflowDevice({
    step: { device: { platform: "android", serial: "offline-device" } }, tool, devices, status,
  });
  assert.equal(binding.valid, false);
  assert.equal(binding.code, "DEVICE_UNAVAILABLE");
});

test("rejects stale device lists and MCP generation mismatches", () => {
  const stale = validateUixtWorkflowDevice({
    step: { device: { platform: "android", serial: "android-A" } },
    tool, devices: { ...devices, deviceListStale: true }, status,
  });
  assert.equal(stale.code, "DEVICE_STATE_STALE");
  const restarted = validateUixtWorkflowDevice({
    step: { device: { platform: "android", serial: "android-A" } },
    tool, devices: { ...devices, mcpProcessGeneration: 6 }, status,
  });
  assert.equal(restarted.code, "DEVICE_STATE_STALE");
});

test("global tools can omit a device while optional explicit bindings are still validated", () => {
  const globalTool = { name: "read_status", inputSchema: { properties: { format: {} } } };
  assert.equal(validateUixtWorkflowDevice({ step: {}, tool: globalTool, devices, status }).valid, true);
  assert.equal(validateUixtWorkflowDevice({
    step: { device: { platform: "android", serial: "android-B" } }, tool: globalTool, devices, status,
  }).valid, true);
});
