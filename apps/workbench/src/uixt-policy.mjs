import { classifyUixtRisk } from "./uixt-audit.mjs";

const RISK_ORDER = Object.freeze({ read_only: 0, normal: 1, high: 2 });

export function createUixtPolicy(config = {}) {
  const blockedTools = new Set(Array.isArray(config.blockedTools)
    ? config.blockedTools.filter(value => typeof value === "string" && value.trim()).map(value => value.trim())
    : []);
  const riskOverrides = new Map();
  if (config.riskOverrides && typeof config.riskOverrides === "object" && !Array.isArray(config.riskOverrides)) {
    for (const [name, risk] of Object.entries(config.riskOverrides)) {
      if (typeof name === "string" && name.trim() && Object.hasOwn(RISK_ORDER, risk)) riskOverrides.set(name, risk);
    }
  }
  const confirmationRequired = new Set(["high", ...(Array.isArray(config.confirmationRequired)
    ? config.confirmationRequired.filter(value => Object.hasOwn(RISK_ORDER, value))
    : [])]);
  const maxArgumentBytes = Number.isInteger(config.maxArgumentBytes) && config.maxArgumentBytes >= 1024
    ? Math.min(config.maxArgumentBytes, 256 * 1024) : 32 * 1024;

  return Object.freeze({
    // Expose snapshots: Object.freeze() does not make Set contents immutable.
    // Callers may inspect policy configuration but cannot mutate enforcement state.
    get blockedTools() { return new Set(blockedTools); },
    get confirmationRequired() { return new Set(confirmationRequired); },
    maxArgumentBytes,
    requireFreshDeviceState: true,
    resolveRisk(toolName, description = "") {
      const base = classifyUixtRisk(toolName, description);
      const override = riskOverrides.get(toolName);
      return RISK_ORDER[override] > RISK_ORDER[base] ? override : base;
    },
    isBlocked(toolName) { return blockedTools.has(toolName); },
    requiresConfirmation(riskLevel) { return confirmationRequired.has(riskLevel); },
  });
}

export function evaluateUixtPreconditions({ tool, status, devices, selectedDevice, policy }) {
  const issues = [];
  if (!tool || typeof tool.name !== "string") issues.push({ code: "TOOL_UNAVAILABLE", message: "工具不存在，请刷新工具列表。" });
  if (status?.state !== "ready") issues.push({ code: "MCP_NOT_READY", message: "UIXT MCP 尚未就绪。" });
  if (status?.toolListStale) issues.push({ code: "TOOL_LIST_STALE", message: "工具定义已过期，请刷新工具列表。" });
  const properties = tool?.inputSchema?.properties ?? {};
  const requiresDevice = !["list_available_devices", "select_device"].includes(tool?.name)
    && (Object.hasOwn(properties, "platform") || Object.hasOwn(properties, "serial"));
  if (requiresDevice) {
    if (devices?.deviceListStale || devices?.mcpProcessGeneration !== status?.processGeneration) {
      issues.push({ code: "DEVICE_STATE_STALE", message: "设备状态未确认，请重新扫描设备。" });
    }
    if (!selectedDevice) issues.push({ code: "DEVICE_NOT_SELECTED", message: "请先选择设备。" });
  }
  return { allowed: issues.length === 0, issues, requiresDevice };
}

export function validateUixtArgumentSize(argumentsValue, maxBytes = 32 * 1024) {
  let serialized;
  try { serialized = JSON.stringify(argumentsValue ?? {}); }
  catch { return { valid: false, sizeBytes: null }; }
  const sizeBytes = Buffer.byteLength(serialized, "utf8");
  return { valid: sizeBytes <= maxBytes, sizeBytes };
}
