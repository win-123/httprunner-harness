export async function reconcileUixtSessionSelection({
  store, previousDevice = null, nextDevice = null, processGeneration, reason = "device-list-refreshed",
} = {}) {
  if (!store || typeof store.open !== "function" || typeof store.closeActive !== "function" || typeof store.closeGeneration !== "function") {
    throw new TypeError("A UIXT device session store is required.");
  }
  const sameDevice = previousDevice && nextDevice
    && previousDevice.platform === nextDevice.platform && previousDevice.serial === nextDevice.serial;
  if (previousDevice && !sameDevice) {
    await store.closeActive({ device: previousDevice, reason: "device-no-longer-selected" });
  }
  if (!nextDevice) return null;
  return store.open({ device: nextDevice, mcpProcessGeneration: processGeneration, reason });
}

export async function closeUixtSessionsForMcpReconnect(store, previousGeneration, nextGeneration, { reason = "mcp-reconnected" } = {}) {
  if (previousGeneration == null || nextGeneration == null || previousGeneration === nextGeneration) return [];
  return store.closeGeneration(previousGeneration, {
    reason,
    details: { previousGeneration, nextGeneration },
  });
}
