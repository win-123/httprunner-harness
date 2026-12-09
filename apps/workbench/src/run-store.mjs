import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const writeQueues = new Map();


export function sanitizeRunOutput(value) {
  if (typeof value !== "string") return "";
  return value.slice(-12000).replace(/(password|passwd|token|secret|authorization|cookie|api[-_]?key)(["'\s:=]+)([^,\s"'&]+)/gi, "$1$2[REDACTED]");
}

export function serializeRunHistory(runs) {
  if (!Array.isArray(runs)) return [];
  const seenIds = new Set();
  const validRuns = runs
    .filter(run => run && typeof run === "object" && !Array.isArray(run)
      && typeof run.id === "string" && run.id.trim()
      && typeof run.startedAt === "string" && Number.isFinite(Date.parse(run.startedAt)))
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .filter(run => {
      if (seenIds.has(run.id)) return false;
      seenIds.add(run.id);
      return true;
    });
  return validRuns.map(run => ({
    id: run.id,
    command: run.command || "run",
    status: run.finishedAt ? run.status : "interrupted",
    args: Array.isArray(run.args) ? run.args.filter(value => typeof value === "string") : [],
    startedAt: run.startedAt,
    finishedAt: run.finishedAt || null,
    exitCode: Number.isInteger(run.exitCode) ? run.exitCode : null,
    signal: typeof run.signal === "string" ? run.signal : null,
    reports: Array.isArray(run.reports) ? run.reports : [],
    reportDiscovery: run.reportDiscovery || "not_applicable",
    kind: run.kind === "uixt" ? "uixt" : "httprunner",
    ...(typeof run.parentRunId === "string" ? {
      parentRunId: run.parentRunId.slice(0, 64),
      rerunMode: ["full", "from-node"].includes(run.rerunMode) ? run.rerunMode : null,
      startNodeId: typeof run.startNodeId === "string" ? sanitizeRunOutput(run.startNodeId).slice(0, 64) : null,
    } : {}),
    ...(run.workflow && typeof run.workflow === "object" ? {
      workflow: {
        id: sanitizeRunOutput(run.workflow.id).slice(0, 64),
        name: sanitizeRunOutput(run.workflow.name).slice(0, 160),
      },
      workflowResults: Array.isArray(run.workflowResults) ? run.workflowResults.slice(0, 200).filter(step => step && typeof step === "object" && !Array.isArray(step)).map(step => ({
        nodeId: sanitizeRunOutput(step.nodeId).slice(0, 64),
        nodeType: ["request", "extract", "assert"].includes(step.nodeType) ? step.nodeType : null,
        title: sanitizeRunOutput(step.title).slice(0, 160),
        extractedNames: Array.isArray(step.extractedNames) ? step.extractedNames.slice(0, 50).filter(name => typeof name === "string").map(name => sanitizeRunOutput(name).slice(0, 64)) : [],
        assertion: step.assertion && typeof step.assertion === "object" ? {
          variable: sanitizeRunOutput(step.assertion.variable).slice(0, 64),
          operator: ["exists", "equals", "notEquals", "contains", "truthy"].includes(step.assertion.operator) ? step.assertion.operator : null,
          passed: step.assertion.passed === true,
        } : null,
        testcase: typeof step.testcase === "string" ? sanitizeRunOutput(step.testcase).slice(0, 1024) : null,
        status: ["succeeded", "failed", "cancelled", "timed_out", "skipped"].includes(step.status) ? step.status : "unknown",
        exitCode: Number.isInteger(step.exitCode) ? step.exitCode : null,
        signal: typeof step.signal === "string" ? step.signal.slice(0, 80) : null,
        startedAt: typeof step.startedAt === "string" ? step.startedAt : null,
        finishedAt: typeof step.finishedAt === "string" ? step.finishedAt : null,
        durationMs: Number.isFinite(step.durationMs) ? step.durationMs : null,
        error: typeof step.error === "string" ? sanitizeRunOutput(step.error).slice(0, 1000) : null,
      })) : [],
    } : {}),
    toolName: typeof run.toolName === "string" ? run.toolName : null,
    device: run.device && typeof run.device === "object" ? { platform: run.device.platform, serial: run.device.serial } : null,
    uixt: run.uixt && typeof run.uixt === "object" ? run.uixt : null,
    durationMs: Number.isFinite(run.durationMs) ? run.durationMs : null,
    error: typeof run.error === "string" ? sanitizeRunOutput(run.error).slice(0, 4000) : null,
    output: sanitizeRunOutput(run.output),
    resultDetails: run.resultDetails && typeof run.resultDetails === "object" ? {
      status: ["passed", "failed", "unknown"].includes(run.resultDetails.status) ? run.resultDetails.status : "unknown",
      durationMs: Number.isFinite(run.resultDetails.durationMs) ? run.resultDetails.durationMs : null,
      totals: run.resultDetails.totals && typeof run.resultDetails.totals === "object" ? run.resultDetails.totals : {},
      cases: Array.isArray(run.resultDetails.cases) ? run.resultDetails.cases.slice(0, 100).filter(item => item && typeof item === "object" && !Array.isArray(item)).map(item => ({
        id: String(item.id ?? ""), name: sanitizeRunOutput(item.name).slice(0, 240),
        status: ["passed", "failed", "unknown"].includes(item.status) ? item.status : "unknown",
        durationMs: Number.isFinite(item.durationMs) ? item.durationMs : null,
        steps: Array.isArray(item.steps) ? item.steps.slice(0, 200).filter(step => step && typeof step === "object" && !Array.isArray(step)).map(step => ({
          id: String(step.id ?? ""), name: sanitizeRunOutput(step.name).slice(0, 240),
          type: sanitizeRunOutput(step.type).slice(0, 40), status: ["passed", "failed", "unknown"].includes(step.status) ? step.status : "unknown",
          durationMs: Number.isFinite(step.durationMs) ? step.durationMs : null,
          request: step.request ? { method: sanitizeRunOutput(step.request.method).slice(0, 20), url: sanitizeRunOutput(step.request.url).slice(0, 500) } : null,
          response: step.response ? { statusCode: step.response.statusCode ?? null } : null,
          validations: Array.isArray(step.validations) ? step.validations.slice(0, 50).filter(v => v && typeof v === "object" && !Array.isArray(v)).map(v => ({ check: sanitizeRunOutput(v.check).slice(0, 100), assertion: sanitizeRunOutput(v.assertion).slice(0, 50), expected: v.expected ?? null, checkValue: v.checkValue ?? null, message: sanitizeRunOutput(v.message).slice(0, 300), status: ["passed", "failed", "unknown"].includes(v.status) ? v.status : "unknown" })) : [],
          actions: Array.isArray(step.actions) ? step.actions.slice(0, 50).filter(a => a && typeof a === "object" && !Array.isArray(a)).map(a => ({ name: sanitizeRunOutput(a.name).slice(0, 80), durationMs: Number.isFinite(a.durationMs) ? a.durationMs : null, error: sanitizeRunOutput(a.error).slice(0, 300) })) : [],
        })) : [],
      })) : [],
    } : null,
    resultSummary: run.resultSummary && typeof run.resultSummary === "object" ? {
      status: ["passed", "failed", "unknown"].includes(run.resultSummary.status) ? run.resultSummary.status : "unknown",
      totals: run.resultSummary.totals && typeof run.resultSummary.totals === "object" ? {
        records: Number.isFinite(run.resultSummary.totals.records) ? run.resultSummary.totals.records : 0,
        passed: Number.isFinite(run.resultSummary.totals.passed) ? run.resultSummary.totals.passed : 0,
        failed: Number.isFinite(run.resultSummary.totals.failed) ? run.resultSummary.totals.failed : 0,
        assertions: Number.isFinite(run.resultSummary.totals.assertions) ? run.resultSummary.totals.assertions : 0,
      } : { records: 0, passed: 0, failed: 0, assertions: 0 },
      records: Array.isArray(run.resultSummary.records) ? run.resultSummary.records.slice(-200).filter(item => item && typeof item === "object" && !Array.isArray(item)).map(item => ({
        id: String(item.id ?? ""), kind: String(item.kind ?? "event"), status: String(item.status ?? "unknown"),
        name: typeof item.name === "string" ? sanitizeRunOutput(item.name).slice(0, 240) : null,
        message: typeof item.message === "string" ? sanitizeRunOutput(item.message).slice(0, 1000) : null,
        durationMs: Number.isFinite(item.durationMs) ? item.durationMs : null,
      })) : [],
      failures: Array.isArray(run.resultSummary.failures) ? run.resultSummary.failures.slice(-100).filter(item => item && typeof item === "object" && !Array.isArray(item)).map(item => ({
        id: String(item.id ?? ""), kind: String(item.kind ?? "event"), status: "failed",
        name: typeof item.name === "string" ? sanitizeRunOutput(item.name).slice(0, 240) : null,
        message: typeof item.message === "string" ? sanitizeRunOutput(item.message).slice(0, 1000) : null,
        durationMs: Number.isFinite(item.durationMs) ? item.durationMs : null,
      })) : [],
      diagnostics: Array.isArray(run.resultSummary.diagnostics) ? run.resultSummary.diagnostics.slice(-30).filter(item => item && typeof item === "object" && !Array.isArray(item)).map(item => ({
        line: Number.isInteger(item.line) ? item.line : null,
        message: typeof item.message === "string" ? sanitizeRunOutput(item.message).slice(0, 1000) : "",
      })) : [],
    } : null,
  })).slice(0, 100);
}

async function writeRunHistorySnapshot(filePath, payload) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = filePath + "." + crypto.randomUUID() + ".tmp";
  const backupPath = filePath + ".bak";
  const backupTemporary = backupPath + "." + crypto.randomUUID() + ".tmp";
  try {
    await writeFile(temporary, payload, { encoding: "utf8", mode: 0o600 });
    try {
      await copyFile(filePath, backupTemporary);
      await rename(backupTemporary, backupPath);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await rename(temporary, filePath);
  } catch (error) {
    const { unlink } = await import("node:fs/promises");
    await Promise.all([
      unlink(temporary).catch(() => {}),
      unlink(backupTemporary).catch(() => {}),
    ]);
    throw error;
  }
}

export function saveRunHistory(filePath, runs) {
  const payload = JSON.stringify({ version: 1, runs: serializeRunHistory(runs) }, null, 2);
  const previous = writeQueues.get(filePath) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(() => writeRunHistorySnapshot(filePath, payload));
  writeQueues.set(filePath, next);
  return next.finally(() => {
    if (writeQueues.get(filePath) === next) writeQueues.delete(filePath);
  });
}

async function readValidHistory(filePath) {
  const parsed = JSON.parse(await readFile(filePath, "utf8"));
  if (parsed?.version !== 1 || !Array.isArray(parsed.runs)) throw new Error("Unsupported run history format");
  return serializeRunHistory(parsed.runs);
}


export function recoverInterruptedRun(run, recoveredAt = new Date().toISOString()) {
  if (run?.finishedAt) {
    return { ...run, events: [], clients: new Set(), controller: new AbortController() };
  }
  const recovered = {
    ...run,
    status: "interrupted",
    finishedAt: recoveredAt,
    recoveredFromInterruption: true,
    events: [],
    clients: new Set(),
    controller: new AbortController(),
  };
  if (run?.kind === "uixt") {
    const message = "应用在 UIXT 操作完成前退出。设备端是否已执行无法确定；请重新连接并核实设备状态，禁止自动重放。";
    recovered.uixt = {
      ...(run.uixt && typeof run.uixt === "object" ? run.uixt : {}),
      error: run.uixt?.error || message,
      failureCategory: "unknown",
      recoveryHint: message,
      outcomeAssessment: {
        outcomeStatus: "verification_required",
        requiresVerification: true,
        message,
      },
      verification: {
        status: "verification_required",
        requestedAt: recoveredAt,
        note: "",
      },
    };
    if (recovered.uixt.audit) {
      recovered.uixt.audit = {
        ...recovered.uixt.audit,
        outcome: "verification_required",
        finishedAt: recoveredAt,
        after: recovered.uixt.audit.after ?? null,
      };
    }
    recovered.exitCode = null;
    recovered.signal = null;
  }
  return recovered;
}

export function reconcileUixtAuditOutcome(run) {
  if (run?.kind !== "uixt" || !run.finishedAt || !run.uixt?.audit) return run;
  const auditOutcome = run.uixt.audit.outcome;
  const mismatch = (run.status === "succeeded" && auditOutcome !== "succeeded")
    || (run.status === "failed" && auditOutcome === "succeeded");
  if (!mismatch || auditOutcome === "verification_required") return run;
  const message = "运行记录与审计结果不一致；系统未推断设备端实际结果，请核实设备状态。";
  return {
    ...run,
    uixt: {
      ...run.uixt,
      audit: {
        ...run.uixt.audit,
        outcome: "verification_required",
        reconciliation: {
          status: "verification_required",
          reason: "run-audit-outcome-mismatch",
          originalAuditOutcome: auditOutcome ?? null,
          runStatus: run.status,
        },
      },
      outcomeAssessment: {
        ...(run.uixt.outcomeAssessment && typeof run.uixt.outcomeAssessment === "object" ? run.uixt.outcomeAssessment : {}),
        outcomeStatus: "verification_required",
        requiresVerification: true,
        message,
      },
      verification: {
        ...(run.uixt.verification && typeof run.uixt.verification === "object" ? run.uixt.verification : {}),
        status: "verification_required",
        note: message,
      },
    },
  };
}

function recoverHistoryRuns(runs) {
  return runs.map(run => reconcileUixtAuditOutcome(recoverInterruptedRun(run)));
}

export async function loadRunHistoryWithDiagnostics(filePath) {
  const backupPath = filePath + ".bak";
  let primaryError = null;
  try {
    const runs = recoverHistoryRuns(await readValidHistory(filePath));
    let persistenceWarning = null;
    try {
      await saveRunHistory(filePath, runs);
    } catch (error) {
      persistenceWarning = error.message;
    }
    return {
      runs,
      recovery: {
        status: "primary",
        source: "primary",
        recovered: false,
        dataLoss: false,
        ...(persistenceWarning ? { persistenceWarning } : {}),
      },
    };
  } catch (error) {
    if (error.code !== "ENOENT") primaryError = error;
  }

  try {
    const recovered = recoverHistoryRuns(await readValidHistory(backupPath));
    if (primaryError) await rename(filePath, filePath + ".corrupt-" + Date.now()).catch(() => {});
    let persistenceWarning = null;
    try {
      await saveRunHistory(filePath, recovered);
    } catch (error) {
      persistenceWarning = error.message;
    }
    return {
      runs: recovered,
      recovery: {
        status: "recovered_from_backup",
        source: "backup",
        recovered: true,
        dataLoss: false,
        primaryError: primaryError?.message ?? "Primary history file is missing.",
        ...(persistenceWarning ? { persistenceWarning } : {}),
      },
    };
  } catch (backupError) {
    if (!primaryError && backupError.code === "ENOENT") {
      return { runs: [], recovery: { status: "missing", source: null, recovered: false, dataLoss: false } };
    }
    if (primaryError) await rename(filePath, filePath + ".corrupt-" + Date.now()).catch(() => {});
    if (backupError.code !== "ENOENT") await rename(backupPath, backupPath + ".corrupt-" + Date.now()).catch(() => {});
    return {
      runs: [],
      recovery: {
        status: "unrecoverable",
        source: null,
        recovered: false,
        dataLoss: true,
        primaryError: primaryError?.message ?? "Primary history file is missing.",
        backupError: backupError.message,
      },
    };
  }
}

export async function loadRunHistory(filePath) {
  return (await loadRunHistoryWithDiagnostics(filePath)).runs;
}
