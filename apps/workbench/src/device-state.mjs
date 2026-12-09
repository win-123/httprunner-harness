export function summarizeDeviceConnection(devices, selectedDevice, mcpState, mcpProcessGeneration = null) {
  if (mcpState !== "ready") return { state: "mcp_unavailable", checkedAt: devices.refreshedAt || null };
  if (!devices.refreshedAt) return { state: "unknown", checkedAt: null };
  if (devices.mcpProcessGeneration !== mcpProcessGeneration) return { state: "refresh_required", checkedAt: devices.refreshedAt };
  if (!selectedDevice) return { state: "no_selection", checkedAt: devices.refreshedAt };
  const available = selectedDevice.platform === "android" ? devices.androidDevices : devices.iosDevices;
  return { state: available?.includes(selectedDevice.serial) ? "connected" : "disconnected", checkedAt: devices.refreshedAt };
}
