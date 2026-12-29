const UNCERTAIN_FAILURES = new Set(["device_disconnected", "timeout", "unknown", "history_persistence"]);

export function getUixtOutcomeAssessment(failureCategory) {
  if (UNCERTAIN_FAILURES.has(failureCategory)) {
    return {
      outcomeStatus: "verification_required",
      requiresVerification: true,
      message: failureCategory === "history_persistence"
        ? "设备操作可能已经执行，但操作历史未能可靠保存。请检查设备实际状态与历史记录，不要直接重放操作。"
        : "请求未能可靠返回，设备端可能已经执行。请重新连接并检查设备实际状态，不要直接重放操作。",
    };
  }
  return {
    outcomeStatus: "known_failed",
    requiresVerification: false,
    message: "当前失败可按错误信息处理；如设备状态异常，仍应先重新扫描设备。",
  };
}

export function validateUixtVerification(input) {
  const status = input?.status;
  if (!["confirmed_succeeded", "confirmed_not_applied", "unresolved"].includes(status)) {
    throw new Error("Verification status must be confirmed_succeeded, confirmed_not_applied, or unresolved.");
  }
  const note = input?.note ?? "";
  if (typeof note !== "string" || note.length > 500) throw new Error("Verification note must be a string of at most 500 characters.");
  return { status, note: note.trim() };
}
