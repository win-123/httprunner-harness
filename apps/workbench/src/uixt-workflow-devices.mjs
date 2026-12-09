export function validateUixtWorkflowDevice({ step, tool, devices, status }) {
  const properties = tool?.inputSchema?.properties ?? {};
  const requiresDevice = !["list_available_devices", "select_device"].includes(tool?.name)
    && (Object.hasOwn(properties, "platform") || Object.hasOwn(properties, "serial"));
  const device = step?.device ?? null;
  if (requiresDevice && !device) {
    return { valid: false, requiresDevice, device: null, code: "DEVICE_REQUIRED", error: "设备操作步骤必须明确指定目标设备。" };
  }
  if ((requiresDevice || device) && (devices?.deviceListStale || !devices?.refreshedAt
    || devices?.mcpProcessGeneration !== status?.processGeneration)) {
    return { valid: false, requiresDevice, device, code: "DEVICE_STATE_STALE", error: "设备列表已过期或尚未确认，请重新扫描设备。" };
  }
  if (device) {
    if (!["android", "ios"].includes(device.platform) || typeof device.serial !== "string" || !device.serial.trim()) {
      return { valid: false, requiresDevice, device, code: "DEVICE_INVALID", error: "工作流步骤的设备标识无效。" };
    }
    const available = device.platform === "android" ? devices.androidDevices : devices.iosDevices;
    if (!Array.isArray(available) || !available.includes(device.serial)) {
      return { valid: false, requiresDevice, device, code: "DEVICE_UNAVAILABLE", error: "目标设备不在最近一次扫描结果中：" + device.platform + " / " + device.serial };
    }
  }
  return { valid: true, requiresDevice, device, code: null, error: null };
}
