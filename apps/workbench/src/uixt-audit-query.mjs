const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 5000;
const MAX_EXPORT = 5000;
const SENSITIVE_FIELD = /(?:password|passwd|passphrase|token|secret|authorization|cookie|api[-_]?key|credential|private[-_]?key|access[-_]?key|signing[-_]?key|encryption[-_]?key)/i;
const INLINE_SECRET = /(password|passwd|passphrase|token|secret|authorization|cookie|api[-_]?key|credential|private[-_]?key|access[-_]?key|signing[-_]?key|encryption[-_]?key)(["'\s:=]+)([^,\s"'&]+)/gi;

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

function safeCell(value) {
  let text;
  try {
    text = value == null ? "" : typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    text = "[UNSERIALIZABLE]";
  }
  if (text === undefined) text = "";
  // Prevent spreadsheet formula execution when an exported CSV is opened.
  if (/^[\s]*[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function timestamp(value, name) {
  if (value == null || value === "") return null;
  if (typeof value !== "string"
    || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(value)) {
    throw new Error(name + " must be a valid ISO date.");
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error(name + " must be a valid ISO date.");
  const datePart = value.slice(0, 10);
  const [year, month, day] = datePart.split("-").map(Number);
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  if (calendarDate.getUTCFullYear() !== year
    || calendarDate.getUTCMonth() !== month - 1
    || calendarDate.getUTCDate() !== day) {
    throw new Error(name + " must be a valid ISO date.");
  }
  return parsed;
}

export function queryUixtAuditRecords(runs, params = {}) {
  const from = timestamp(params.from, "from");
  const to = timestamp(params.to, "to");
  if (from != null && to != null && from > to) throw new Error("from must be earlier than or equal to to.");
  const limitValue = params.limit == null || params.limit === "" ? DEFAULT_LIMIT : Number(params.limit);
  const offsetValue = params.offset == null || params.offset === "" ? 0 : Number(params.offset);
  if (!Number.isInteger(limitValue) || limitValue < 1 || limitValue > MAX_EXPORT) throw new Error("limit must be an integer between 1 and 5000.");
  if (!Number.isInteger(offsetValue) || offsetValue < 0 || offsetValue > 1_000_000) throw new Error("offset must be a non-negative integer.");
  const tool = typeof params.tool === "string" ? params.tool.trim().toLowerCase() : "";
  const risk = typeof params.risk === "string" ? params.risk.trim().toLowerCase() : "";
  const outcome = typeof params.outcome === "string" ? params.outcome.trim().toLowerCase() : "";
  const serial = typeof params.serial === "string" ? params.serial.trim().toLowerCase() : "";
  const workflowById = new Map(
    (Array.isArray(params.workflows) ? params.workflows : [])
      .filter(workflow => workflow && typeof workflow.id === "string")
      .map(workflow => [workflow.id, workflow]),
  );
  const records = [];
  for (const run of Array.isArray(runs) ? runs : []) {
    const audit = run?.kind === "uixt" ? run.uixt?.audit : null;
    if (!audit || typeof audit !== "object" || Array.isArray(audit)) continue;
    const safeAudit = sanitizeAuditValue(audit);
    const requestedAt = audit.requestedAt || run.startedAt || null;
    const at = requestedAt ? Date.parse(requestedAt) : NaN;
    if (from != null && (!Number.isFinite(at) || at < from)) continue;
    if (to != null && (!Number.isFinite(at) || at > to)) continue;
    if (tool && !String(audit.action || run.toolName || "").toLowerCase().includes(tool)) continue;
    if (risk && String(audit.riskLevel || "").toLowerCase() !== risk) continue;
    if (outcome && String(audit.outcome || run.status || "").toLowerCase() !== outcome) continue;
    if (serial && !String(audit.device?.serial || run.device?.serial || "").toLowerCase().includes(serial)) continue;
    const workflowId = audit.before?.workflowId ?? null;
    const workflowStepId = audit.before?.workflowStepId ?? null;
    const workflowStep = workflowId && workflowStepId
      ? workflowById.get(workflowId)?.steps?.find(step => step.id === workflowStepId)
      : null;
    records.push({
      ...safeAudit,
      operationId: audit.operationId || run.id,
      requestId: audit.requestId || run.requestId || null,
      action: audit.action || run.toolName || null,
      outcome: audit.outcome || run.status || "running",
      requestedAt,
      finishedAt: audit.finishedAt || run.finishedAt || null,
      workflowId,
      workflowStepId,
      workflowStepStatus: workflowStep?.status ?? null,
      verification: workflowStep?.verification ? sanitizeAuditValue(workflowStep.verification) : null,
    });
  }
  records.sort((a, b) => {
    const byDate = String(b.requestedAt || "").localeCompare(String(a.requestedAt || ""));
    return byDate || String(a.operationId || "").localeCompare(String(b.operationId || ""));
  });
  const total = records.length;
  const limit = Math.min(limitValue, MAX_LIMIT);
  return { total, limit, offset: offsetValue, records: records.slice(offsetValue, offsetValue + limit) };
}

export function renderUixtAuditCsv(records) {
  const columns = ["operationId", "requestId", "action", "riskLevel", "outcome", "requestedAt", "finishedAt", "platform", "serial", "workflowId", "workflowStepId", "workflowStepStatus", "verification", "arguments", "before", "after"];
  const rows = [columns.map(safeCell).join(",")];
  for (const input of Array.isArray(records) ? records : []) {
    const record = sanitizeAuditValue(input);
    const values = [
      record.operationId, record.requestId, record.action, record.riskLevel, record.outcome,
      record.requestedAt, record.finishedAt, record.device?.platform, record.device?.serial,
      record.workflowId, record.workflowStepId, record.workflowStepStatus, record.verification,
      record.arguments, record.before, record.after,
    ];
    rows.push(values.map(safeCell).join(","));
  }
  return rows.join("\r\n") + "\r\n";
}
