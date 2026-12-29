const DEVICE_DISCONNECTED = /device (?:is )?(?:offline|disconnected|not connected)|no device found|device not found|usb (?:disconnected|disconnect)|connection (?:was )?(?:reset|lost)|transport closed/i;
const TIMEOUT = /timed? ?out|timeout|deadline exceeded/i;
const CANCELLED = /operation (?:was )?cancelled|operation (?:was )?canceled|stopped by user|user cancelled|user canceled/i;

export function classifyUixtFailure(error) {
  const message = typeof error === "string" ? error : String(error?.message || "");
  if (error?.uixtHistoryPersistenceFailure === true) return "history_persistence";
  const code = error?.code;
  const statusCode = error?.statusCode ?? error?.status;
  if (statusCode === 504 || code === "ETIMEDOUT" || TIMEOUT.test(message)) return "timeout";
  if (code === "ABORT_ERR" || code === "ERR_ABORTED" || error?.name === "AbortError" || CANCELLED.test(message)) return "user_cancelled";
  if (DEVICE_DISCONNECTED.test(message)) return "device_disconnected";
  if (error?.isMcpError || code === "MCP_ERROR" || /json-rpc|mcp (?:server|protocol|tool)/i.test(message)) return "mcp_error";
  return "unknown";
}

const RECOVERY_HINTS = {
  device_disconnected: "请检查设备连接与授权，然后刷新设备列表；确认设备重新在线并完成选择后，再由你决定是否重新执行。",
  timeout: "操作已超时。请先刷新设备和 MCP 状态，确认设备端是否已经完成操作；不要直接重复点击可能产生副作用的操作。",
  mcp_error: "请刷新 MCP 工具定义并检查服务状态；确认参数和设备状态后，再由你决定是否重试。",
  user_cancelled: "操作已被停止。请检查设备当前状态；确认上一次操作没有继续执行后，再决定是否重新开始。",
  history_persistence: "设备操作可能已经执行，但操作历史未能可靠保存。请先检查设备实际状态与历史记录，确认后再决定是否重试。",
  unknown: "暂时无法确定失败原因。请查看错误详情并刷新设备状态；确认操作结果后再决定是否重试。"
};

export function getUixtRecoveryHint(category) {
  return RECOVERY_HINTS[category] || RECOVERY_HINTS.unknown;
}
