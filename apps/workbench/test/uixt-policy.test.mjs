import test from "node:test";
import assert from "node:assert/strict";
import { createUixtPolicy, evaluateUixtPreconditions, validateUixtArgumentSize } from "../src/uixt-policy.mjs";

const ready = { state: "ready", processGeneration: 3, toolListStale: false };
const deviceTool = { name: "tap", inputSchema: { properties: { platform: {}, serial: {} } } };
const devices = { deviceListStale: false, mcpProcessGeneration: 3 };

test("policy supports block lists and only raises risk overrides", () => {
  const policy = createUixtPolicy({ blockedTools: ["danger"], riskOverrides: { tap: "high", reset_device: "read_only" } });
  assert.equal(policy.isBlocked("danger"), true);
  assert.equal(policy.resolveRisk("tap"), "high");
  assert.equal(policy.resolveRisk("reset_device"), "high");
  assert.equal(policy.resolveRisk("get_device_info"), "read_only");
  assert.equal(policy.requiresConfirmation("high"), true);
});

test("exposed policy collections are snapshots and cannot weaken enforcement", () => {
  const policy = createUixtPolicy({ blockedTools: ["danger"], confirmationRequired: ["normal"] });
  policy.blockedTools.clear();
  policy.confirmationRequired.delete("high");
  policy.confirmationRequired.clear();
  assert.equal(policy.isBlocked("danger"), true);
  assert.equal(policy.requiresConfirmation("high"), true);
  assert.equal(policy.requiresConfirmation("normal"), true);
  assert.deepEqual([...policy.blockedTools], ["danger"]);
  assert.deepEqual([...policy.confirmationRequired].sort(), ["high", "normal"]);
});

test("policy accepts valid configuration and clamps argument limits", () => {
  const policy = createUixtPolicy({ maxArgumentBytes: 999999, confirmationRequired: ["normal"] });
  assert.equal(policy.maxArgumentBytes, 256 * 1024);
  assert.equal(policy.requiresConfirmation("normal"), true);
  assert.equal(policy.requiresConfirmation("high"), true);
});

test("preconditions require MCP readiness and a current selected device", () => {
  assert.equal(evaluateUixtPreconditions({ tool: deviceTool, status: ready, devices, selectedDevice: { serial: "d1" }, policy: createUixtPolicy() }).allowed, true);
  const stale = evaluateUixtPreconditions({ tool: deviceTool, status: ready, devices: { ...devices, deviceListStale: true }, selectedDevice: { serial: "d1" }, policy: createUixtPolicy() });
  assert.deepEqual(stale.issues.map(issue => issue.code), ["DEVICE_STATE_STALE"]);
  const unselected = evaluateUixtPreconditions({ tool: deviceTool, status: ready, devices, selectedDevice: null, policy: createUixtPolicy() });
  assert.deepEqual(unselected.issues.map(issue => issue.code), ["DEVICE_NOT_SELECTED"]);
});

test("read-only tools without device parameters do not require device selection", () => {
  const tool = { name: "list_available_devices", inputSchema: { properties: {} } };
  assert.equal(evaluateUixtPreconditions({ tool, status: ready, devices, selectedDevice: null, policy: createUixtPolicy() }).allowed, true);
});

test("argument size validation handles bounds and circular values", () => {
  assert.equal(validateUixtArgumentSize({ text: "ok" }, 1024).valid, true);
  assert.equal(validateUixtArgumentSize({ text: "x".repeat(2048) }, 1024).valid, false);
  const circular = {}; circular.self = circular;
  assert.equal(validateUixtArgumentSize(circular).valid, false);
});

test("device selection is a precondition for device tools, not the selection command itself", () => {
  const selectTool = { name: "select_device", inputSchema: { properties: { platform: {}, serial: {} } } };
  const result = evaluateUixtPreconditions({ tool: selectTool, status: ready, devices, selectedDevice: null, policy: createUixtPolicy() });
  assert.equal(result.allowed, true);
  assert.equal(result.requiresDevice, false);
});

test("device freshness cannot be disabled by local configuration", () => {
  const policy = createUixtPolicy({ requireFreshDeviceState: false });
  const result = evaluateUixtPreconditions({ tool: deviceTool, status: ready, devices: { ...devices, mcpProcessGeneration: 2 }, selectedDevice: { serial: "d1" }, policy });
  assert.equal(policy.requireFreshDeviceState, true);
  assert.deepEqual(result.issues.map(issue => issue.code), ["DEVICE_STATE_STALE"]);
});

test("preconditions reject unavailable MCP and stale tool definitions", () => {
  const unavailable = evaluateUixtPreconditions({ tool: deviceTool, status: { ...ready, state: "restarting" }, devices, selectedDevice: { serial: "d1" }, policy: createUixtPolicy() });
  assert.deepEqual(unavailable.issues.map(issue => issue.code), ["MCP_NOT_READY"]);
  const staleTools = evaluateUixtPreconditions({ tool: deviceTool, status: { ...ready, toolListStale: true }, devices, selectedDevice: { serial: "d1" }, policy: createUixtPolicy() });
  assert.deepEqual(staleTools.issues.map(issue => issue.code), ["TOOL_LIST_STALE"]);
});
