export async function persistRunCompletion(run, { code, signal, persist, now = () => new Date() }) {
  if (!run || typeof persist !== "function") {
    throw new TypeError("A run and persistence function are required.");
  }

  const previous = {
    finishedAt: run.finishedAt,
    durationMs: run.durationMs,
    exitCode: run.exitCode,
    signal: run.signal,
  };
  run.finishedAt = now().toISOString();
  run.durationMs = Math.max(0, Date.parse(run.finishedAt) - Date.parse(run.startedAt));
  run.exitCode = code;
  run.signal = signal;

  try {
    await persist();
  } catch (error) {
    run.finishedAt = previous.finishedAt;
    run.durationMs = previous.durationMs;
    run.exitCode = previous.exitCode;
    run.signal = previous.signal;
    throw error;
  }
}
