export async function recoverInterruptedUixtWorkflowHistory(history, { save, onError = () => {} } = {}) {
  if (!Array.isArray(history) || typeof save !== "function") {
    throw new TypeError("Workflow history and save callback are required.");
  }
  const result = { recovered: 0, failed: 0 };
  for (let index = 0; index < history.length; index += 1) {
    const stored = history[index];
    if (!stored || !["running", "queued", "paused", "cancelling"].includes(stored.status)) continue;
    const candidate = structuredClone(stored);
    candidate.status = "interrupted";
    candidate.error = "应用在工作流执行期间关闭。请先核实正在执行步骤的设备实际状态，再决定是否重新执行。";
    for (const step of candidate.steps) if (step.status === "running") step.status = "verification_required";
    try {
      await save(candidate);
      history[index] = candidate;
      result.recovered += 1;
    } catch (error) {
      result.failed += 1;
      try { onError(error, stored); } catch { /* Diagnostics must not block other recovery records. */ }
    }
  }
  return result;
}


export async function registerHistoricalUixtWorkflowForRecovery(manager, storedWorkflow) {
  if (!manager || typeof manager.get !== "function" || typeof manager.restoreInterrupted !== "function"
    || !storedWorkflow || typeof storedWorkflow.id !== "string") return null;
  const registered = manager.get(storedWorkflow.id);
  if (registered) return registered;
  if (!["interrupted", "paused"].includes(storedWorkflow.status)) return null;
  // A paused historical snapshot may be the result of a failed startup save.
  // Route it through the same validation and durable migration as interrupted data.
  const candidate = storedWorkflow.status === "paused"
    ? { ...structuredClone(storedWorkflow), status: "interrupted" }
    : storedWorkflow;
  return manager.restoreInterrupted(candidate);
}
