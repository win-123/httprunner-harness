const ACTIVE_WORKFLOW_STATUSES = new Set(["queued", "running", "paused", "cancelling"]);

export async function cancelUixtWorkflowsForShutdown(manager) {
  const active = manager.list().filter(workflow => ACTIVE_WORKFLOW_STATUSES.has(workflow.status));
  const cancellations = await Promise.allSettled(active.map(workflow => manager.cancel(workflow.id)));
  return {
    workflowIds: active.map(workflow => workflow.id),
    persistenceErrors: cancellations.flatMap((result, index) => result.status === "rejected"
      ? [{ workflowId: active[index].id, error: String(result.reason?.message || result.reason).slice(0, 500) }]
      : []),
  };
}

export async function waitForUixtWorkflowsAfterShutdown(manager, workflowIds) {
  const results = await Promise.allSettled(workflowIds.map(id => manager.wait(id)));
  return results.flatMap((result, index) => result.status === "rejected"
    ? [{ workflowId: workflowIds[index], error: String(result.reason?.message || result.reason).slice(0, 500) }]
    : []);
}
