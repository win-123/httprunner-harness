const pick = (...values) => values.find(value => value !== undefined && value !== null);
const asText = value => typeof value === "string" ? value : value == null ? null : JSON.stringify(value);

function classify(record) {
  const type = String(pick(record.type, record.event, record.action, record.name, "")).toLowerCase();
  if (/assert|check/.test(type)) return "assertion";
  if (/request|response|http/.test(type) || record.request || record.response) return "http";
  if (/extract|variable|export/.test(type) || record.extracted || record.variables) return "extraction";
  if (/step|testcase|case/.test(type) || record.step || record.testcase) return "step";
  if (/summary|result|finish|complete/.test(type) || record.successes !== undefined || record.failures !== undefined) return "summary";
  return "event";
}

export function normalizeHttpRunnerRecord(record, index = 0) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    return { id: String(index), kind: "log", status: "unknown", message: asText(record), raw: record };
  }
  const kind = classify(record);
  const statusValue = String(pick(record.status, record.result, record.outcome, "")).toLowerCase();
  const successValue = pick(record.success, record.passed, record.ok);
  const status = successValue === true || /^(success|succeeded|passed|pass|ok)$/.test(statusValue) ? "passed"
    : successValue === false || /^(failure|failed|error|fail)$/.test(statusValue) ? "failed"
    : "unknown";
  const request = record.request && typeof record.request === "object" ? record.request : null;
  const response = record.response && typeof record.response === "object" ? record.response : null;
  const assertions = Array.isArray(record.assertions) ? record.assertions : Array.isArray(record.checks) ? record.checks : [];
  const extracted = pick(record.extracted, record.variables, record.exports);
  return {
    id: String(pick(record.id, record.uuid, record.step_id, index)),
    kind, status,
    name: asText(pick(record.name, record.step, record.testcase, record.title)),
    message: asText(pick(record.message, record.msg, record.error, record.detail)),
    durationMs: typeof pick(record.duration_ms, record.durationMs, record.elapsed_ms) === "number" ? pick(record.duration_ms, record.durationMs, record.elapsed_ms) : null,
    request: request ? { method: asText(request.method), url: asText(pick(request.url, request.address)), headers: request.headers ?? null, body: pick(request.body, request.data) ?? null } : null,
    response: response ? { statusCode: pick(response.status_code, response.statusCode, response.status), headers: response.headers ?? null, body: pick(response.body, response.data) ?? null } : null,
    assertions: assertions.map((item, assertionIndex) => ({
      id: String(pick(item.id, assertionIndex)),
      status: item.success === true || item.passed === true ? "passed" : item.success === false || item.passed === false ? "failed" : "unknown",
      name: asText(pick(item.name, item.check, item.description)),
      expected: pick(item.expected) ?? null,
      actual: pick(item.actual) ?? null,
      message: asText(pick(item.message, item.error)),
    })),
    extracted: extracted && typeof extracted === "object" ? extracted : null,
    raw: record,
  };
}

export function parseHttpRunnerOutput(output) {
  if (typeof output !== "string") throw new TypeError("HttpRunner output must be a string.");
  const records = [];
  const unparsed = [];
  for (const [index, line] of output.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      records.push(normalizeHttpRunnerRecord(parsed, records.length));
    } catch {
      unparsed.push({ line: index + 1, message: trimmed });
    }
  }
  const assertions = records.flatMap(record => record.assertions);
  const failures = records.filter(record => record.status === "failed").length + assertions.filter(item => item.status === "failed").length;
  const passed = records.filter(record => record.status === "passed").length + assertions.filter(item => item.status === "passed").length;
  return { records, unparsed, totals: { records: records.length, passed, failed: failures, assertions: assertions.length } };
}
