export function prepareInterruptedUixtVerification(workflow, stepId, decision, note = "", verifiedAt = new Date().toISOString()) {
  if (!workflow || workflow.status !== "interrupted" || !Array.isArray(workflow.steps)) return { status: "not_verifiable" };
  if (!["confirmed_succeeded", "confirmed_not_applied", "unresolved"].includes(decision)
    || typeof note !== "string" || note.length > 500
    || typeof verifiedAt !== "string" || !Number.isFinite(Date.parse(verifiedAt))) return { status: "invalid" };
  const currentStep = workflow.steps.find(item => item.id === stepId);
  if (!currentStep) return { status: "not_verifiable" };
  if (currentStep.verification) {
    const same = currentStep.verification.decision === decision && currentStep.verification.note === note.trim();
    return same ? { status: "unchanged", workflow } : { status: "conflict" };
  }
  if (currentStep.status !== "verification_required") return { status: "not_verifiable" };
  const candidate = structuredClone(workflow);
  const step = candidate.steps.find(item => item.id === stepId);
  step.verification = { decision, note: note.trim(), verifiedAt };
  if (decision === "confirmed_succeeded") step.status = "succeeded";
  if (decision === "confirmed_not_applied") step.status = "verified_not_applied";
  return { status: "prepared", workflow: candidate };
}

export function canVerifyInterruptedUixtHistory(activeWorkflow, historicalWorkflow) {
  return !activeWorkflow && historicalWorkflow?.status === "interrupted";
}
