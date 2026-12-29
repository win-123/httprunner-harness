const READ_ONLY = /^(?:list|query|get|read|inspect|describe|find|search|check|dump)_/i;
const HIGH_RISK = /(?:^|[^a-z])(?:delete|remove|uninstall|reset|wipe|format|clear|factory|shutdown|reboot|restart|lock|unlock|install|launch|purchase|pay|send|submit|confirm|grant|revoke|permission|credential|account|transaction)(?:$|[^a-z])/i;
const INTERACTION = /(?:click|tap|press|type|input|swipe|scroll|drag|long_press|back|home|open|close|navigate|gesture|touch)/i;
const SENSITIVE_FIELD = /(?:password|passwd|passphrase|token|secret|authorization|cookie|api[-_]?key|credential|private[-_]?key|access[-_]?key|signing[-_]?key|encryption[-_]?key)/i;
const INLINE_SECRET = /(password|passwd|passphrase|token|secret|authorization|cookie|api[-_]?key|credential|private[-_]?key|access[-_]?key|signing[-_]?key|encryption[-_]?key)(["'\s:=]+)([^,\s"'&]+)/gi;
const VALID_RISKS = new Set(["read_only", "normal", "high"]);
const VALID_OUTCOMES = new Set(["succeeded", "failed", "verification_required"]);

function sanitizeAuditValue(value, key = "", depth = 0, seen = new WeakSet()) {
  if (SENSITIVE_FIELD.test(key)) return "[REDACTED]";
  if (depth > 6) return "[TRUNCATED]";
  if (typeof value === "string") return value.slice(0, 4000).replace(INLINE_SECRET, "$1$2[REDACTED]");
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return String(value);
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);
  if (Array.isArray(value)) return value.slice(0, 50).map(item => sanitizeAuditValue(item, "", depth + 1, seen));
  return Object.fromEntries(Object.entries(value).slice(0, 100)
    .map(([name, item]) => [name, sanitizeAuditValue(item, name, depth + 1, seen)]));
}

export function classifyUixtRisk(toolName, description = "") {
  const name = String(toolName || "");
  if (HIGH_RISK.test(name) || /irreversible|destructive|payment|purchase|credential|permission/i.test(description)) return "high";
  if (READ_ONLY.test(name)) return "read_only";
  if (INTERACTION.test(name)) return "normal";
  return "high";
}

export function createUixtAuditRecord({ operationId, toolName, riskLevel, device, arguments: args, connection, requestedAt = new Date().toISOString() } = {}) {
  if (typeof operationId !== "string" || !operationId.trim()) throw new TypeError("UIXT audit operationId is required.");
  if (typeof toolName !== "string" || !toolName.trim()) throw new TypeError("UIXT audit toolName is required.");
  if (!VALID_RISKS.has(riskLevel)) throw new TypeError("UIXT audit riskLevel is invalid.");
  if (typeof requestedAt !== "string" || !Number.isFinite(Date.parse(requestedAt))) throw new TypeError("UIXT audit requestedAt must be a valid timestamp.");
  return {
    operationId: operationId.slice(0, 128),
    action: toolName.slice(0, 200),
    riskLevel,
    requestedAt,
    device: device && typeof device === "object" ? {
      platform: typeof device.platform === "string" ? device.platform.slice(0, 40) : null,
      serial: typeof device.serial === "string" ? device.serial.slice(0, 200) : null,
    } : null,
    arguments: sanitizeAuditValue(args ?? {}),
    before: sanitizeAuditValue(connection ?? null),
    after: null,
    outcome: "running",
  };
}

export function finalizeUixtAudit(record, { outcome, connection, finishedAt = new Date().toISOString() } = {}) {
  if (!record || typeof record !== "object" || Array.isArray(record)) throw new TypeError("UIXT audit record must be an object.");
  if (!VALID_OUTCOMES.has(outcome)) throw new TypeError("UIXT audit outcome is invalid.");
  if (typeof finishedAt !== "string" || !Number.isFinite(Date.parse(finishedAt))) throw new TypeError("UIXT audit finishedAt must be a valid timestamp.");
  return { ...record, outcome, finishedAt, after: sanitizeAuditValue(connection ?? null) };
}

export function requiresUixtRiskConfirmation(toolName, description = "", confirmed = false) {
  return classifyUixtRisk(toolName, description) === "high" && confirmed !== true;
}

export function applyUixtHistoryPersistenceFailure(run, error, { finishedAt = new Date().toISOString() } = {}) {
  if (!run || typeof run !== "object" || !run.uixt || typeof run.uixt !== "object") {
    throw new TypeError("A UIXT run is required.");
  }
  const message = String(error?.message || error || "UIXT operation history could not be saved.").slice(0, 1000);
  const assessment = {
    outcomeStatus: "verification_required",
    requiresVerification: true,
    message: "设备操作可能已经执行，但操作历史未能可靠保存。请检查设备实际状态与历史记录，不要直接重放操作。",
  };
  run.status = "failed";
  run.uixt.error ??= message;
  run.uixt.failureCategory = "history_persistence";
  run.uixt.recoveryHint = "设备操作可能已经执行，但操作历史未能可靠保存。请先检查设备实际状态与历史记录，确认后再决定是否重试。";
  run.uixt.outcomeAssessment = assessment;
  run.uixt.historyPersistenceError = message;
  run.uixt.verification = { status: "verification_required", requestedAt: finishedAt, note: "" };
  run.finishedAt = finishedAt;
  run.exitCode = 1;
  run.signal = null;
  if (run.startedAt) run.durationMs = Math.max(0, Date.parse(finishedAt) - Date.parse(run.startedAt));
  if (run.uixt.audit) {
    run.uixt.audit = finalizeUixtAudit(run.uixt.audit, {
      outcome: "verification_required",
      connection: run.uixt.audit.after ?? run.uixt.audit.before ?? null,
      finishedAt,
    });
  }
  if (error && typeof error === "object") error.uixtOutcomeAssessment = assessment;
  return assessment;
}

export function getUixtAuditOutcome(assessment) {
  return assessment?.requiresVerification === true ? "verification_required" : "failed";
}

export async function persistUixtRunHistory(save, runs, onFailure) {
  try {
    await save(runs);
    return { persisted: true };
  } catch (error) {
    // A UIXT operation must not remain visible as running when its intent
    // snapshot failed: the MCP action has not been invoked at this point.
    try {
      onFailure?.(error);
    } catch {}
    // Storage failures are server errors, not malformed client requests.
    // Wrap rather than mutating the original error: it may be frozen/non-extensible.
    const persistenceError = new Error(
      error?.message || "Could not persist UIXT run history.",
      { cause: error },
    );
    persistenceError.statusCode = 500;
    persistenceError.runHistoryPersistenceFailure = true;
    throw persistenceError;
  }
}

export function createUixtVerificationSnapshot(runs, runId, verification) {
  if (!Array.isArray(runs) || typeof runId !== "string" || !runId
    || !verification || typeof verification !== "object" || Array.isArray(verification)) {
    throw new TypeError("A run history, run ID, and verification record are required.");
  }
  let found = false;
  const snapshot = runs.map(run => {
    if (run?.id !== runId) return run;
    found = true;
    return { ...run, uixt: { ...(run.uixt ?? {}), verification: { ...verification } } };
  });
  return found ? snapshot : null;
}
