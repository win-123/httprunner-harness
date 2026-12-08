export async function executeWorkflowSequence({
  preflight,
  engineService,
  resolveTestcase,
  cwd,
  signal,
  onEvent = () => {},
}) {
  if (!preflight || preflight.runnable !== true || !Array.isArray(preflight.steps) || !preflight.steps.length) {
    throw new Error("A successful workflow execution preflight is required.");
  }
  if (!engineService || typeof engineService.executeCommand !== "function") {
    throw new TypeError("A managed HttpRunner engine service is required.");
  }
  if (typeof resolveTestcase !== "function") throw new TypeError("A workspace testcase resolver is required.");

  const results = [];
  let exitCode = 0;
  let childSignal = null;
  let status = "succeeded";

  for (const [index, step] of preflight.steps.entries()) {
    if (signal?.aborted) {
      status = "cancelled";
      for (const pending of preflight.steps.slice(index)) {
        results.push({ nodeId: pending.nodeId, title: pending.title, status: "skipped", exitCode: null, signal: null });
      }
      break;
    }

    const startedAt = new Date().toISOString();
    onEvent({ type: "step-start", nodeId: step.nodeId, title: step.title, index, total: preflight.steps.length, at: startedAt });
    let resolved;
    try {
      resolved = await resolveTestcase(step.args?.[1]);
      if (!resolved || typeof resolved.relative !== "string" || !resolved.relative) {
        throw new Error("Workspace testcase resolver returned an invalid relative path.");
      }
      const args = [resolved.relative, ...(step.args || []).slice(2)];
      const execution = await engineService.executeCommand("run", args, {
        cwd,
        signal,
        onOutput: output => onEvent({ type: "log", nodeId: step.nodeId, ...output }),
        onState: state => onEvent({ type: "step-status", nodeId: step.nodeId, ...state }),
      });
      const finishedAt = new Date().toISOString();
      const stepResult = {
        nodeId: step.nodeId, title: step.title, testcase: resolved.relative,
        status: execution.status, exitCode: execution.exitCode, signal: execution.signal,
        startedAt, finishedAt, durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)),
      };
      results.push(stepResult);
      onEvent({ type: "step-complete", ...stepResult });
      if (execution.status === "cancelled" || signal?.aborted) {
        status = "cancelled";
        exitCode = execution.exitCode;
        childSignal = execution.signal;
        for (const pending of preflight.steps.slice(index + 1)) {
          results.push({ nodeId: pending.nodeId, title: pending.title, status: "skipped", exitCode: null, signal: null });
        }
        break;
      }
      if (execution.status !== "succeeded") {
        status = "failed";
        exitCode = execution.exitCode ?? 1;
        childSignal = execution.signal;
        for (const pending of preflight.steps.slice(index + 1)) {
          results.push({ nodeId: pending.nodeId, title: pending.title, status: "skipped", exitCode: null, signal: null });
        }
        break;
      }
    } catch (error) {
      const finishedAt = new Date().toISOString();
      const stepResult = {
        nodeId: step.nodeId, title: step.title, status: signal?.aborted ? "cancelled" : "failed",
        exitCode: null, signal: null, error: error.message,
        startedAt, finishedAt, durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)),
      };
      results.push(stepResult);
      onEvent({ type: "step-complete", ...stepResult });
      status = signal?.aborted ? "cancelled" : "failed";
      exitCode = status === "failed" ? 1 : null;
      for (const pending of preflight.steps.slice(index + 1)) {
        results.push({ nodeId: pending.nodeId, title: pending.title, status: "skipped", exitCode: null, signal: null });
      }
      break;
    }
  }

  return { status, exitCode: status === "succeeded" ? 0 : exitCode, signal: childSignal, steps: results };
}
