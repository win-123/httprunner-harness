import { link, mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const writeQueues = new Map();
const STALE_HISTORY_TEMP_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_RUN_HISTORY_BYTES = 5 * 1024 * 1024;
const HISTORY_SENSITIVE_FIELD = /(password|passwd|passphrase|token|secret|authorization|cookie|api[-_]?key|credential|private[-_]?key|access[-_]?key|signing[-_]?key|encryption[-_]?key)/i;

function sanitizeHistoryValue(value, key = "", depth = 0, state = { nodes: 0, characters: 0 }, seen = new WeakSet()) {
  if (HISTORY_SENSITIVE_FIELD.test(key)) return "[REDACTED]";
  if (depth > 6 || state.nodes >= 250) return "[TRUNCATED]";
  if (typeof value === "string") {
    const remaining = Math.max(0, 16000 - state.characters);
    const sanitized = sanitizeRunOutput(value);
    const safe = sanitized.slice(0, Math.min(2000, remaining));
    state.characters += safe.length;
    return safe.length < sanitized.length ? safe + "…[TRUNCATED]" : safe;
  }
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return String(value);
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);
  state.nodes += 1;
  if (Array.isArray(value)) {
    return value.slice(0, 25).map(item => sanitizeHistoryValue(item, "", depth + 1, state, seen));
  }
  return Object.fromEntries(Object.entries(value).slice(0, 50)
    .map(([name, item]) => [name.slice(0, 48), sanitizeHistoryValue(item, name, depth + 1, state, seen)]));
}

