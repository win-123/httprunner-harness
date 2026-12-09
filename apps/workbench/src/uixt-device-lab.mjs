import { summarizeUixtQuality } from "./uixt-quality.mjs";

export function summarizeUixtDeviceLab({
  devices,
  selectedDevice = null,
  mcpStatus,
  history = [],
  now = Date.now(),
  maxAgeMs = 30_000,
}) {
  const nowMs = typeof now === "string" ? Date.parse(now) : now;
  const refreshedAtMs = devices?.refreshedAt ? Date.parse(devices.refreshedAt) : NaN;
  const generationMatches = devices?.mcpProcessGeneration === mcpStatus?.processGeneration;
  const ageMs = Number.isFinite(refreshedAtMs) ? Math.max(0, nowMs - refreshedAtMs) : null;
  const stale = Boolean(devices?.deviceListStale)
    || !Number.isFinite(refreshedAtMs)
    || !generationMatches
    || ageMs > maxAgeMs;
  const mcpReady = mcpStatus?.state === "ready";
  const quality = summarizeUixtQuality(history);
  const metrics = new Map(quality.devices.map(item => [item.platform + ":" + item.serial, item]));
  const found = [
    ...(devices?.androidDevices || []).map(serial => ({ platform: "android", serial, discovered: true })),
    ...(devices?.iosDevices || []).map(serial => ({ platform: "ios", serial, discovered: true })),
  ];
  if (selectedDevice && !found.some(item => item.platform === selectedDevice.platform && item.serial === selectedDevice.serial)) {
    found.push({ platform: selectedDevice.platform, serial: selectedDevice.serial, discovered: false });
  }
  const entries = found.map(item => {
    const key = item.platform + ":" + item.serial;
    const stats = metrics.get(key);
    const selected = selectedDevice?.platform === item.platform && selectedDevice?.serial === item.serial;
    return {
      ...item,
      selected,
      state: !mcpReady ? "mcp_unavailable" : stale ? "stale" : item.discovered ? "online" : "offline",
      operations: stats?.total || 0,
      successful: stats?.successful || 0,
      failed: stats?.failed || 0,
      successRate: stats?.successRate ?? null,
      averageDurationMs: stats?.averageDurationMs ?? null,
    };
  });
  const state = !mcpReady ? "mcp_unavailable"
    : stale ? "stale"
      : entries.length === 0 ? "no_devices"
        : entries.some(item => item.selected && item.state === "offline") ? "selected_offline"
          : "ready";
  return {
    state,
    checkedAt: devices?.refreshedAt || null,
    ageMs,
    maxAgeMs,
    processGeneration: mcpStatus?.processGeneration ?? null,
    stale,
    devices: entries,
    summary: {
      total: entries.length,
      online: entries.filter(item => item.state === "online").length,
      offline: entries.filter(item => item.state === "offline").length,
      selected: entries.filter(item => item.selected).length,
    },
  };
}
