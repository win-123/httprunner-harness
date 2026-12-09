export function summarizeDeviceConnection(devices, selectedDevice, mcpState, mcpProcessGeneration = null) {
  if (mcpState !== "ready") return { state: "mcp_unavailable", checkedAt: devices.refreshedAt || null };
  if (devices.deviceListStale) return { state: "refresh_required", checkedAt: devices.refreshedAt || null };
  if (!devices.refreshedAt) return { state: "unknown", checkedAt: null };
  if (devices.mcpProcessGeneration !== mcpProcessGeneration) return { state: "refresh_required", checkedAt: devices.refreshedAt };
  if (!selectedDevice) return { state: "no_selection", checkedAt: devices.refreshedAt };
  const available = selectedDevice.platform === "android" ? devices.androidDevices : devices.iosDevices;
  return { state: available?.includes(selectedDevice.serial) ? "connected" : "disconnected", checkedAt: devices.refreshedAt };
}

export async function reconcileSelectedDevice({ devices, selectedDevice, processGeneration, selectDevice, now = () => new Date().toISOString() }) {
  if (!selectedDevice) return { selectedDevice: null, selectionRestoreError: null };
  const available = selectedDevice.platform === "android" ? devices.androidDevices : devices.iosDevices;
  if (!Array.isArray(available) || !available.includes(selectedDevice.serial)) {
    return { selectedDevice: null, selectionRestoreError: null };
  }
  try {
    const payload = await selectDevice({ platform: selectedDevice.platform, serial: selectedDevice.serial });
    if (payload?.success === false) throw new Error(payload.message || "UIXT could not select this device.");
    return {
      selectedDevice: {
        ...selectedDevice,
        deviceUUID: typeof payload?.deviceUUID === "string" && payload.deviceUUID ? payload.deviceUUID : null,
        selectedAt: now(),
      },
      selectionRestoreError: null,
    };
  } catch (error) {
    return { selectedDevice: null, selectionRestoreError: error instanceof Error ? error.message : String(error) };
  }
}

export function markDeviceListStale(devices, error) {
  return {
    ...devices,
    deviceListStale: true,
    deviceListError: error instanceof Error ? error.message : String(error || "Device state requires a fresh scan."),
  };
}