export function sanitizeRunOutput(value) {
  if (typeof value !== "string") return "";
  return value.slice(-12000)
    .replace(/(authorization["']?\s*[:=]\s*["']?)(?:bearer|basic)\s+[^,\s"'&]+/gi, "$1[REDACTED]")
    .replace(/(password|passwd|passphrase|token|secret|authorization|cookie|api[-_]?key|credential|private[-_]?key|access[-_]?key|signing[-_]?key|encryption[-_]?key)(["'\s:=]+)([^,\s"'&]+)/gi, "$1$2[REDACTED]");
}

export function sanitizeRunEventPayload(value, key = "", depth = 0) {
  if (HISTORY_SENSITIVE_FIELD.test(key)) return "[REDACTED]";
  if (depth > 8) return "[TRUNCATED]";
  if (typeof value === "string") return sanitizeRunOutput(value);
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    let redactNextArgument = false;
    return value.slice(0, 100).map(item => {
      if (redactNextArgument) {
        redactNextArgument = false;
        if (!(typeof item === "string" && /^--?[A-Za-z]/.test(item))) {
          return "[REDACTED]";
        }
      }
      if (typeof item === "string" && /^--?(?:password|passwd|passphrase|token|secret|authorization|cookie|api[-_]?key|credential|private[-_]?key|access[-_]?key|signing[-_]?key|encryption[-_]?key)$/i.test(item)) {
        redactNextArgument = true;
        return item;
      }
      return sanitizeRunEventPayload(item, "", depth + 1);
    });
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).slice(0, 100)
      .map(([name, item]) => [name, sanitizeRunEventPayload(item, name, depth + 1)]));
  }
  return value;
}

export function sanitizeRunLogEvent(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
  return sanitizeRunEventPayload(payload);
}

export function serializeRunHistory(runs) {
  if (!Array.isArray(runs)) return [];
  const seenIds = new Set();
  const validRuns = runs
    .filter(run => run && typeof run === "object" && !Array.isArray(run)
      && typeof run.id === "string" && run.id.trim() && run.id.length <= 128
      && typeof run.startedAt === "string" && run.startedAt.length <= 64 && Number.isFinite(Date.parse(run.startedAt)))
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .filter(run => {
      if (seenIds.has(run.id)) return false;
      seenIds.add(run.id);
      return true;
    });
  const serializedRuns = validRuns.map(run => ({
    id: run.id,
    command: typeof run.command === "string" ? run.command.slice(0, 200) : "run",
    status: run.finishedAt ? run.status : "interrupted",
    args: Array.isArray(run.args) ? sanitizeRunEventPayload(run.args.slice(0, 50).filter(value => typeof value === "string").map(value => value.slice(0, 1000))) : [],
    startedAt: run.startedAt,
    ...(typeof run.queuedAt === "string" && Number.isFinite(Date.parse(run.queuedAt)) ? { queuedAt: run.queuedAt } : {}),
    ...(!run.finishedAt && (run.status === "queued" || run.wasQueuedAtShutdown === true) ? { wasQueuedAtShutdown: true } : {}),
    finishedAt: run.finishedAt || null,
    exitCode: Number.isInteger(run.exitCode) ? run.exitCode : null,
    signal: typeof run.signal === "string" ? run.signal.slice(0, 80) : null,
    reports: sanitizeHistoryValue(Array.isArray(run.reports) ? run.reports : []).map(report => {
      if (!report || typeof report !== "object" || Array.isArray(report)) return report;
      return {
        ...report,
        runId: run.id,
        ...(run.testcase && typeof run.testcase.path === "string" ? { testcase: {
          path: run.testcase.path,
          sha256: typeof run.testcase.sha256 === "string" && /^[a-f0-9]{64}$/.test(run.testcase.sha256) ? run.testcase.sha256 : null,
          snapshotSha256: typeof run.testcase.snapshot?.sha256 === "string" && /^[a-f0-9]{64}$/.test(run.testcase.snapshot.sha256) ? run.testcase.snapshot.sha256 : null,
          snapshotExtension: [".yaml", ".yml", ".json"].includes(run.testcase.snapshot?.extension) ? run.testcase.snapshot.extension : null,
        } } : {}),
      };
    }),
    reportDiscovery: typeof run.reportDiscovery === "string" ? run.reportDiscovery.slice(0, 100) : "not_applicable",
    ...(run.sourceLocationMapping && typeof run.sourceLocationMapping === "object" ? {
      sourceLocationMapping: {
        mappedCount: Number.isSafeInteger(run.sourceLocationMapping.mappedCount) && run.sourceLocationMapping.mappedCount >= 0 ? run.sourceLocationMapping.mappedCount : 0,
        reason: typeof run.sourceLocationMapping.reason === "string" ? sanitizeRunOutput(run.sourceLocationMapping.reason).slice(0, 100) : "unknown",
      },
    } : {}),
    ...(Array.isArray(run.reportSnapshot) ? { reportSnapshot: run.reportSnapshot.slice(0, 500).map(report => sanitizeHistoryValue(report)) } : {}),
    ...(run.testcase && typeof run.testcase === "object" ? {
      testcase: {
        path: typeof run.testcase.path === "string" ? sanitizeRunOutput(run.testcase.path).slice(0, 1024) : null,
        sha256: typeof run.testcase.sha256 === "string" && /^[a-f0-9]{64}$/.test(run.testcase.sha256) ? run.testcase.sha256 : null,
        size: Number.isSafeInteger(run.testcase.size) && run.testcase.size >= 0 ? run.testcase.size : null,
        modifiedAt: typeof run.testcase.modifiedAt === "string" && Number.isFinite(Date.parse(run.testcase.modifiedAt)) ? run.testcase.modifiedAt : null,
        ...(run.testcase.snapshot && typeof run.testcase.snapshot === "object"
          && typeof run.testcase.snapshot.sha256 === "string" && /^[a-f0-9]{64}$/.test(run.testcase.snapshot.sha256)
          && [".yaml", ".yml", ".json"].includes(run.testcase.snapshot.extension)
          ? { snapshot: { sha256: run.testcase.snapshot.sha256, extension: run.testcase.snapshot.extension } } : {}),
      },
    } : {}),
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
    toolName: typeof run.toolName === "string" ? run.toolName.slice(0, 200) : null,
    device: run.device && typeof run.device === "object" && !Array.isArray(run.device) ? { platform: typeof run.device.platform === "string" ? run.device.platform.slice(0, 40) : null, serial: typeof run.device.serial === "string" ? run.device.serial.slice(0, 200) : null } : null,
    uixt: run.uixt && typeof run.uixt === "object" && !Array.isArray(run.uixt) ? sanitizeHistoryValue(run.uixt) : null,
    durationMs: Number.isFinite(run.durationMs) ? run.durationMs : null,
    error: typeof run.error === "string" ? sanitizeRunOutput(run.error).slice(0, 4000) : null,
    output: sanitizeRunOutput(run.output),
    resultDetails: run.resultDetails && typeof run.resultDetails === "object" ? {
      status: ["passed", "failed", "unknown"].includes(run.resultDetails.status) ? run.resultDetails.status : "unknown",
      durationMs: Number.isFinite(run.resultDetails.durationMs) ? run.resultDetails.durationMs : null,
      totals: run.resultDetails.totals && typeof run.resultDetails.totals === "object" && !Array.isArray(run.resultDetails.totals) ? sanitizeHistoryValue(run.resultDetails.totals) : {},
      cases: Array.isArray(run.resultDetails.cases) ? run.resultDetails.cases.slice(0, 100).filter(item => item && typeof item === "object" && !Array.isArray(item)).map(item => ({
        id: String(item.id ?? ""), name: sanitizeRunOutput(item.name).slice(0, 240),
        status: ["passed", "failed", "unknown"].includes(item.status) ? item.status : "unknown",
        durationMs: Number.isFinite(item.durationMs) ? item.durationMs : null,
        steps: Array.isArray(item.steps) ? item.steps.slice(0, 200).filter(step => step && typeof step === "object" && !Array.isArray(step)).map(step => ({
          id: String(step.id ?? ""), name: sanitizeRunOutput(step.name).slice(0, 240),
          type: sanitizeRunOutput(step.type).slice(0, 40), status: ["passed", "failed", "unknown"].includes(step.status) ? step.status : "unknown",
          durationMs: Number.isFinite(step.durationMs) ? step.durationMs : null,
          ...(Number.isSafeInteger(step.sourceLine) && step.sourceLine > 0 ? { sourceLine: step.sourceLine } : {}),
          ...(Number.isSafeInteger(step.sourceColumn) && step.sourceColumn > 0 ? { sourceColumn: step.sourceColumn } : {}),
          request: step.request && typeof step.request === "object" ? sanitizeHistoryValue({ method: step.request.method, url: step.request.url }) : null,
          response: step.response && typeof step.response === "object" ? sanitizeHistoryValue({ statusCode: step.response.statusCode ?? null }) : null,
          validations: Array.isArray(step.validations) ? step.validations.slice(0, 50).filter(v => v && typeof v === "object" && !Array.isArray(v)).map(v => ({ check: sanitizeRunOutput(v.check).slice(0, 100), assertion: sanitizeRunOutput(v.assertion).slice(0, 50), expected: sanitizeHistoryValue(v.expected ?? null), checkValue: sanitizeHistoryValue(v.checkValue ?? null), message: sanitizeRunOutput(v.message).slice(0, 300), status: ["passed", "failed", "unknown"].includes(v.status) ? v.status : "unknown" })) : [],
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
  while (serializedRuns.length > 1
    && Buffer.byteLength(JSON.stringify({ version: 1, runs: serializedRuns }, null, 2), "utf8") > MAX_RUN_HISTORY_BYTES) {
    serializedRuns.pop();
  }
  return serializedRuns;
}

async function cleanupStaleHistoryTemps(filePath) {
  const directory = path.dirname(filePath);
  const baseName = path.basename(filePath);
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    const now = Date.now();
    await Promise.all(entries.filter(entry => {
      if (!entry.isFile() || !entry.name.startsWith(baseName + ".")) return false;
      return /^(?:\.bak)?\.[0-9a-f-]{36}\.tmp$/i.test(entry.name.slice(baseName.length));
    }).map(async entry => {
      const temporaryPath = path.join(directory, entry.name);
      try {
        const info = await stat(temporaryPath);
        if (now - info.mtimeMs > STALE_HISTORY_TEMP_AGE_MS) await unlink(temporaryPath);
      } catch {
        // A concurrent cleanup or writer may already have changed this temporary file.
      }
    }));
  } catch {
    // Temporary-file cleanup must never prevent primary or backup recovery.
  }
}

async function cleanupAbandonedHistoryClaims(lockPath) {
  const directory = path.dirname(lockPath);
  const prefix = path.basename(lockPath) + ".claim-";
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    await Promise.all(entries.filter(entry => entry.isFile()
      && entry.name.startsWith(prefix)
      && /^[0-9a-f-]{36}$/i.test(entry.name.slice(prefix.length)))
      .map(async entry => {
        const candidatePath = path.join(directory, entry.name);
        try {
          const owner = JSON.parse(await readFile(candidatePath, "utf8"));
          if (!Number.isInteger(owner?.pid) || owner.pid <= 0) return;
          try {
            process.kill(owner.pid, 0);
          } catch (error) {
            if (error.code === "ESRCH") await unlink(candidatePath).catch(() => {});
          }
        } catch {
          // An incomplete claim has no verifiable owner; preserve it conservatively.
        }
      }));
  } catch {
    // Best-effort cleanup must not block history access.
  }
}

async function withHistoryFileLock(filePath, task) {
  const lockPath = path.resolve(filePath) + ".lock";
  const token = crypto.randomUUID();
  const deadline = Date.now() + 15000;
  await mkdir(path.dirname(lockPath), { recursive: true });
  await cleanupAbandonedHistoryClaims(lockPath);

  while (true) {
    const candidatePath = lockPath + ".claim-" + token;
    const owner = { pid: process.pid, token, createdAt: Date.now() };
    try {
      // Publish a fully written owner record atomically. The lock path is a hard
      // link to this complete file, never a directory visible before owner.json.
      await writeFile(candidatePath, JSON.stringify(owner), { encoding: "utf8", mode: 0o600, flag: "wx" });
      try {
        await link(candidatePath, lockPath);
        break;
      } finally {
        await unlink(candidatePath).catch(() => {});
      }
    } catch (error) {
      await unlink(candidatePath).catch(() => {});
      if (error.code !== "EEXIST") throw error;

      let existingInfo = null;
      let existingIsDirectory = false;
      try {
        existingInfo = await stat(lockPath);
        existingIsDirectory = existingInfo.isDirectory();
      } catch {
        // Another writer may have released or reclaimed the lock.
        continue;
      }
      let owner = null;
      try {
        const ownerText = existingIsDirectory
          ? await readFile(path.join(lockPath, "owner.json"), "utf8")
          : await readFile(lockPath, "utf8");
        owner = JSON.parse(ownerText);
      } catch {
        // Directory locks are accepted for compatibility with locks from older versions.
      }
      let stale = false;
      if (Number.isInteger(owner?.pid) && owner.pid > 0) {
        try {
          process.kill(owner.pid, 0);
        } catch (probeError) {
          stale = probeError.code === "ESRCH";
        }
      } else {
        stale = Date.now() - existingInfo.mtimeMs > 5000;
      }
      if (stale) {
        const abandonedPath = lockPath + ".stale-" + crypto.randomUUID();
        try {
          // Rename claims the stale lock atomically; only one waiter can reclaim it.
          await rename(lockPath, abandonedPath);
          await rm(abandonedPath, { recursive: true, force: true }).catch(() => {});
        } catch (reclaimError) {
          if (reclaimError.code !== "ENOENT") {
            // Another waiter may already have claimed the stale path.
          }
        }
        continue;
      }
      if (Date.now() >= deadline) {
        const timeout = new Error("Timed out waiting for the run history file lock.");
        timeout.code = "ERR_RUN_HISTORY_LOCK_TIMEOUT";
        throw timeout;
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }

  try {
    return await task();
  } finally {
    try {
      const owner = JSON.parse(await readFile(lockPath, "utf8"));
      if (owner.token === token && owner.pid === process.pid) await unlink(lockPath);
    } catch {
      // Do not remove a lock that may have been replaced by another writer.
    }
  }
}

async function writeRunHistorySnapshot(filePath, payload) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = filePath + "." + crypto.randomUUID() + ".tmp";
  const backupPath = filePath + ".bak";
  const backupTemporary = backupPath + "." + crypto.randomUUID() + ".tmp";
  try {
    await writeFile(temporary, payload, { encoding: "utf8", mode: 0o600 });
    let previousRuns = null;
    try {
      previousRuns = await readValidHistory(filePath);
    } catch {
      // Never replace a known-good backup with an unreadable primary snapshot.
    }
    if (previousRuns !== null) {
      const backupPayload = JSON.stringify({ version: 1, runs: previousRuns }, null, 2);
      await writeFile(backupTemporary, backupPayload, { encoding: "utf8", mode: 0o600 });
      await rename(backupTemporary, backupPath);
    }
    await rename(temporary, filePath);
  } catch (error) {
    await Promise.all([
      unlink(temporary).catch(() => {}),
      unlink(backupTemporary).catch(() => {}),
    ]);
    throw error;
  }
}

export function saveRunHistory(filePath, runs) {
  const payload = JSON.stringify({ version: 1, runs: serializeRunHistory(runs) }, null, 2);
  if (Buffer.byteLength(payload, "utf8") > MAX_RUN_HISTORY_BYTES) {
    const error = new Error(`Serialized run history exceeds the ${MAX_RUN_HISTORY_BYTES}-byte safety limit.`);
    error.code = "ERR_RUN_HISTORY_TOO_LARGE";
    return Promise.reject(error);
  }
  const previous = writeQueues.get(filePath) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(() => withHistoryFileLock(filePath, () => writeRunHistorySnapshot(filePath, payload)));
  writeQueues.set(filePath, next);
  return next.finally(() => {
    if (writeQueues.get(filePath) === next) writeQueues.delete(filePath);
  });
}

async function readValidHistory(filePath) {
  const info = await stat(filePath);
  if (info.size > MAX_RUN_HISTORY_BYTES) {
    const error = new Error(`Run history exceeds the ${MAX_RUN_HISTORY_BYTES}-byte safety limit.`);
    error.code = "ERR_RUN_HISTORY_TOO_LARGE";
    throw error;
  }
  const parsed = JSON.parse(await readFile(filePath, "utf8"));
  const legacyArray = Array.isArray(parsed);
  const legacyUnversioned = parsed && typeof parsed === "object" && parsed.version == null && Array.isArray(parsed.runs);
  if (!legacyArray && !legacyUnversioned && (parsed?.version !== 1 || !Array.isArray(parsed.runs))) {
    throw new Error("Unsupported run history format");
  }
  return serializeRunHistory(legacyArray ? parsed : parsed.runs);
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
    recoveryReason: run?.wasQueuedAtShutdown ? "queued_not_started" : "execution_interrupted",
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

async function loadRunHistoryWithDiagnosticsUnlocked(filePath) {
  await cleanupStaleHistoryTemps(filePath);
  const backupPath = filePath + ".bak";
  let primaryError = null;
  try {
    const runs = recoverHistoryRuns(await readValidHistory(filePath));
    let persistenceWarning = null;
    try {
      await writeRunHistorySnapshot(filePath, JSON.stringify({ version: 1, runs: serializeRunHistory(runs) }, null, 2));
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
    if (primaryError) await rename(filePath, filePath + ".corrupt-" + Date.now() + "-" + crypto.randomUUID()).catch(() => {});
    let persistenceWarning = null;
    try {
      await writeRunHistorySnapshot(filePath, JSON.stringify({ version: 1, runs: serializeRunHistory(recovered) }, null, 2));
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
    if (primaryError) await rename(filePath, filePath + ".corrupt-" + Date.now() + "-" + crypto.randomUUID()).catch(() => {});
    if (backupError.code !== "ENOENT") await rename(backupPath, backupPath + ".corrupt-" + Date.now() + "-" + crypto.randomUUID()).catch(() => {});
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

export async function loadRunHistoryWithDiagnostics(filePath) {
  return withHistoryFileLock(filePath, () => loadRunHistoryWithDiagnosticsUnlocked(filePath));
}

export async function loadRunHistory(filePath) {
  return (await loadRunHistoryWithDiagnostics(filePath)).runs;
}
