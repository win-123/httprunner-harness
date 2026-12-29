/**
 * Register a run only when its history snapshot is durable.
 * A failed write rolls back the in-memory entry so it cannot be scheduled
 * without a recoverable history record.
 */
export async function registerRunHistoryEntry({ runs, run, persist }) {
  if (!(runs instanceof Map)) throw new TypeError("runs must be a Map.");
  if (!run || typeof run.id !== "string" || typeof persist !== "function") {
    throw new TypeError("run with an id and persist callback are required.");
  }
  if (runs.has(run.id)) throw new Error("Run is already registered.");

  runs.set(run.id, run);
  try {
    await persist([...runs.values()]);
  } catch (error) {
    if (runs.get(run.id) === run) runs.delete(run.id);
    if (error && typeof error === "object" && !Number.isInteger(error.statusCode)) {
      error.statusCode = 500;
    }
    throw error;
  }
  return run;
}
