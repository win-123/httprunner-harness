const READ_ONLY = /^(?:list|query|get|read|inspect|describe|find|search|check|dump)_/i;
const HIGH_RISK = /(?:^|[^a-z])(?:delete|remove|uninstall|reset|wipe|format|clear|factory|shutdown|reboot|restart|lock|unlock|install|launch|purchase|pay|send|submit|confirm|grant|revoke|permission|credential|account|transaction)(?:$|[^a-z])/i;
const INTERACTION = /(?:click|tap|press|type|input|swipe|scroll|drag|long_press|back|home|open|close|navigate|gesture|touch)/i;

export function classifyUixtRisk(toolName, description = "") {
  const name = String(toolName || "");
  if (HIGH_RISK.test(name) || /irreversible|destructive|payment|purchase|credential|permission/i.test(description)) return "high";
  if (READ_ONLY.test(name)) return "read_only";
  if (INTERACTION.test(name)) return "normal";
  return "high";
}

export function createUixtAuditRecord({ operationId, toolName, riskLevel, device, arguments: args, connection, requestedAt = new Date().toISOString() }) {
  return {
    operationId,
    action: toolName,
    riskLevel,
    requestedAt,
    device: device ? { platform: device.platform, serial: device.serial } : null,
    arguments: args,
    before: connection,
    after: null,
    outcome: "running",
  };
}

export function finalizeUixtAudit(record, { outcome, connection, finishedAt = new Date().toISOString() }) {
  return { ...record, outcome, finishedAt, after: connection };
}

export function requiresUixtRiskConfirmation(toolName, description = "", confirmed = false) {
  return classifyUixtRisk(toolName, description) === "high" && confirmed !== true;
}

export function getUixtAuditOutcome(assessment) {
  return assessment?.requiresVerification === true ? "verification_required" : "failed";
}

export async function persistUixtRunHistory(save, runs) {
  try {
    await save(runs);
    return { persisted: true };
  } catch (error) {
    if (error && typeof error === "object") error.runHistoryPersistenceFailure = true;
    throw error;
  }
}
