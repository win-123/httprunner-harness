export function createUixtRequestGuard({ maxEntries = 1000 } = {}) {
  if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new Error("maxEntries must be a positive integer.");
  const seen = new Map();
  return {
    claim(requestId) {
      if (typeof requestId !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(requestId)) {
        throw new Error("A valid UIXT requestId is required.");
      }
      if (seen.has(requestId)) return false;
      seen.set(requestId, Date.now());
      while (seen.size > maxEntries) seen.delete(seen.keys().next().value);
      return true;
    },
    has(requestId) { return seen.has(requestId); },
    get size() { return seen.size; },
  };
}
