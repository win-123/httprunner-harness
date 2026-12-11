export function createWorkbenchHealthResponse({ now = () => new Date() } = {}) {
  const timestamp = now();
  if (!(timestamp instanceof Date) || Number.isNaN(timestamp.getTime())) {
    throw new TypeError("Health response clock must return a valid Date.");
  }
  return {
    status: "ok",
    service: "httprunner-harness-workbench",
    timestamp: timestamp.toISOString(),
  };
}
