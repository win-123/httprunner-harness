export function prepareInterruptedUixtVerification(workflow, stepId, decision, note = "", verifiedAt = new Date().toISOString()) {
  if (!workflow || workflow.status !== "interrupted" || !Array.isArray(workflow.steps)) return { status: "not_verifiable" };
  if (!["confirmed_succeeded", "confirmed_not_applied", "unresolved"].includes(decision)
    || typeof note !== "string" || note.length > 500
    || typeof verifiedAt !== "string" || !Number.isFinite(Date.parse(verifiedAt))) return { status: "invalid" };
  const currentStep = workflow.steps.find(item => item.id === stepId);
  if (!currentStep) return { status: "not_verifiable" };
  if (currentStep.verification) {
    const previousDecision = currentStep.verification.decision;
    const same = previousDecision === decision && currentStep.verification.note === note.trim();
    if (same) return { status: "unchanged", workflow };
    // "Unresolved" is explicitly provisional: a later device inspection may
    // establish the outcome. Once a definitive decision is recorded, it is
    // immutable so a stale client cannot silently rewrite the audit trail.
    if (previousDecision !== "unresolved" || decision === "unresolved") return { status: "conflict" };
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


export async function persistInterruptedUixtVerification({ workflow, stepId, decision, note = "", verifiedAt, save }) {
  if (typeof save !== "function") throw new TypeError("save must be a function.");
  const prepared = prepareInterruptedUixtVerification(workflow, stepId, decision, note, verifiedAt);
  if (prepared.status !== "prepared") return prepared;
  // The caller must not publish the candidate into live history until this
  // durable write completes. A rejected write leaves the original untouched.
  await save(prepared.workflow);
  return prepared;
}
