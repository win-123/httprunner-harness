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

export function parseHttpRunnerSummary(input) {
  const summary = typeof input === "string" ? JSON.parse(input) : input;
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) throw new TypeError("HttpRunner summary must be a JSON object.");
  const stat = summary.stat && typeof summary.stat === "object" ? summary.stat : {};
  const testcaseStat = stat.testcases && typeof stat.testcases === "object" ? stat.testcases : {};
  const teststepStat = stat.teststeps && typeof stat.teststeps === "object" ? stat.teststeps : {};
  const details = Array.isArray(summary.details) ? summary.details : [];
  const cases = details.map((item, caseIndex) => {
    const records = Array.isArray(item?.records) ? item.records : [];
    const steps = records.map((step, stepIndex) => {
      const data = step?.data && typeof step.data === "object" ? step.data : null;
      const reqResps = data?.req_resps && typeof data.req_resps === "object" ? data.req_resps : null;
      const validators = Array.isArray(data?.validators) ? data.validators : [];
      const actions = Array.isArray(step?.actions) ? step.actions : [];
      return {
        id: String(step?.identifier ?? stepIndex),
        name: typeof step?.name === "string" ? step.name : null,
        type: typeof step?.step_type === "string" ? step.step_type : "unknown",
        status: step?.success === true ? "passed" : step?.success === false ? "failed" : "unknown",
        durationMs: typeof step?.elapsed_ms === "number" ? step.elapsed_ms : null,
        startTime: typeof step?.start_time === "number" ? step.start_time : null,
        contentSize: typeof step?.content_size === "number" ? step.content_size : null,
        httpStat: step?.httpstat && typeof step.httpstat === "object" ? step.httpstat : null,
        request: reqResps?.request ?? null,
        response: reqResps?.response ?? null,
        validations: validators.map((validator, validationIndex) => ({
          id: String(validationIndex),
          checkValue: validator?.check_value ?? null,
          checkResult: validator?.check_result ?? null,
          check: validator?.check ?? null,
          assertion: validator?.assert ?? null,
          expected: validator?.expect ?? null,
          message: validator?.msg ?? null,
          status: typeof validator?.check_result === "string" && /fail|error/i.test(validator.check_result) ? "failed"
            : typeof validator?.check_result === "string" && /success|pass/i.test(validator.check_result) ? "passed" : "unknown",
          raw: validator,
        })),
        extracted: step?.export_vars && typeof step.export_vars === "object" ? step.export_vars : null,
        actions: actions.map((action, actionIndex) => ({
          id: String(actionIndex),
          name: action?.method ?? action?.name ?? action?.action ?? null,
          params: action?.params ?? null,
          options: action?.options ?? null,
          startTime: typeof action?.start_time === "number" ? action.start_time : null,
          durationMs: typeof action?.elapsed_ms === "number" ? action.elapsed_ms : null,
          error: action?.error ?? null,
          request: action?.request ?? null,
          response: action?.response ?? null,
          raw: action,
        })),
        data,
        attachments: step?.attachments ?? null,
        raw: step,
      };
    });
    return {
      id: String(item?.case_id ?? caseIndex),
      name: typeof item?.name === "string" ? item.name : null,
      status: item?.success === true ? "passed" : item?.success === false ? "failed" : "unknown",
      startedAt: item?.time?.start_at ?? null,
      durationMs: typeof item?.time?.duration === "number" ? item.time.duration * 1000 : null,
      totals: {
        steps: {
          total: Number.isFinite(item?.stat?.total) ? item.stat.total : steps.length,
          passed: Number.isFinite(item?.stat?.successes) ? item.stat.successes : steps.filter(step => step.status === "passed").length,
          failed: Number.isFinite(item?.stat?.failures) ? item.stat.failures : steps.filter(step => step.status === "failed").length,
        },
      },
      steps,
      configVars: item?.in_out?.config_vars ?? null,
      exportVars: item?.in_out?.export_vars ?? null,
      logs: Array.isArray(item?.logs) ? item.logs : [],
      raw: item,
    };
  });
  const sum = (key, fallback) => Number.isFinite(testcaseStat[key]) ? testcaseStat[key] : fallback;
  const stepSum = (key, fallback) => Number.isFinite(teststepStat[key]) ? teststepStat[key] : fallback;
  return {
    success: typeof summary.success === "boolean" ? summary.success : null,
    status: summary.success === true ? "passed" : summary.success === false ? "failed" : "unknown",
    startedAt: summary.time?.start_at ?? null,
    durationMs: typeof summary.time?.duration === "number" ? summary.time.duration * 1000 : null,
    platform: summary.platform ?? null,
    totals: {
      testcases: {
        total: sum("total", cases.length),
        passed: sum("success", cases.filter(item => item.status === "passed").length),
        failed: sum("fail", cases.filter(item => item.status === "failed").length),
      },
      teststeps: {
        total: stepSum("total", cases.reduce((n, item) => n + item.steps.length, 0)),
        passed: stepSum("successes", cases.reduce((n, item) => n + item.steps.filter(step => step.status === "passed").length, 0)),
        failed: stepSum("failures", cases.reduce((n, item) => n + item.steps.filter(step => step.status === "failed").length, 0)),
        actions: teststepStat.actions && typeof teststepStat.actions === "object" ? teststepStat.actions : {},
      },
    },
    cases,
    raw: summary,
  };
}
