export function createRunScheduler({ onTaskError } = {}) {
  const queue = [];
  const entries = new Map();
  let active = null;
  let closed = false;
  let draining = false;

  function drain() {
    if (draining || active || closed) return;
    draining = true;
    queueMicrotask(async () => {
      try {
        while (!closed && !active && queue.length) {
          const entry = queue.shift();
          if (entry.cancelled) continue;
          active = entry;
          entry.run.status = "starting";
          try {
            await entry.execute();
          } catch (error) {
            // A task failure must not escape the scheduler's drain microtask or
            // prevent later accepted runs from being promoted.
            entry.run.status = "failed";
            entry.run.error = error instanceof Error ? error.message : String(error);
            if (typeof onTaskError === "function") {
              try {
                await onTaskError(entry.run, error);
              } catch (handlingError) {
                entry.run.errorHandlingError = handlingError instanceof Error ? handlingError.message : String(handlingError);
              }
            }
          } finally {
            entries.delete(entry.run.id);
            if (active === entry) active = null;
          }
        }
      } finally {
        draining = false;
        if (!closed && !active && queue.length) drain();
      }
    });
  }

  function enqueue(run, execute) {
    if (closed) throw Object.assign(new Error("Run scheduler is shutting down."), { code: "RUN_SCHEDULER_CLOSED", statusCode: 503 });
    if (!run?.id || typeof execute !== "function") throw new TypeError("A run with an id and an execute function is required.");
    if (entries.has(run.id)) throw new Error("Run is already scheduled.");
    const entry = { run, execute, cancelled: false };
    entries.set(run.id, entry);
    run.status = "queued";
    queue.push(entry);
    drain();
    return { status: run.status, position: queue.length + (active ? 1 : 0) };
  }

  function cancel(id) {
    const entry = entries.get(id);
    if (!entry) return { cancelled: false, status: "not_found" };
    if (entry === active) {
      entry.run.controller?.abort();
      return { cancelled: true, status: "running" };
    }
    entry.cancelled = true;
    const index = queue.indexOf(entry);
    if (index >= 0) queue.splice(index, 1);
    entry.run.controller?.abort();
    entries.delete(id);
    return { cancelled: true, status: "queued", run: entry.run };
  }

  function close() {
    closed = true;
    const cancelled = queue.splice(0).filter(entry => {
      entry.cancelled = true;
      entries.delete(entry.run.id);
      entry.run.controller?.abort();
      return true;
    }).map(entry => entry.run);
    if (active) active.run.controller?.abort();
    return { cancelled, activeRun: active?.run ?? null };
  }

  function reopen() {
    if (active || queue.length) throw new Error("Cannot reopen a scheduler while work is still active.");
    closed = false;
  }

  return {
    enqueue,
    cancel,
    close,
    reopen,
    get size() { return entries.size; },
    get activeRunId() { return active?.run.id ?? null; },
    get queuedRunIds() { return queue.map(entry => entry.run.id); },
    getQueuePosition(id) {
      if (active?.run.id === id) return 0;
      const index = queue.findIndex(entry => entry.run.id === id);
      return index < 0 ? null : index + 1 + (active ? 1 : 0);
    },
    getSnapshot() {
      return { activeRunId: active?.run.id ?? null, queuedRunIds: queue.map(entry => entry.run.id), size: entries.size, closed };
    },
  };
}
