const ACTIVE_WORKFLOW_STATUSES = new Set(["queued", "running", "paused", "cancelling"]);

export async function cancelUixtWorkflowsForShutdown(manager) {
  const active = manager.list().filter(workflow => ACTIVE_WORKFLOW_STATUSES.has(workflow.status));
  await Promise.all(active.map(workflow => manager.cancel(workflow.id)));
  return active.map(workflow => workflow.id);
}

export async function waitForUixtWorkflowsAfterShutdown(manager, workflowIds) {
  await Promise.all(workflowIds.map(id => manager.wait(id)));
}
