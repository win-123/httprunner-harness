import http from "node:http";
import { access, mkdir, opendir, readdir, realpath, readFile, stat, unlink, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import crypto from "node:crypto";
import { createWorkbenchSecurityHeaders, createReportPreviewSecurityHeaders } from "./security-headers.mjs";
import { readWorkbenchAsset } from "./web-assets.mjs";
import { listWorkspaceReports as scanWorkspaceReports } from "./report-inventory.mjs";
import { readWorkspaceReportContent } from "./report-content.mjs";
import { listWorkspaceFiles, readWorkspaceFile } from "./workspace-files.mjs";
import { createHarHttpRouteHandler } from "./har-http-routes.mjs";
import { inspectProjectPythonRequirements, ProjectPythonEnvironmentManager } from "@httprunner-harness/runtime";
import { createReportArchiveStore } from "./report-archive-store.mjs";
import { summarizeReportArchiveMaintenance } from "./report-archive-maintenance.mjs";
import { deleteRunsTransactionally } from "./run-history-deletion.mjs";
import { registerRunHistoryEntry } from "./run-history-registration.mjs";
import { createSerialTaskQueue } from "./serial-task-queue.mjs";
import { createRunScheduler } from "./run-scheduler.mjs";
import { cleanupRunTemporaryAssets } from "./run-temporary-assets.mjs";
import { executeRunCommandLifecycle } from "./run-command-lifecycle.mjs";
import { persistRunCompletion } from "./run-finalization.mjs";
import { archiveRunReportEntry } from "./run-report-archival.mjs";
import { retryRunReportArchival } from "./run-report-archival-retry.mjs";
import { createWorkbenchHealthResponse } from "./workbench-health.mjs";
import os from "node:os";
import { loadRunHistoryWithDiagnostics, saveRunHistory, sanitizeRunEventPayload } from "./run-store.mjs";
import { listStoredWorkflows, readStoredWorkflow, saveStoredWorkflow, deleteStoredWorkflow } from "./workflow-store.mjs";
import { readWorkspaceTestcase, saveWorkspaceTestcase, inspectTestcaseContent } from "./testcase-file.mjs";
import { createTestcaseSnapshotStore } from "./testcase-snapshot-store.mjs";
import { requiresPythonRuntimeForRun } from "./python-plugin-detection.mjs";
import { mapHttpRunnerSummaryStepsToSource } from "./testcase-source-locations.mjs";
import { inspectWorkflowExecution, listWorkflowExecutionCapabilities } from "../../../packages/workflow-model/src/execution.mjs";
import { executeWorkflowSequence } from "./workflow-runner.mjs";
import { createHttpRunnerRuntimeManager, PythonRuntimeManager } from "@httprunner-harness/runtime";
import { HttpRunnerEngineService, HttpRunnerManagedService, HttpRunnerMcpService, listHttpRunnerCommands } from "@httprunner-harness/engine";
import { createApplicationServiceLifecycle } from "./service-lifecycle.mjs";
import { createRuntimeInitializationController } from "./runtime-initialization-controller.mjs";
import { createRuntimeHttpRouteHandler } from "./runtime-http-routes.mjs";
export { createRuntimeInitializationController };
import { createDeviceOperationQueue } from "./device-operation-queue.mjs";
import { summarizeDeviceConnection, reconcileSelectedDevice, markDeviceListStale } from "./device-state.mjs";
import { getUixtToolFailure } from "./uixt-result.mjs";
import { classifyUixtFailure, getUixtRecoveryHint } from "./uixt-operation.mjs";
import { createPersistentUixtRequestGuard } from "./uixt-request-guard-store.mjs";
import { recoverInterruptedUixtWorkflowHistory, registerHistoricalUixtWorkflowForRecovery } from "./uixt-workflow-startup-recovery.mjs";
import { summarizeUixtQuality } from "./uixt-quality.mjs";
import { summarizeUixtDeviceLab } from "./uixt-device-lab.mjs";
import { summarizeUixtDeviceReport } from "./uixt-device-report.mjs";
import { getUixtOutcomeAssessment, validateUixtVerification } from "./uixt-recovery.mjs";
import { applyUixtHistoryPersistenceFailure, createUixtAuditRecord, createUixtVerificationSnapshot, finalizeUixtAudit, getUixtAuditOutcome, persistUixtRunHistory } from "./uixt-audit.mjs";
import { queryUixtAuditRecords, renderUixtAuditCsv } from "./uixt-audit-query.mjs";
import { createUixtPolicy, evaluateUixtPreconditions, validateUixtArgumentSize } from "./uixt-policy.mjs";
import { createUixtWorkflowManager } from "./uixt-workflow.mjs";
import { canVerifyInterruptedUixtHistory, persistInterruptedUixtVerification } from "./uixt-workflow-verification.mjs";
import { validateUixtWorkflowDevice } from "./uixt-workflow-devices.mjs";
import { createUixtWorkflowStore } from "./uixt-workflow-store.mjs";
import { createUixtIssueStore } from "./uixt-issue-store.mjs";
import { createUixtScreenshotStore } from "./uixt-screenshot-store.mjs";
import { diagnoseUixtAssociations } from "./uixt-recovery-diagnostics.mjs";
import { linkUixtOperationArtifacts } from "./uixt-operation-links.mjs";
import { createUixtDeviceSessionStore } from "./uixt-device-session-store.mjs";
import { cancelUixtWorkflowsForShutdown, waitForUixtWorkflowsAfterShutdown } from "./uixt-shutdown.mjs";
import { reconcileUixtSessionSelection, closeUixtSessionsForMcpReconnect } from "./uixt-device-session-lifecycle.mjs";
export { summarizeDeviceConnection };
import { summarizePerformance, buildBoomerArgs, parseBoomerOutput } from "@httprunner-harness/performance";
import { parseHttpRunnerOutput, parseHttpRunnerSummary } from "@httprunner-harness/results";
import { PluginManager } from "@httprunner-harness/plugin-manager";
import { createPluginStateStore } from "./plugin-state-store.mjs";
import { createPluginHttpRouteHandler } from "./plugin-http-routes.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(HERE, "../web");
const PORT = Number(process.env.HTTPRUNNER_HARNESS_PORT || 4317);
const HOST = "127.0.0.1";
let WORKSPACE = path.resolve(process.env.HTTPRUNNER_HARNESS_WORKSPACE || process.cwd());
const USER_DATA_ROOT = process.env.HTTPRUNNER_HARNESS_DATA_DIR
  || (process.platform === "win32" ? path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "HttpRunner Harness")
    : process.platform === "darwin" ? path.join(os.homedir(), "Library", "Application Support", "HttpRunner Harness")
    : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "httprunner-harness"));
const RUN_HISTORY_FILE = path.join(USER_DATA_ROOT, "run-history.json");
const PLUGIN_STATE_FILE = path.join(USER_DATA_ROOT, "plugins.json");
const TESTCASE_SNAPSHOT_ROOT = path.join(USER_DATA_ROOT, "testcase-snapshots");
const REPORT_ARCHIVE_ROOT = path.join(USER_DATA_ROOT, "report-archives");
const reportArchiveStore = createReportArchiveStore({ root: REPORT_ARCHIVE_ROOT });
const runHistoryMutationQueue = createSerialTaskQueue();
const uixtWorkflowHistoryMutationQueue = createSerialTaskQueue();
const runScheduler = createRunScheduler({
  onTaskError: async (run, error) => {
    if (run.finishedAt) return;
    run.status = run.controller?.signal.aborted ? "cancelled" : "failed";
    run.error ??= error instanceof Error ? error.message : String(error);
    publish(run, "error", { message: run.error, code: "RUN_SCHEDULER_TASK_FAILED" });
    await finishRun(run, run.status === "failed" ? 1 : null, error?.message ?? "scheduler-task-failed");
  },
});
await reportArchiveStore.initialize();
const testcaseSnapshotStore = createTestcaseSnapshotStore({ root: TESTCASE_SNAPSHOT_ROOT });
await testcaseSnapshotStore.initialize();
const pluginStateStore = createPluginStateStore({ filePath: PLUGIN_STATE_FILE });
const persistedPluginState = await pluginStateStore.initialize();
const pluginManager = new PluginManager({
  hostApiVersion: "1",
  runtimeVersion: "1.0.0",
  enabledPluginIds: persistedPluginState.enabled,
  persist: ({ id, enabled }) => pluginStateStore.setEnabled(id, enabled),
  manifests: [
    {
      id: "httprunner.core", name: "HttpRunner 5.0 Runtime", version: "5.0.0",
      apiVersion: "1", installation: "builtin", required: true,
      capabilities: ["testcase.yaml", "testcase.json", "testcase.run", "performance.boomer", "mcp.tools"],
    },
    {
      id: "keploy.converter", name: "Keploy Recording Converter", version: "0.1.0",
      apiVersion: "1", installation: "builtin",
      capabilities: ["recording.http.import", "testcase.yaml.export"],
    },
  ],
});
const UIXT_REQUEST_GUARD_FILE = path.join(USER_DATA_ROOT, "uixt-request-guard.json");
const UIXT_WORKFLOW_HISTORY_FILE = path.join(USER_DATA_ROOT, "uixt-workflow-history.json");
const UIXT_ISSUE_HISTORY_FILE = path.join(USER_DATA_ROOT, "uixt-issues.json");
const UIXT_SCREENSHOT_ROOT = path.join(USER_DATA_ROOT, "uixt-screenshots");
const UIXT_DEVICE_SESSION_FILE = path.join(USER_DATA_ROOT, "uixt-device-sessions.json");
const WORKFLOW_STORAGE_ROOT = path.join(USER_DATA_ROOT, "workflows");
const UIXT_POLICY_CONFIG = process.env.HTTPRUNNER_HARNESS_UIXT_POLICY
  ? JSON.parse(process.env.HTTPRUNNER_HARNESS_UIXT_POLICY)
  : {};
const uixtPolicy = createUixtPolicy(UIXT_POLICY_CONFIG);
const configuredUixtConcurrency = Number(process.env.HTTPRUNNER_HARNESS_UIXT_MAX_CONCURRENT_DEVICES || 2);
const UIXT_MAX_CONCURRENT_DEVICES = Number.isInteger(configuredUixtConcurrency)
  ? Math.max(1, Math.min(configuredUixtConcurrency, 8))
  : 2;
let runtimeManager;
let pythonRuntimeManager;
let projectPythonEnvironmentManager;
let engineService;
const managedHttpRunnerServices = new Map();
const managedHttpRunnerLogs = new Map();
const MANAGED_SERVICE_LOG_LIMIT = 1000;
let mcpService;
let applicationServiceLifecycle;
let discoveredDevices = { androidDevices: [], iosDevices: [], refreshedAt: null, mcpProcessGeneration: null, deviceListStale: true, deviceListError: null, selectionRestoreError: null };
let selectedDevice = null;
let desiredDeviceSelection = null;
const runDeviceOperation = createDeviceOperationQueue({ maxConcurrentDevices: UIXT_MAX_CONCURRENT_DEVICES });
function getRuntimeManager() {
  if (!runtimeManager) runtimeManager = createHttpRunnerRuntimeManager({
    manifestUrl: process.env.HTTPRUNNER_RUNTIME_MANIFEST_URL,
    publicKeyPem: process.env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY,
    // A bundled Windows ARM64 app executes the x64 HttpRunner binary via OS
    // emulation. Validate its runtime.json against the binary target.
    arch: process.env.HTTPRUNNER_BUNDLED_HTTPRUNNER_ARCH || process.arch,
    onProgress: progress => console.log("[HttpRunner runtime]", JSON.stringify(progress)),
  });
  return runtimeManager;
}
function getPythonRuntimeManager() {
  if (!pythonRuntimeManager) pythonRuntimeManager = new PythonRuntimeManager({
    appDataDir: USER_DATA_ROOT,
    onProgress: progress => console.log("[Python runtime]", JSON.stringify(progress)),
  });
  return pythonRuntimeManager;
}
function createProjectPythonEnvironmentManager(pythonExecutable) {
  return new ProjectPythonEnvironmentManager({
    appDataDir: USER_DATA_ROOT,
    pythonExecutable,
  });
}
async function getProjectPythonEnvironmentManager() {
  if (projectPythonEnvironmentManager) return projectPythonEnvironmentManager;
  const python = await getPythonRuntimeManager().initialize();
  projectPythonEnvironmentManager = createProjectPythonEnvironmentManager(python.executable);
  return projectPythonEnvironmentManager;
}
function getProjectPythonEnvironmentReadManager() {
  // resolve/list/cleanup operate only on already-installed metadata and files.
  // They must not bootstrap CPython just because the dependency panel is opened.
  if (projectPythonEnvironmentManager) return projectPythonEnvironmentManager;
  const pythonRelative = process.platform === "win32"
    ? path.join("python", "python.exe")
    : path.join("python", "bin", "python3");
  const deferredExecutable = path.join(USER_DATA_ROOT, "runtime", "python-runtime", "3.11.18", pythonRelative);
  return createProjectPythonEnvironmentManager(deferredExecutable);
}
function getEngineService() {
  if (!engineService) engineService = new HttpRunnerEngineService({
    runtimeManager: getRuntimeManager(),
    pythonRuntimeManager: getPythonRuntimeManager(),
    resolveProjectPythonEnvironment: async cwd => {
      const manager = await getProjectPythonEnvironmentManager();
      return (await manager.resolve(cwd))?.venvDir ?? null;
    },
    acquireProjectPythonEnvironmentLease: async cwd => {
      const manager = await getProjectPythonEnvironmentManager();
      return manager.acquireUsageLease(cwd);
    },
    // Match HttpRunner's plugin lookup from the selected testcase directory
    // upward, while keeping ordinary YAML/JSON projects on the Go-only path.
    requiresPythonRuntime: requiresPythonRuntimeForRun,
  });
  return engineService;
}
function getMcpService() {
  if (!mcpService) mcpService = new HttpRunnerMcpService({
    runtimeManager: getRuntimeManager(),
    onProcessExit: async ({ processGeneration }) => {
      discoveredDevices = markDeviceListStale(discoveredDevices, "UIXT MCP process exited; reconnect and scan devices before further operations.");
      // Propagate persistence failures: the MCP service must not restart into a
      // new generation until every old-generation device session is closed.
      await closeUixtSessionsForMcpReconnect(uixtDeviceSessionStore, processGeneration, processGeneration + 1, { reason: "mcp-process-exited" });
    },
  });
  return mcpService;
}
function getApplicationServiceLifecycle() {
  if (!applicationServiceLifecycle) applicationServiceLifecycle = createApplicationServiceLifecycle({
    runtimeController: getRuntimeInitializationController(),
    mcpService: getMcpService(),
  });
  return applicationServiceLifecycle;
}
const SENSITIVE_FIELD = /(password|passwd|passphrase|token|secret|authorization|cookie|api[-_]?key|credential|private[-_]?key|access[-_]?key|signing[-_]?key|encryption[-_]?key)/i;
const runHistoryLoad = await loadRunHistoryWithDiagnostics(RUN_HISTORY_FILE);
const loadedRuns = runHistoryLoad.runs;
const sanitizedLoadedRuns = loadedRuns.map(run => run?.kind === "uixt" && run.uixt
  ? { ...run, uixt: sanitizeUixtData(run.uixt) }
  : run);
const sanitizedUixtHistoryChanged = loadedRuns.some((run, index) => run?.kind === "uixt"
  && JSON.stringify(run.uixt) !== JSON.stringify(sanitizedLoadedRuns[index].uixt));
const runHistoryRecovery = {
  ...runHistoryLoad.recovery,
  reconciledOperations: sanitizedLoadedRuns.filter(run => run.uixt?.audit?.reconciliation?.status === "verification_required").length,
};
const runs = new Map(sanitizedLoadedRuns.map(run => [run.id, {
  ...run, events: [], clients: new Set(), controller: new AbortController(),
}]));
// Do not prune when history is unrecoverable: its missing references are unknown.
if (runHistoryRecovery.status !== "unrecoverable") await pruneTestcaseSnapshots([...runs.values()]);
if (runHistoryRecovery.status === "unrecoverable") {
  console.error("[HttpRunner Harness] Run history could not be recovered; the primary and backup files were quarantined.");
} else if (runHistoryRecovery.recovered || sanitizedUixtHistoryChanged
  || sanitizedLoadedRuns.some(run => run.recoveredFromInterruption)
  || runHistoryRecovery.reconciledOperations > 0) {
  // Persist recovered, sanitized history and conservative interruption decisions before accepting operations.
  await saveRunHistory(RUN_HISTORY_FILE, [...runs.values()]);
}
let reportArchiveCleanupState = { status: "not_run", lastError: null, lastRunAt: null };
if (runHistoryRecovery.status !== "unrecoverable") {
  try {
    const referencedArchives = [...runs.values()].flatMap(item =>
      Array.isArray(item.reports) ? item.reports.map(report => report?.archiveSha256).filter(Boolean) : []);
    const cleanup = await reportArchiveStore.prune(referencedArchives);
    reportArchiveCleanupState = {
      status: cleanup.status,
      lastError: cleanup.failed?.length ? `${cleanup.failed.length} archive(s) could not be removed; retry maintenance to recover.` : null,
      lastRunAt: new Date().toISOString(),
      failedCount: cleanup.failed?.length || 0,
    };
  } catch (error) {
    reportArchiveCleanupState = { status: "failed", lastError: error.message, lastRunAt: new Date().toISOString() };
    console.error("[HttpRunner Harness] Report archive startup cleanup failed:", error.message);
  }
} else {
  reportArchiveCleanupState = { status: "skipped_history_unrecoverable", lastError: null, lastRunAt: null };
}
let activeRunId = null;
let activeRunCompletion = null;
let shutdownPromise = null;
let shuttingDown = false;
const activeUixtOperations = new Set();
const uixtRequestGuard = createPersistentUixtRequestGuard({ filePath: UIXT_REQUEST_GUARD_FILE, maxEntries: 2000 });
await uixtRequestGuard.initialize();
const uixtWorkflowStore = createUixtWorkflowStore({ filePath: UIXT_WORKFLOW_HISTORY_FILE, onBackupError: error => console.warn("[UIXT workflow history] Backup refresh failed; the primary snapshot is durable and the next save will retry:", error.message) });
const uixtIssueStore = createUixtIssueStore({ filePath: UIXT_ISSUE_HISTORY_FILE });
const uixtScreenshotStore = createUixtScreenshotStore({ root: UIXT_SCREENSHOT_ROOT });
const uixtScreenshotInitialization = await uixtScreenshotStore.initialize();
const uixtScreenshotDiagnostics = uixtScreenshotInitialization.diagnostics;
if (uixtScreenshotDiagnostics && Object.values(uixtScreenshotDiagnostics).some(items => Array.isArray(items) && items.length)) {
  console.warn("[UIXT screenshots] Startup reconciliation found artifact inconsistencies:", JSON.stringify(uixtScreenshotDiagnostics));
}
const uixtDeviceSessionStore = createUixtDeviceSessionStore({ filePath: UIXT_DEVICE_SESSION_FILE });
await uixtDeviceSessionStore.initialize();
const uixtWorkflowHistory = await uixtWorkflowStore.load();
const uixtStartupRecovery = await recoverInterruptedUixtWorkflowHistory(uixtWorkflowHistory, {
  save: workflow => uixtWorkflowStore.save(workflow),
  onError: (error, workflow) => console.error(`[UIXT workflow history] Startup recovery failed for ${workflow.id}; the original record was retained for retry:`, error.message),
});
if (uixtStartupRecovery.failed) {
  console.warn(`[UIXT workflow history] Startup recovery completed with ${uixtStartupRecovery.failed} failed record(s); other records remain available.`);
}
const uixtWorkflowManager = createUixtWorkflowManager({
  executeStep: executeUixtWorkflowStep,
  persist: workflow => uixtWorkflowStore.save(workflow),
  maxConcurrentDevices: UIXT_MAX_CONCURRENT_DEVICES,
});


function trackActiveRunCompletion(run) {
  run.completion = new Promise(resolve => { run.resolveCompletion = resolve; });
  activeRunCompletion = run.completion;
}

async function pruneTestcaseSnapshots(items = [...runs.values()]) {
  const referenced = items.map(run => run?.testcase?.snapshot).filter(Boolean);
  const result = await testcaseSnapshotStore.prune({ referenced });
  if (result.overQuota) console.warn("[HttpRunner Harness] Testcase snapshots exceed the 100 MB quota; referenced snapshots were retained.");
  return result;
}

async function persistRuns({ strict = false, items = [...runs.values()] } = {}) {
  try {
    if (strict) {
      // Complete fallible snapshot maintenance before writing the terminal
      // run-history state. Otherwise a prune failure could leave disk marked
      // finished while persistRunCompletion rolls the in-memory marker back.
      await pruneTestcaseSnapshots(items);
      await persistUixtRunHistory(snapshot => saveRunHistory(RUN_HISTORY_FILE, snapshot), items);
    } else {
      await saveRunHistory(RUN_HISTORY_FILE, items);
      await pruneTestcaseSnapshots(items);
    }
  } catch (error) {
    console.error("[HttpRunner Harness] Could not persist run history:", error.message);
    if (strict) {
      const persistenceError = new Error(error?.message || "Could not persist run history.", { cause: error });
      persistenceError.statusCode = 500;
      persistenceError.uixtHistoryPersistenceFailure = true;
      throw persistenceError;
    }
  }
}

// Use this only from mutation paths that are not already inside the queue.
// Queue the snapshot creation as well as the write, so it cannot capture stale
// in-memory state before waiting behind a deletion or archive-maintenance task.
function persistRunsQueued(options) {
  return runHistoryMutationQueue.run(() => persistRuns(options));
}

function json(res, status, value) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}

function isLocalRequest(req) {
  const host = (req.headers.host || "").split(":")[0].toLowerCase();
  if (!["127.0.0.1", "localhost"].includes(host)) return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return ["127.0.0.1", "localhost"].includes(parsed.hostname) && parsed.port === String(server.address()?.port ?? PORT);
  } catch {
    return false;
  }
}

async function readJson(req, limit = 32 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("Request body too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}


export function normalizeMcpDeviceList(payload) {
  if (!payload || typeof payload !== "object") throw new Error("UIXT returned an invalid device list.");
  const androidDevices = Array.isArray(payload.androidDevices) ? payload.androidDevices.filter(value => typeof value === "string" && value.trim()) : [];
  const iosDevices = Array.isArray(payload.iosDevices) ? payload.iosDevices.filter(value => typeof value === "string" && value.trim()) : [];
  return {
    androidDevices: [...new Set(androidDevices)],
    iosDevices: [...new Set(iosDevices)],
    totalCount: new Set([...androidDevices, ...iosDevices]).size,
  };
}

export function validateDeviceSelection(devices, platform, serial) {
  if (!["android", "ios"].includes(platform)) throw new Error("Device platform must be android or ios.");
  if (typeof serial !== "string" || !serial.trim() || serial.length > 512) throw new Error("Choose a valid device serial.");
  const available = platform === "android" ? devices.androidDevices : devices.iosDevices;
  if (!Array.isArray(available) || !available.includes(serial)) throw new Error("The selected device is not in the latest discovered device list. Refresh devices and try again.");
  return { platform, serial };
}


export function sanitizeUixtData(value, key = "", depth = 0) {
  if (SENSITIVE_FIELD.test(key)) return "[REDACTED]";
  if (depth > 6) return "[TRUNCATED]";
  if (typeof value === "string") return value.length > 2000 ? value.slice(0, 2000) + "…[TRUNCATED]" : value;
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.slice(0, 50).map(item => sanitizeUixtData(item, "", depth + 1));
  if (value && typeof value === "object") {
    const entries = Object.entries(value).slice(0, 100).map(([name, item]) => [name, sanitizeUixtData(item, name, depth + 1)]);
    return Object.fromEntries(entries);
  }
  return String(value);
}

function getUixtDeviceSession(device, processGeneration) {
  if (!device) return null;
  return uixtDeviceSessionStore.getActive(device, processGeneration);
}

async function openUixtDeviceSession(device, processGeneration, reason) {
  if (!device) return null;
  return uixtDeviceSessionStore.open({ device, mcpProcessGeneration: processGeneration, reason });
}

async function syncUixtSessionSelection(previousDevice, nextDevice, processGeneration, reason = "device-list-refreshed") {
  return reconcileUixtSessionSelection({ store: uixtDeviceSessionStore, previousDevice, nextDevice, processGeneration, reason });
}

async function captureUixtScreenshots(result, run) {
  const blocks = Array.isArray(result?.content) ? result.content : [];
  const images = blocks.filter(item => item?.type === "image" && typeof item.data === "string");
  const audit = run.uixt.audit;
  const before = audit?.before ?? {};
  const device = run.device ?? null;
  const sessionId = before.sessionId ?? getUixtDeviceSession(device, before.mcpProcessGeneration)?.id ?? null;
  run.uixt.sessionId = sessionId;
  const saved = [];
  run.uixt.screenshotCaptureErrors = [];
  for (const image of images.slice(0, 10)) {
    try {
      const record = await uixtScreenshotStore.save({
        data: image.data,
        mimeType: image.mimeType,
        runId: run.id,
        operationId: run.operationId,
        requestId: run.requestId,
        workflowId: before.workflowId ?? null,
        workflowStepId: before.workflowStepId ?? null,
        sessionId,
        toolName: run.toolName,
        device,
      });
      saved.push(record);
    } catch (error) {
      const message = String(error?.message || error).slice(0, 300);
      run.uixt.screenshotCaptureError = message;
      run.uixt.screenshotCaptureErrors.push(message);
    }
  }
  const linked = linkUixtOperationArtifacts({
    audit: run.uixt.audit,
    operationId: run.operationId,
    sessionId,
    screenshots: saved,
    screenshotCaptureErrors: run.uixt.screenshotCaptureErrors,
  });
  run.uixt.sessionId = linked.sessionId;
  if (linked.audit) run.uixt.audit = linked.audit;
  return saved;
}

function sanitizeUixtToolResult(result, screenshots = []) {
  const safe = sanitizeUixtData(result);
  if (!Array.isArray(result?.content) || !Array.isArray(safe?.content)) return safe;
  let imageIndex = 0;
  safe.content = result.content.map((item, index) => {
    if (item?.type !== "image") return sanitizeUixtData(item);
    const screenshot = screenshots[imageIndex++];
    return {
      type: "image",
      mimeType: typeof item.mimeType === "string" ? item.mimeType : null,
      ...(screenshot ? { screenshotId: screenshot.id, url: screenshot.url } : { omitted: true }),
    };
  });
  return safe;
}

async function executeUixtToolInternal(name, args, device = selectedDevice, options = {}) {
  const startedAt = new Date().toISOString();
  const runId = crypto.randomUUID();
  const auditRecord = options.auditRecord
    ? { ...sanitizeUixtData(options.auditRecord), operationId: runId, requestId: options.requestId ?? null }
    : null;
  const run = {
    id: runId, command: "uixt:" + name, kind: "uixt", operationId: null, requestId: options.requestId ?? null, toolName: name,
    device: device ? { platform: device.platform, serial: device.serial } : null,
    uixt: { arguments: sanitizeUixtData(args), audit: auditRecord }, status: "running", args: [],
    startedAt, events: [], clients: new Set(), controller: new AbortController(),
  };
  run.operationId = run.id;
  run.uixt.operationId = run.id;
  await runHistoryMutationQueue.run(async () => {
    runs.set(run.id, run);
    await persistUixtRunHistory(
      snapshot => saveRunHistory(RUN_HISTORY_FILE, snapshot),
      [...runs.values()],
      () => runs.delete(run.id),
    );
  });
  publish(run, "status", { status: "running", operationId: run.operationId, toolName: name });
  try {
    const result = await getMcpService().callTool(name, args, options);
    run.uixt.screenshots = await captureUixtScreenshots(result, run);
    run.uixt.result = sanitizeUixtToolResult(result, run.uixt.screenshots);
    const toolFailure = getUixtToolFailure(result);
    if (toolFailure) throw new Error(toolFailure);
    run.status = "succeeded";
    if (run.uixt.audit) run.uixt.audit = finalizeUixtAudit(run.uixt.audit, { outcome: "succeeded", connection: options.getAuditConnection?.() ?? null, finishedAt: new Date().toISOString() });
    run.exitCode = 0;
    run.signal = null;
    run.finishedAt = new Date().toISOString();
    run.durationMs = Math.max(0, Date.parse(run.finishedAt) - Date.parse(startedAt));
    // Do not report success until the terminal audit/history snapshot is durable.
    // If this write fails, the catch path records an uncertain outcome instead.
    await persistRunsQueued({ strict: true });
    publish(run, "complete", { status: run.status, toolName: name, finishedAt: run.finishedAt, durationMs: run.durationMs });
    for (const client of run.clients) client.end();
    run.clients.clear();
    return result;
  } catch (error) {
    if (error?.uixtHistoryPersistenceFailure === true) {
      applyUixtHistoryPersistenceFailure(run, error);
    } else {
      run.status = "failed";
      run.uixt.error = sanitizeUixtData(error.message);
      run.uixt.failureCategory = classifyUixtFailure(error);
      run.uixt.recoveryHint = getUixtRecoveryHint(run.uixt.failureCategory);
      run.uixt.outcomeAssessment = getUixtOutcomeAssessment(run.uixt.failureCategory);
      run.finishedAt = new Date().toISOString();
      if (run.uixt.audit) run.uixt.audit = finalizeUixtAudit(run.uixt.audit, {
        outcome: getUixtAuditOutcome(run.uixt.outcomeAssessment),
        connection: options.getAuditConnection?.() ?? null,
        finishedAt: run.finishedAt,
      });
      if (error && typeof error === "object") error.uixtOutcomeAssessment = run.uixt.outcomeAssessment;
      if (run.uixt.outcomeAssessment.requiresVerification) {
        run.uixt.verification = { status: "verification_required", requestedAt: run.finishedAt, note: "" };
      }
      run.exitCode = 1;
      run.signal = null;
      run.durationMs = Math.max(0, Date.parse(run.finishedAt) - Date.parse(startedAt));
    }
    // A terminal history write can fail after the MCP action has already run.
    // Preserve the result in memory, downgrade to verification-required, and
    // never let a second storage failure erase the response/error notification.
    try {
      await persistRunsQueued({ strict: true });
    } catch (persistenceError) {
      const assessment = applyUixtHistoryPersistenceFailure(run, persistenceError);
      if (error && typeof error === "object") error.uixtOutcomeAssessment = assessment;
      console.error("[UIXT] Terminal operation history remains unsaved; outcome requires verification:", persistenceError.message);
    }
    publish(run, "error", { message: error.message, code: "UIXT_TOOL_FAILED", failureCategory: run.uixt.failureCategory, recoveryHint: run.uixt.recoveryHint });
    publish(run, "complete", { status: run.status, toolName: name, finishedAt: run.finishedAt, durationMs: run.durationMs });
    for (const client of run.clients) client.end();
    run.clients.clear();
    throw error;
  }
}


function executeUixtTool(name, args, device = selectedDevice, options = {}) {
  const operation = executeUixtToolInternal(name, args, device, options);
  activeUixtOperations.add(operation);
  operation.finally(() => activeUixtOperations.delete(operation)).catch(() => {});
  return operation;
}

async function executeUixtWorkflowStep(step, workflow) {
  return runDeviceOperation(async () => {
  const service = getMcpService();
  const status = service.getStatus();
  if (status.state !== "ready" || status.toolListStale) throw new Error("UIXT MCP 或工具定义尚未就绪，工作流步骤已阻止。");
  const tool = service.tools.find(item => item.name === step.toolName);
  if (!tool) throw new Error("工作流工具已不存在：" + step.toolName);
  const riskLevel = uixtPolicy.resolveRisk(step.toolName, tool.description || "");
  if (uixtPolicy.isBlocked(step.toolName)) throw new Error("工具被本地 UIXT 安全策略禁止：" + step.toolName);
  if (uixtPolicy.requiresConfirmation(riskLevel) && step.confirmHighRisk !== true) {
    throw new Error("工作流步骤缺少风险确认：" + step.id + "（" + riskLevel + "）");
  }
  const args = { ...(step.arguments ?? {}) };
  const argumentValidation = validateUixtArgumentSize(args, uixtPolicy.maxArgumentBytes);
  if (!argumentValidation.valid) throw new Error("工作流步骤参数超过安全策略限制：" + step.id);
  const binding = validateUixtWorkflowDevice({ step, tool, devices: discoveredDevices, status });
  if (!binding.valid) throw new Error(binding.error);
  const device = binding.device;
  const preconditions = evaluateUixtPreconditions({ tool, status, devices: discoveredDevices, selectedDevice: device, policy: uixtPolicy });
  if (!preconditions.allowed) throw new Error(preconditions.issues.map(issue => issue.message).join(" "));
  if (device) await openUixtDeviceSession(device, status.processGeneration, "workflow-target-device");
  const properties = tool.inputSchema?.properties ?? {};
  if (preconditions.requiresDevice) {
    if (!device) throw new Error("设备操作步骤必须明确指定目标设备。");
    if (Object.hasOwn(properties, "platform")) args.platform = device.platform;
    if (Object.hasOwn(properties, "serial")) args.serial = device.serial;
  }
  const requestId = crypto.randomUUID();
  try {
    if (!await uixtRequestGuard.claim(requestId)) throw new Error("工作流步骤请求 ID 重复，已阻止执行。");
  } catch (error) {
    throw new Error("无法安全登记工作流步骤请求，已阻止执行：" + error.message);
  }
  const auditConnection = () => {
    const current = service.getStatus();
    return {
      mcpState: current.state,
      mcpProcessGeneration: current.processGeneration,
      sessionId: getUixtDeviceSession(device, current.processGeneration)?.id ?? null,
      deviceListStale: Boolean(discoveredDevices.deviceListStale),
      deviceListRefreshedAt: discoveredDevices.refreshedAt,
      selectedDevice: selectedDevice ? { platform: selectedDevice.platform, serial: selectedDevice.serial } : null,
      operationDevice: device ? { platform: device.platform, serial: device.serial } : null,
      workflowId: workflow.id,
      workflowStepId: step.id,
    };
  };
  const auditRecord = createUixtAuditRecord({
    operationId: requestId, toolName: step.toolName, riskLevel, device,
    arguments: sanitizeUixtData(args), connection: auditConnection(),
  });
  const processGeneration = status.processGeneration;
  const result = await executeUixtTool(step.toolName, args, device, {
    expectedToolListRevision: status.toolListRevision, requestId, auditRecord, getAuditConnection: auditConnection,
  });
  const after = service.getStatus();
  if (after.state !== "ready" || after.processGeneration !== processGeneration) {
    if (after.processGeneration !== processGeneration) await closeUixtSessionsForMcpReconnect(uixtDeviceSessionStore, processGeneration, after.processGeneration);
    if (preconditions.requiresDevice) discoveredDevices = markDeviceListStale(discoveredDevices, "MCP restarted during a workflow step.");
    const error = new Error("MCP 在工作流步骤执行期间重启；请重新扫描设备并核实设备端结果。");
    error.uixtOutcomeAssessment = getUixtOutcomeAssessment("unknown");
    throw error;
  }
  return sanitizeUixtData(result);
  }, step.device ?? null);
}

function readMcpTextPayload(result) {
  if (result?.isError) throw new Error("UIXT MCP tool reported an error.");
  for (const item of result?.content || []) {
    if (item.type !== "text" || typeof item.text !== "string") continue;
    try { return JSON.parse(item.text); } catch {}
  }
  throw new Error("UIXT MCP tool returned no structured JSON payload.");
}

export function validateTestcasePath(input) {
  if (typeof input !== "string" || !input.trim()) throw new Error("Choose a testcase file.");
  if (input.includes("\0") || path.isAbsolute(input)) throw new Error("Use a relative testcase path inside the workspace.");
  const normalized = path.normalize(input);
  if (normalized === ".." || normalized.startsWith(`..${path.sep}`)) throw new Error("Path escapes the workspace.");
  if (![".yaml", ".yml", ".json"].includes(path.extname(normalized).toLowerCase())) {
    throw new Error("Only YAML and JSON HttpRunner testcase files can be run from this workspace.");
  }
  return normalized;
}


export function validateReportPath(input) {
  if (typeof input !== "string" || !input.trim()) throw new Error("Choose a report file.");
  if (input.includes("\0") || path.isAbsolute(input)) throw new Error("Use a relative report path inside the workspace.");
  const normalized = path.normalize(input);
  if (normalized === ".." || normalized.startsWith(`..${path.sep}`)) throw new Error("Path escapes the workspace.");
  if (!normalized.startsWith(`reports${path.sep}`)) throw new Error("Reports can only be accessed inside the reports directory.");
  if (![".html", ".htm", ".json", ".log"].includes(path.extname(normalized).toLowerCase())) throw new Error("Unsupported report file type.");
  return normalized;
}

import { summarizeReport, associateRunReports } from "./report-association.mjs";
export { summarizeReport, associateRunReports };

export function reportContentType(relativePath) {
  const extension = path.extname(String(relativePath || "")).toLowerCase();
  if (extension === ".html" || extension === ".htm") return "text/html; charset=utf-8";
  if (extension === ".json") return "application/json; charset=utf-8";
  if (extension === ".log") return "text/plain; charset=utf-8";
  throw new Error("Unsupported report file type.");
}

async function listWorkspaceReports() {
  return scanWorkspaceReports(WORKSPACE);
}

async function readWorkspaceReport(relativePath) {
  const safe = validateReportPath(relativePath);
  const report = await readWorkspaceReportContent(WORKSPACE, safe);
  return { path: safe.split(path.sep).join("/"), ...report };
}


export function summarizeExecutionResult(output) {
  const parsed = parseHttpRunnerOutput(typeof output === "string" ? output : "");
  const safeText = value => typeof value === "string"
    ? value.replace(/(password|passwd|token|secret|authorization|cookie|api[-_]?key)=([^\\s]+)/gi, "$1=[REDACTED]").slice(0, 1000)
    : null;
  const records = parsed.records.slice(-200).map(record => ({
    id: record.id, kind: record.kind, status: record.status,
    name: typeof record.name === "string" ? record.name.slice(0, 240) : null,
    message: safeText(record.message),
    durationMs: Number.isFinite(record.durationMs) ? record.durationMs : null,
  }));
  const failures = records.filter(record => record.status === "failed");
  return {
    status: failures.length ? "failed" : parsed.records.some(record => record.status === "passed") ? "passed" : "unknown",
    totals: parsed.totals, records, failures,
    diagnostics: parsed.unparsed.slice(-30).map(item => ({ line: item.line, message: safeText(item.message) })),
  };
}

export function summarizeHttpRunnerDetails(input) {
  const parsed = parseHttpRunnerSummary(input);
  const clean = value => {
    if (value === null || value === undefined) return value;
    if (typeof value === "object") return sanitizeUixtData(value);
    if (typeof value !== "string") return value;
    try { return JSON.stringify(sanitizeUixtData(JSON.parse(value))); } catch {}
    return value
      .replace(/([?&](?:password|passwd|token|secret|authorization|cookie|api[-_]?key)=)[^&#\s]+/gi, "$1[REDACTED]")
      .replace(/(["']?(?:password|passwd|token|secret|authorization|cookie|api[-_]?key)["']?\s*[:=]\s*["']?)[^"'&,\s}]+/gi, "$1[REDACTED]")
      .slice(0, 500);
  };
  return {
    status: parsed.status, durationMs: parsed.durationMs, totals: parsed.totals,
    cases: parsed.cases.slice(0, 100).map(item => ({
      id: item.id, name: clean(item.name), status: item.status, durationMs: item.durationMs,
      steps: item.steps.slice(0, 200).map(step => ({
        id: step.id, name: clean(step.name), type: step.type, status: step.status, durationMs: step.durationMs,
        ...(Number.isSafeInteger(step.sourceLine) && step.sourceLine > 0 ? { sourceLine: step.sourceLine } : Number.isSafeInteger(step.line) && step.line > 0 ? { sourceLine: step.line } : {}),
        ...(Number.isSafeInteger(step.sourceColumn) && step.sourceColumn > 0 ? { sourceColumn: step.sourceColumn } : {}),
        request: step.request ? sanitizeUixtData({ method: clean(step.request.method), url: clean(step.request.url), headers: step.request.headers ?? null }) : null,
        response: step.response ? sanitizeUixtData({ statusCode: step.response.status_code ?? step.response.statusCode ?? null, headers: step.response.headers ?? null }) : null,
        validations: step.validations.slice(0, 50).map(v => ({ check: clean(v.check), assertion: clean(v.assertion), expected: sanitizeUixtData(v.expected), checkValue: sanitizeUixtData(v.checkValue), message: clean(v.message), status: v.status })),
        actions: step.actions.slice(0, 50).map(a => ({ name: clean(a.name), params: sanitizeUixtData(a.params), options: sanitizeUixtData(a.options), durationMs: a.durationMs, error: clean(a.error) }))
      }))
    }))
  };
}


export function summarizeRetryOutcomes(history) {
  const byId = new Map(history.map(run => [run.id, run]));
  const rootOf = run => {
    let current = run, seen = new Set();
    while (current?.retryOf && byId.has(current.retryOf) && !seen.has(current.id)) {
      seen.add(current.id);
      current = byId.get(current.retryOf);
    }
    return current || run;
  };
  const groups = new Map();
  for (const run of history) {
    const root = rootOf(run);
    if (!groups.has(root.id)) groups.set(root.id, { original: root, attempts: [] });
    if (run.id !== root.id) groups.get(root.id).attempts.push(run);
  }
  const outcomes = [];
  for (const { original, attempts } of groups.values()) {
    if (!["failed", "error"].includes(original.status) || !original.finishedAt || !attempts.length) continue;
    attempts.sort((a, b) => (a.retryAttempt ?? 0) - (b.retryAttempt ?? 0) || String(a.startedAt).localeCompare(String(b.startedAt)));
    const latest = attempts[attempts.length - 1];
    outcomes.push({
      originalRunId: original.id, latestRetryRunId: latest.id,
      attempts: attempts.length, status: ["succeeded", "passed"].includes(latest.status) ? "recovered" :
        ["failed", "error"].includes(latest.status) ? "still_failing" : "inconclusive",
      originalStatus: original.status, latestStatus: latest.status,
      testcase: original.args?.[1] || null
    });
  }
  return outcomes.sort((a, b) => String(a.originalRunId).localeCompare(String(b.originalRunId)));
}

const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
})[char]);

export function renderQualityReportHtml(history, generatedAt = new Date().toISOString()) {
  const quality = summarizeHistoryQuality(history, 100);
  const retries = summarizeRetryOutcomes(history);
  const rows = history.filter(run => run.finishedAt).slice(0, 100).map(run =>
    "<tr><td>"+escapeHtml(run.startedAt)+"</td><td>"+escapeHtml(run.args?.[1] || run.command || "run")+"</td><td>"+escapeHtml(run.status)+"</td><td>"+escapeHtml(run.durationMs ?? "—")+"</td><td>"+escapeHtml(run.id)+"</td></tr>"
  ).join("");
  const retryRows = retries.map(item =>
    "<tr><td>"+escapeHtml(item.testcase || item.originalRunId)+"</td><td>"+escapeHtml(item.attempts)+"</td><td>"+escapeHtml(item.status)+"</td><td>"+escapeHtml(item.latestStatus)+"</td></tr>"
  ).join("");
  return "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>HttpRunner Harness 测试质量报告</title><style>body{font:14px/1.6 system-ui,sans-serif;max-width:1100px;margin:36px auto;padding:0 20px;color:#182235}h1,h2{margin-top:28px}table{border-collapse:collapse;width:100%;margin:14px 0}th,td{border:1px solid #d8deea;padding:8px;text-align:left;overflow-wrap:anywhere}th{background:#f1f4f9}.stats{display:flex;gap:18px;flex-wrap:wrap}.stat{padding:12px 16px;border:1px solid #d8deea;border-radius:8px}</style><h1>HttpRunner Harness 测试质量报告</h1><p>生成时间："+escapeHtml(generatedAt)+"</p><div class=\"stats\"><div class=\"stat\">统计执行："+quality.window+"</div><div class=\"stat\">成功："+quality.successful+"</div><div class=\"stat\">失败："+quality.failed+"</div><div class=\"stat\">成功率："+escapeHtml(quality.successRate === null ? "—" : quality.successRate+"%")+"</div></div><h2>质量趋势</h2><p>新回归："+quality.regressions.length+"；连续失败："+quality.recurringFailures.length+"；结果波动："+quality.flakyCases.length+"</p><h2>重跑结果</h2><p>已重跑失败记录："+retries.length+"；已恢复："+retries.filter(item=>item.status==="recovered").length+"；仍失败："+retries.filter(item=>item.status==="still_failing").length+"</p><table><thead><tr><th>用例</th><th>重跑次数</th><th>判定</th><th>最新状态</th></tr></thead><tbody>"+(retryRows||"<tr><td colspan=\"4\">暂无重跑记录</td></tr>")+"</tbody></table><h2>最近执行记录</h2><table><thead><tr><th>开始时间</th><th>用例/命令</th><th>状态</th><th>耗时(ms)</th><th>执行 ID</th></tr></thead><tbody>"+(rows||"<tr><td colspan=\"5\">暂无执行记录</td></tr>")+"</tbody></table></html>";
}

function escapeCsvCell(value) {
  let text = String(value ?? "");
  if (/^[\s]*[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

export function renderQualityReportCsv(history) {
  const columns = ["started_at", "finished_at", "testcase", "status", "duration_ms", "run_id", "retry_attempt", "retry_of", "failed_step_count"];
  const rows = history.filter(run => run.finishedAt).slice(0, 100).map(run => [
    run.startedAt, run.finishedAt, run.args?.[1] || run.command || "run", run.status,
    Number.isFinite(run.durationMs) ? run.durationMs : "",
    run.id, Number.isInteger(run.retryAttempt) ? run.retryAttempt : 0,
    run.retryOf || "", Array.isArray(run.failedSteps) ? run.failedSteps.length : summarizeFailedSteps(run.resultDetails).length
  ]);
  return "\uFEFF" + [columns, ...rows].map(row => row.map(escapeCsvCell).join(",")).join("\r\n") + "\r\n";
}

export function summarizeFailedSteps(details) {
  const failures = [];
  for (const testcase of details?.cases || []) {
    for (const step of testcase.steps || []) {
      const failedValidations = (step.validations || []).filter(item => item.status === "failed");
      const failedActions = (step.actions || []).filter(item => item.error);
      if (step.status !== "failed" && !failedValidations.length && !failedActions.length) continue;
      failures.push({
        testcaseId: testcase.id, testcaseName: testcase.name,
        stepId: step.id, stepName: step.name, stepType: step.type,
        ...(Number.isSafeInteger(step.sourceLine) && step.sourceLine > 0 ? { sourceLine: step.sourceLine } : {}),
        ...(Number.isSafeInteger(step.sourceColumn) && step.sourceColumn > 0 ? { sourceColumn: step.sourceColumn } : {}),
        durationMs: step.durationMs,
        validations: failedValidations.map(item => ({ check: item.check, assertion: item.assertion, expected: item.expected, checkValue: item.checkValue, message: item.message })),
        actionErrors: failedActions.map(item => ({ name: item.name, error: item.error })),
        request: step.request ? { method: step.request.method, url: step.request.url } : null,
        responseStatus: step.response?.statusCode ?? null
      });
    }
  }
  return failures.slice(0, 500);
}

export function summarizeRun(run) {
  return sanitizeRunEventPayload({
    id: run.id, command: run.command || "run", status: run.status, args: [...run.args], retryOf: run.retryOf ?? null, retryAttempt: run.retryAttempt ?? 0,
    ...(run.kind === "uixt" ? { operationId: run.operationId || run.id, kind: "uixt", toolName: run.toolName, device: run.device ?? null, failureCategory: run.uixt?.failureCategory ?? null, recoveryHint: run.uixt?.recoveryHint ?? null, outcomeAssessment: run.uixt?.outcomeAssessment ?? null, verification: run.uixt?.verification ?? null } : {}),
    ...(run.parentRunId ? { parentRunId: run.parentRunId, rerunMode: run.rerunMode ?? null, startNodeId: run.startNodeId ?? null } : {}),
    ...(run.queuedAt ? { queuedAt: run.queuedAt, queuePosition: run.finishedAt ? null : runScheduler.getQueuePosition(run.id) } : {}),
    startedAt: run.startedAt, finishedAt: run.finishedAt || null,
    exitCode: run.exitCode ?? null, signal: run.signal ?? null,
    ...(run.testcase ? { testcase: run.testcase } : {}),
    reports: run.reports ?? [],
    reportDiscovery: run.reportDiscovery ?? "not_applicable",
    ...(run.sourceLocationMapping ? { sourceLocationMapping: run.sourceLocationMapping } : {}),
    durationMs: Number.isFinite(run.durationMs) ? run.durationMs : null,
    error: run.error ?? run.uixt?.error ?? null,
    ...(run.kind === "uixt" ? { uixt: run.uixt ?? null } : {}),
    hasOutput: typeof run.output === "string" && run.output.length > 0,
    resultSummary: run.resultSummary ?? null,
    resultDetails: run.resultDetails ?? null,
    failedSteps: run.failedSteps ?? summarizeFailedSteps(run.resultDetails),
    ...(run.workflow ? { workflow: run.workflow, workflowResults: run.workflowResults ?? [] } : {}),
  });
}

export function compareRunHistory(current, previous) {
  if (!current || !previous) return null;
  const key = item => (item.name || item.id || "").trim().toLowerCase();
  const before = new Map((previous.resultDetails?.cases || []).map(item => [key(item), item]));
  const after = new Map((current.resultDetails?.cases || []).map(item => [key(item), item]));
  const cases = [];
  for (const [name, item] of after) {
    const old = before.get(name);
    if (!old) { cases.push({ name: item.name || name, change: "added", status: item.status, durationMs: item.durationMs, previousDurationMs: null, durationDeltaMs: null }); continue; }
    const delta = Number.isFinite(item.durationMs) && Number.isFinite(old.durationMs) ? item.durationMs - old.durationMs : null;
    if (item.status !== old.status || (delta !== null && delta !== 0)) cases.push({ name: item.name || name, change: item.status !== old.status ? "status_changed" : "duration_changed", status: item.status, previousStatus: old.status, durationMs: item.durationMs, previousDurationMs: old.durationMs, durationDeltaMs: delta });
  }
  for (const [name, item] of before) if (!after.has(name)) cases.push({ name: item.name || name, change: "removed", previousStatus: item.status, previousDurationMs: item.durationMs });
  const a = Number.isFinite(current.durationMs) ? current.durationMs : null, b = Number.isFinite(previous.durationMs) ? previous.durationMs : null;
  return { previousRunId: previous.id, previousStartedAt: previous.startedAt, statusChanged: current.status !== previous.status, previousStatus: previous.status, currentStatus: current.status, durationDeltaMs: a !== null && b !== null ? a - b : null, cases };
}

export function summarizeHistoryQuality(history, limit = 30) {
  const completed = history.filter(run => run.finishedAt).slice(0, Math.max(1, Math.min(100, limit)));
  const chronological = [...completed].reverse();
  const successful = completed.filter(run => ["succeeded", "passed"].includes(run.status)).length;
  const failed = completed.filter(run => ["failed", "error"].includes(run.status)).length;
  const interrupted = completed.filter(run => run.status === "interrupted").length;
  const observations = new Map();
  for (const run of chronological) for (const item of run.resultDetails?.cases || []) {
    const name = String(item.name || item.id || "unnamed").trim();
    if (!observations.has(name)) observations.set(name, []);
    observations.get(name).push({ runId: run.id, status: item.status });
  }
  const regressions = [], recurringFailures = [], flakyCases = [];
  for (const [name, entries] of observations) {
    const latest = entries[entries.length - 1], previous = entries[entries.length - 2];
    const failedCount = entries.filter(entry => entry.status === "failed").length;
    let consecutiveFailures = 0;
    for (let i = entries.length - 1; i >= 0 && entries[i].status === "failed"; i--) consecutiveFailures++;
    if (latest.status === "failed" && previous?.status === "passed") regressions.push({ name, runId: latest.runId, previousRunId: previous.runId, consecutiveFailures });
    if (consecutiveFailures >= 2) recurringFailures.push({ name, runId: latest.runId, consecutiveFailures, failedCount, executions: entries.length });
    if (failedCount > 0 && entries.some(entry => entry.status === "passed")) flakyCases.push({ name, failedCount, executions: entries.length, latestStatus: latest.status });
  }
  const rate = successful + failed ? Math.round(successful / (successful + failed) * 1000) / 10 : null;
  return { window: completed.length, successful, failed, interrupted, successRate: rate,
    uixt: summarizeUixtQuality(completed),
    regressions, recurringFailures, flakyCases };
}

export function validateCommandRequest(command, args) {
  const entry = listHttpRunnerCommands().find(item => item.name === command);
  if (!entry) throw new Error("Unknown HttpRunner command.");
  if (!entry.available) throw new Error("This command is not yet available in the managed workbench.");
  if (!Array.isArray(args) || args.length > 128 || args.some(value => typeof value !== "string" || value.includes("\0") || value.length > 8192)) {
    throw new Error("Command arguments must be an array of at most 128 safe strings.");
  }
  return [command, ...args];
}

function validateMcpConfigPath(input) {
  if (typeof input !== "string" || !input.trim()) return null;
  if (input.includes("\0") || path.isAbsolute(input)) throw new Error("MCP 配置必须使用项目内相对路径。");
  const normalized = path.normalize(input.trim());
  if (normalized === ".." || normalized.startsWith(".." + path.sep) || path.extname(normalized).toLowerCase() !== ".json") {
    throw new Error("MCP 配置必须是项目目录内的 JSON 文件。");
  }
  return normalized;
}

function validateProxyUrl(input) {
  if (typeof input !== "string" || !input.trim()) return null;
  let parsed;
  try { parsed = new URL(input.trim()); } catch { throw new Error("代理地址必须是有效的 HTTP/HTTPS URL。"); }
  if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) throw new Error("代理地址仅支持 HTTP/HTTPS URL。");
  return input.trim();
}

function validateCaseTimeout(input) {
  if (input === undefined || input === null || input === "") return null;
  const value = Number(input);
  if (!Number.isFinite(value) || value <= 0 || value > 86400) throw new Error("用例超时必须大于 0 且不超过 86400 秒。");
  return value;
}

function validateLogLevel(input) {
  if (input === undefined || input === null || input === "") return null;
  const value = String(input).trim().toUpperCase();
  if (!["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"].includes(value)) {
    throw new Error("日志级别仅支持 DEBUG、INFO、WARNING、ERROR 或 CRITICAL。");
  }
  return value;
}

export function buildRetryRunInput(run) {
  if (!run || !run.finishedAt || !["failed", "error"].includes(run.status)) throw new Error("Only completed failed runs can be retried.");
  if ((run.retryAttempt ?? 0) >= 3) throw new Error("Retry limit reached (3 attempts per original run).");
  const args = Array.isArray(run.args) ? run.args : [];
  if (args[0] !== "run" || typeof args[1] !== "string") throw new Error("This history entry has no retryable testcase.");
  const flags = new Set(args.slice(2));
  const valueAfter = flag => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : undefined; };
  return {
    testcase: validateTestcasePath(args[1]),
    logLevel: valueAfter("--log-level") || "",
    genHtmlReport: flags.has("--gen-html-report"),
    saveTests: flags.has("--save-tests"),
    continueOnFailure: flags.has("--continue-on-failure"),
    httpStat: flags.has("--http-stat"),
    logRequestsOff: flags.has("--log-requests-off"),
    logPlugin: flags.has("--log-plugin"),
    enableAutoPopupHandler: flags.has("--enable-auto-popup-handler"),
    proxyUrl: valueAfter("--proxy-url") || "",
    caseTimeout: valueAfter("--case-timeout") || "",
    mcpConfig: valueAfter("--mcp-config") || "",
  };
}

export function buildHrpArgs(input) {
  const testcase = validateTestcasePath(input.testcase);
  const args = ["run", testcase, "--log-json"];
  const logLevel = validateLogLevel(input.logLevel);
  if (logLevel) args.push("--log-level", logLevel);
  if (input.genHtmlReport === true) args.push("--gen-html-report");
  if (input.saveTests === true) args.push("--save-tests");
  if (input.continueOnFailure === true) args.push("--continue-on-failure");
  if (input.httpStat === true) args.push("--http-stat");
  if (input.logRequestsOff === true) args.push("--log-requests-off");
  if (input.logPlugin === true) args.push("--log-plugin");
  if (input.enableAutoPopupHandler === true) args.push("--enable-auto-popup-handler");
  const proxyUrl = validateProxyUrl(input.proxyUrl);
  if (proxyUrl) args.push("--proxy-url", proxyUrl);
  const caseTimeout = validateCaseTimeout(input.caseTimeout);
  if (caseTimeout !== null) args.push("--case-timeout", String(caseTimeout));
  const mcpConfig = validateMcpConfigPath(input.mcpConfig);
  if (mcpConfig) args.push("--mcp-config", mcpConfig);
  return args;
}

async function workspaceFile(relative) {
  const safe = validateTestcasePath(relative);
  const candidate = path.resolve(WORKSPACE, safe);
  const rootReal = await realpath(WORKSPACE);
  const fileReal = await realpath(candidate);
  if (!fileReal.startsWith(rootReal + path.sep)) throw new Error("Resolved testcase is outside the workspace.");
  await access(fileReal);
  return { safe, absolute: fileReal };
}

export async function listTestcases({ maxFiles = 2000, maxEntries = 20000, budgetMs = 3000 } = {}) {
  const startedAt = Date.now();
  const workspace = WORKSPACE;
  const output = [];
  const warnings = [];
  const pending = [{ directory: workspace, depth: 0 }];
  let visitedEntries = 0;
  let truncated = false;
  while (pending.length) {
    if (Date.now() - startedAt > budgetMs || visitedEntries >= maxEntries || output.length >= maxFiles) {
      truncated = true;
      break;
    }
    const current = pending.pop();
    if (current.depth > 8) { warnings.push("部分目录超过 8 层，已跳过。"); continue; }
    let directory;
    try {
      directory = await opendir(current.directory);
    } catch (error) {
      if (error?.code === "ENOENT" || error?.code === "ENOTDIR") continue;
      warnings.push(`无法读取目录 ${path.relative(workspace, current.directory) || "."}: ${error.message}`);
      continue;
    }
    try {
      for await (const entry of directory) {
        if (++visitedEntries > maxEntries || Date.now() - startedAt > budgetMs || output.length >= maxFiles) {
          truncated = true;
          break;
        }
        if (entry.name.startsWith(".") || ["node_modules", ".git", "dist", "build", "venv", ".venv", "__pycache__", "reports", "logs"].includes(entry.name)) continue;
        const full = path.join(current.directory, entry.name);
        if (entry.isDirectory()) pending.push({ directory: full, depth: current.depth + 1 });
        else if (entry.isFile() && [".yaml", ".yml", ".json"].includes(path.extname(entry.name).toLowerCase())) {
          output.push(path.relative(workspace, full).split(path.sep).join("/"));
        }
      }
    } catch (error) {
      warnings.push(`读取目录时发生错误 ${path.relative(workspace, current.directory) || "."}: ${error.message}`);
    }
    if (truncated) break;
  }
  output.sort();
  return { workspace, files: output, truncated, visitedEntries, durationMs: Date.now() - startedAt, warnings };
}

function publish(run, type, payload = {}) {
  const safePayload = sanitizeRunEventPayload(payload);
  const event = { type, at: new Date().toISOString(), ...safePayload };
  run.events.push(event);
  if (run.events.length > 2000) run.events.shift();
  for (const client of run.clients) client.write(`data: ${JSON.stringify(event)}\n\n`);
}

async function startRun(input, metadata = {}) {
  const args = buildHrpArgs(input);
  const id = crypto.randomUUID();
  const run = { id, status: "queued", args, events: [], clients: new Set(), ...(metadata.retryOf ? { retryOf: metadata.retryOf, retryAttempt: metadata.retryAttempt } : {}), queuedAt: new Date().toISOString(), startedAt: new Date().toISOString(), controller: new AbortController() };
  await runHistoryMutationQueue.run(() => registerRunHistoryEntry({
    runs,
    run,
    persist: items => persistRuns({ strict: true, items }),
  }));
  publish(run, "status", { status: "queued", args });
  runScheduler.enqueue(run, async () => {
    activeRunId = id;
    trackActiveRunCompletion(run);
    run.status = "starting";
    run.startedAt = new Date().toISOString();
    publish(run, "status", { status: "starting", args });
    try {
      const { absolute } = await workspaceFile(input.testcase);
      const source = await readWorkspaceTestcase(WORKSPACE, input.testcase);
      if (input.expectedSha256 && input.expectedSha256 !== source.sha256) {
        const conflict = new Error("Testcase changed on disk since it was opened. Reload before running to avoid executing a different version.");
        conflict.code = "TESTCASE_CONFLICT";
        throw conflict;
      }
      const snapshot = await testcaseSnapshotStore.save({ content: source.content, extension: path.extname(source.path).toLowerCase(), expectedSha256: source.sha256 });
      run.testcase = { path: source.path, sha256: source.sha256, size: source.size, modifiedAt: source.modifiedAt, snapshot: { sha256: snapshot.sha256, extension: snapshot.extension } };
      publish(run, "testcase-snapshot", run.testcase);
      run.reportDiscovery = "scanning";
      run.reportSnapshot = await listWorkspaceReports();
      const relative = path.relative(WORKSPACE, absolute);
      const result = await getEngineService().executeCommand("run", [relative, ...args.slice(2)], {
        cwd: WORKSPACE,
        signal: run.controller.signal,
        onState: state => {
          run.status = state.status;
          publish(run, "status", { ...state, args });
        },
        onOutput: event => publish(run, "log", event),
      });
      run.status = result.status;
      publish(run, "status", { status: result.status, exitCode: result.exitCode, signal: result.signal });
      await finishRun(run, result.exitCode, result.signal);
    } catch (error) {
      run.status = run.controller.signal.aborted ? "cancelled" : "failed";
      run.error = error.message;
      publish(run, "error", { message: error.message, code: "HRP_EXECUTION_FAILED" });
      await finishRun(run, run.status === "failed" ? 1 : null, error.message);
    }
  });
  return run;
}

async function startWorkflowRun(workflow, preflight, options = {}) {
  const id = crypto.randomUUID();
  const run = {
    id, command: "workflow", status: "queued",
    args: preflight.steps.flatMap(step => Array.isArray(step.args) ? step.args : []),
    workflow: { id: workflow.id, name: workflow.name },
    workflowResults: [], events: [], clients: new Set(),
    ...(options.parentRunId ? { parentRunId: options.parentRunId, rerunMode: options.rerunMode, startNodeId: options.startNodeId ?? null } : {}),
    queuedAt: new Date().toISOString(), startedAt: new Date().toISOString(), controller: new AbortController(),
  };
  await runHistoryMutationQueue.run(() => registerRunHistoryEntry({
    runs,
    run,
    persist: items => persistRuns({ strict: true, items }),
  }));
  publish(run, "status", { status: "queued", workflow: run.workflow, totalSteps: preflight.steps.length });
  runScheduler.enqueue(run, async () => {
    activeRunId = id;
    trackActiveRunCompletion(run);
    run.status = "starting";
    run.startedAt = new Date().toISOString();
    publish(run, "status", { status: "starting", workflow: run.workflow, totalSteps: preflight.steps.length });
    try {
      run.reportDiscovery = "scanning";
      run.reportSnapshot = await listWorkspaceReports();
      const result = await executeWorkflowSequence({
        preflight,
        engineService: getEngineService(),
        cwd: WORKSPACE,
        signal: run.controller.signal,
        startNodeId: options.startNodeId ?? null,
        resolveTestcase: async testcase => {
          const resolved = await workspaceFile(testcase);
          return { relative: path.relative(WORKSPACE, resolved.absolute).split(path.sep).join("/"), absolute: resolved.absolute };
        },
        onEvent: event => {
          if (event.type === "log") publish(run, "log", event);
          else if (event.type === "step-complete") {
            run.workflowResults.push(event);
            publish(run, event.type, event);
            void persistRunsQueued();
          } else publish(run, event.type, event);
        },
      });
      run.workflowResults = result.steps;
      run.status = result.status;
      publish(run, "status", { status: result.status, workflow: run.workflow, stepResults: result.steps });
      await finishRun(run, result.exitCode, result.signal);
    } catch (error) {
      run.status = run.controller.signal.aborted ? "cancelled" : "failed";
      run.error = error.message;
      publish(run, "error", { message: error.message, code: "WORKFLOW_EXECUTION_FAILED" });
      await finishRun(run, run.status === "failed" ? 1 : null, null);
    }
  });
  return run;
}

async function startCommand(input) {
  const args = validateCommandRequest(input.command, input.args ?? []);
  const id = crypto.randomUUID();
  const run = { id, command: input.command, status: "queued", args, events: [], clients: new Set(), ...(Array.isArray(input.cleanupPaths) ? { cleanupPaths: input.cleanupPaths } : {}), ...(Array.isArray(input.cleanupDirectories) ? { cleanupDirectories: input.cleanupDirectories } : {}), queuedAt: new Date().toISOString(), startedAt: new Date().toISOString(), controller: new AbortController() };
  await runHistoryMutationQueue.run(() => registerRunHistoryEntry({
    runs,
    run,
    persist: items => persistRuns({ strict: true, items }),
  }));
  publish(run, "status", { status: "queued", command: run.command, args });
  runScheduler.enqueue(run, async () => {
    activeRunId = id;
    trackActiveRunCompletion(run);
    run.status = "starting";
    run.startedAt = new Date().toISOString();
    publish(run, "status", { status: "starting", command: run.command, args });
    await executeRunCommandLifecycle({
      execute: () => getEngineService().executeCommand(run.command, input.args ?? [], {
        cwd: WORKSPACE,
        signal: run.controller.signal,
        ...(Number.isFinite(input.timeoutMs) ? { timeoutMs: Math.max(1, Math.min(input.timeoutMs, 24 * 60 * 60 * 1000 + 60_000)) } : {}),
        onState: state => { run.status = state.status; publish(run, "status", { ...state, command: run.command, args }); },
        onOutput: event => publish(run, "log", event),
      }),
      afterExecute: input.afterExecute,
      onSuccess: async result => {
        run.status = result.status;
        publish(run, "status", { status: result.status, exitCode: result.exitCode, signal: result.signal });
        await finishRun(run, result.exitCode, result.signal);
      },
      onFailure: async error => {
        run.status = run.controller.signal.aborted ? "cancelled" : "failed";
        run.error = error.message;
        publish(run, "status", { status: run.status, command: run.command, args });
        publish(run, "error", { message: error.message, code: error.code || "HRP_EXECUTION_FAILED" });
        await finishRun(run, run.status === "failed" ? 1 : null, error.message);
      },
    });
  });
  return run;
}
async function finishRun(run, code, signal) {
  return runHistoryMutationQueue.run(() => finishRunUnlocked(run, code, signal));
}

async function finishRunUnlocked(run, code, signal) {
  if (run.finishedAt) return;
  await cleanupRunTemporaryAssets(run, {
    unlinkFile: unlink,
    removeDirectory: rm,
    onCleanupError: (kind, error) => publish(run, "error", {
      message: (kind === "file" ? "临时 HAR 清理失败：" : "HAR multipart 临时文件清理失败：") + error.message,
      code: kind === "file" ? "HAR_TEMP_CLEANUP_FAILED" : "HAR_MULTIPART_TEMP_CLEANUP_FAILED",
    }),
  });
  run.output = run.events.filter(event => event.type === "log").map(event => event.stream === "stderr" ? "[stderr] " + event.text : event.text).join("").slice(-12000);
  run.resultSummary = summarizeExecutionResult(run.output);
  if (run.command === "boom") run.performanceSummary = parseBoomerOutput(run.output);
  if (run.reportSnapshot) {
    try {
      run.reports = associateRunReports(run.reportSnapshot, await listWorkspaceReports()).map(report => ({
        ...report,
        runId: run.id,
        ...(run.testcase ? { testcase: {
          path: run.testcase.path,
          sha256: run.testcase.sha256,
          snapshotSha256: run.testcase.snapshot?.sha256 ?? null,
          snapshotExtension: run.testcase.snapshot?.extension ?? null,
        } } : {}),
      }));
      run.reportDiscovery = "completed";
      for (const reportEntry of run.reports) {
        await archiveRunReportEntry(reportEntry, {
          readReport: readWorkspaceReport,
          saveArchive: reportArchiveStore.save,
        });
      }
      const summaryReport = run.reports.find(report => /summary\.json$/i.test(report.path));
      if (summaryReport) {
        try {
          const report = summaryReport.archiveSha256
            ? await reportArchiveStore.read(summaryReport.archiveSha256)
            : await readWorkspaceReport(summaryReport.path);
          if (report.sha256 !== summaryReport.sha256) {
            throw new Error("Report content changed after association; refusing to parse a different revision.");
          }
          run.resultDetails = summarizeHttpRunnerDetails(report.content);
          if (run.testcase?.snapshot) {
            try {
              const executedSource = await testcaseSnapshotStore.read(run.testcase.snapshot);
              const mapped = mapHttpRunnerSummaryStepsToSource(
                run.resultDetails, executedSource.content, executedSource.extension,
              );
              run.resultDetails = mapped.details;
              run.sourceLocationMapping = { mappedCount: mapped.mappedCount, reason: mapped.reason };
            } catch (sourceError) {
              // Source navigation is best-effort and must never invalidate a valid HttpRunner report.
              run.sourceLocationMapping = { mappedCount: 0, reason: "snapshot_unavailable" };
            }
          }
        } catch (error) {
          run.resultDetailsError = "HttpRunner summary 解析失败：" + error.message;
        }
      }
    } catch (error) {
      run.reports = [];
      run.reportDiscovery = "failed";
      publish(run, "error", { message: "Report discovery failed: " + error.message, code: "REPORT_DISCOVERY_FAILED" });
    }
  }
  await persistRunCompletion(run, {
    code,
    signal,
    persist: () => persistRuns({ strict: true }),
  });
  if (activeRunId === run.id) activeRunId = null;
  publish(run, "complete", { status: run.status, exitCode: code, signal, finishedAt: run.finishedAt, reports: run.reports ?? [], reportDiscovery: run.reportDiscovery ?? "not_applicable" });
  for (const client of run.clients) client.end();
  run.clients.clear();
  run.resolveCompletion?.();
  if (activeRunCompletion === run.completion) activeRunCompletion = null;
}


let runtimeInitializationController;
function getRuntimeInitializationController() {
  if (!runtimeInitializationController) runtimeInitializationController = createRuntimeInitializationController(getRuntimeManager());
  return runtimeInitializationController;
}
function startRuntimeInitialization() {
  getRuntimeInitializationController().start();
}
async function getHrpStatus() {
  return getRuntimeInitializationController().getSnapshot();
}
const handleRuntimeHttpRoute = createRuntimeHttpRouteHandler({
  getRuntimeInitializationController,
  getApplicationServiceLifecycle,
});
const handlePluginHttpRoute = createPluginHttpRouteHandler({ pluginManager });
const handleHarHttpRoute = createHarHttpRouteHandler({
  getWorkspace: () => WORKSPACE,
  readJson,
  json,
  startCommand,
});

const server = http.createServer(async (req, res) => {
  if (!isLocalRequest(req)) return json(res, 403, { error: "Localhost requests only." });
  if (shuttingDown) return json(res, 503, { error: "Workbench is shutting down. Retry after it is available." });
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  try {
    const runtimeRoute = await handleRuntimeHttpRoute(req.method, url.pathname);
    if (runtimeRoute) return json(res, runtimeRoute.statusCode, runtimeRoute.body);
    const pluginRoute = await handlePluginHttpRoute(req.method, url.pathname);
    if (pluginRoute) return json(res, pluginRoute.statusCode, pluginRoute.body);
    if (req.method === "GET" && url.pathname === "/api/health") return json(res, 200, createWorkbenchHealthResponse());
    if (req.method === "GET" && url.pathname === "/api/workflows") return json(res, 200, { workflows: await listStoredWorkflows(WORKFLOW_STORAGE_ROOT) });
    if (req.method === "GET" && url.pathname === "/api/workflow-capabilities") {
      return json(res, 200, { capabilities: listWorkflowExecutionCapabilities() });
    }
    const workflowRerunMatch = url.pathname.match(/^\/api\/runs\/([0-9a-f-]+)\/retry-workflow$/i);
    if (req.method === "POST" && workflowRerunMatch) {
      const previous = runs.get(workflowRerunMatch[1]);
      if (!previous) return json(res, 404, { error: "Run not found." });
      if (!previous.finishedAt || !previous.workflow?.id) return json(res, 409, { error: "Only completed workflow runs can be rerun." });
      const body = await readJson(req);
      const mode = body.mode === "from-node" ? "from-node" : body.mode === "full" ? "full" : null;
      if (!mode) return json(res, 400, { error: "Rerun mode must be full or from-node." });
      let workflow;
      try { workflow = await readStoredWorkflow(WORKFLOW_STORAGE_ROOT, previous.workflow.id); }
      catch (error) { return json(res, 409, { error: "The saved workflow is no longer available. Save it again before rerunning.", detail: error.message }); }
      const preflight = inspectWorkflowExecution(workflow);
      if (!preflight.runnable) return json(res, 409, { error: "The currently saved workflow is no longer executable.", preflight });
      let startNodeId = null;
      if (mode === "from-node") {
        startNodeId = typeof body.startNodeId === "string" ? body.startNodeId : "";
        const failedStep = (previous.workflowResults || []).find(step => step.nodeId === startNodeId);
        if (!failedStep || failedStep.nodeType !== "request" || !["failed", "timed_out"].includes(failedStep.status)) {
          return json(res, 400, { error: "Choose a request node that failed or timed out in the original workflow run. Context-dependent extract/assert nodes must be rerun from their preceding request node." });
        }
        if (!preflight.steps.some(step => step.nodeId === startNodeId)) {
          return json(res, 409, { error: "The selected node is not present in the currently saved workflow." });
        }
      }
      try {
        const run = await startWorkflowRun(workflow, preflight, { parentRunId: previous.id, rerunMode: mode, startNodeId });
        return json(res, 202, { id: run.id, parentRunId: previous.id, rerunMode: mode, startNodeId, status: run.status });
      } catch (error) { return json(res, 409, { error: error.message }); }
    }
    if (req.method === "POST" && url.pathname === "/api/workflows/run") {
      const body = await readJson(req, 1024 * 1024);
      const workflow = body.workflow ?? (body.workflowId ? await readStoredWorkflow(WORKFLOW_STORAGE_ROOT, body.workflowId) : null);
      if (!workflow) return json(res, 400, { error: "Provide a workflow document or workflowId." });
      const preflight = inspectWorkflowExecution(workflow);
      if (!preflight.runnable) return json(res, 409, { error: "Workflow is not executable by the current adapter set.", preflight });
      const run = await startWorkflowRun(workflow, preflight);
      return json(res, 202, { id: run.id, status: run.status, workflow: run.workflow, totalSteps: preflight.steps.length });
    }
    if (req.method === "POST" && url.pathname === "/api/workflows/preflight") {
      const body = await readJson(req, 1024 * 1024);
      const workflow = body.workflow ?? body;
      return json(res, 200, { preflight: inspectWorkflowExecution(workflow) });
    }
    if (req.method === "POST" && url.pathname === "/api/workflows") {
      const body = await readJson(req, 1024 * 1024);
      const workflow = body.workflow ?? body;
      return json(res, 201, { workflow: await saveStoredWorkflow(WORKFLOW_STORAGE_ROOT, workflow) });
    }
    const workflowIdSegment = url.pathname.startsWith("/api/workflows/") ? url.pathname.slice("/api/workflows/".length) : "";
    if (workflowIdSegment && !workflowIdSegment.includes("/") && req.method === "GET") {
      return json(res, 200, { workflow: await readStoredWorkflow(WORKFLOW_STORAGE_ROOT, decodeURIComponent(workflowIdSegment)) });
    }
    if (workflowIdSegment && !workflowIdSegment.includes("/") && req.method === "PUT") {
      const id = decodeURIComponent(workflowIdSegment);
      const body = await readJson(req, 1024 * 1024);
      const workflow = body.workflow ?? body;
      if (workflow.id !== id) return json(res, 400, { error: "Workflow id in the URL must match the document." });
      return json(res, 200, { workflow: await saveStoredWorkflow(WORKFLOW_STORAGE_ROOT, workflow) });
    }
    if (workflowIdSegment && !workflowIdSegment.includes("/") && req.method === "DELETE") {
      return json(res, 200, await deleteStoredWorkflow(WORKFLOW_STORAGE_ROOT, decodeURIComponent(workflowIdSegment)));
    }
    if (req.method === "GET" && url.pathname === "/api/engine/services") {
      return json(res, 200, { services: ["server", "mcphost"].map(command => ({
        command,
        status: managedHttpRunnerServices.get(command)?.getStatus() ?? { command, state: "stopped", running: false, pid: null, exitCode: null, signal: null, error: null },
        logCount: managedHttpRunnerLogs.get(command)?.length ?? 0,
      })) });
    }
    const managedServiceMatch = url.pathname.match(/^\/api\/engine\/services\/(server|mcphost)(?:\/(start|stop|input|logs|health))?$/);
    if (managedServiceMatch) {
      const [, command, action] = managedServiceMatch;
      const service = managedHttpRunnerServices.get(command);
      if (req.method === "GET" && !action) return json(res, 200, service?.getStatus() ?? { command, state: "stopped", running: false, pid: null, exitCode: null, signal: null, error: null });
      if (req.method === "GET" && action === "logs") return json(res, 200, { command, logs: managedHttpRunnerLogs.get(command) ?? [] });
      if (req.method === "GET" && action === "health") return json(res, 200, { command, readiness: service ? await service.checkReadiness() : { configured: false, ready: false, statusCode: null, error: "Service has not been started." } });
      if (req.method === "POST" && action === "start") {
        if (service?.getStatus().running || ["starting", "stopping"].includes(service?.getStatus().state)) return json(res, 409, { error: "The requested HttpRunner service is already active.", status: service.getStatus() });
        const body = await readJson(req);
        const args = body.args ?? [];
        if (!Array.isArray(args) || args.length > 64 || args.some(value => typeof value !== "string" || value.includes("\0") || value.length > 4096)) return json(res, 400, { error: "Service args must be an array of at most 64 safe strings." });
        const requestedCwd = path.resolve(WORKSPACE, typeof body.cwd === "string" && body.cwd.trim() ? body.cwd : ".");
        let cwd;
        try { cwd = await realpath(requestedCwd); }
        catch { return json(res, 400, { error: "Service working directory does not exist." }); }
        const cwdInfo = await stat(cwd);
        if (!cwdInfo.isDirectory()) return json(res, 400, { error: "Service working directory must be a directory." });
        const workspaceRoot = await realpath(WORKSPACE);
        const relativeCwd = path.relative(workspaceRoot, cwd);
        if (relativeCwd === ".." || relativeCwd.startsWith(".." + path.sep) || path.isAbsolute(relativeCwd)) return json(res, 400, { error: "Service working directory must stay inside the workspace." });
        const healthUrl = command === "server" ? (body.healthUrl ?? null) : null;
        if (healthUrl !== null && (typeof healthUrl !== "string" || healthUrl.length > 2048 || !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/[^\s]*)?$/i.test(healthUrl))) return json(res, 400, { error: "Health URL must be a localhost HTTP URL." });
        const logs = [];
        managedHttpRunnerLogs.set(command, logs);
        let managed;
        try {
          managed = new HttpRunnerManagedService({ runtimeManager: getRuntimeManager(), command, args, healthUrl, onOutput: entry => {
            logs.push({ ...entry, timestamp: new Date().toISOString() });
            if (logs.length > MANAGED_SERVICE_LOG_LIMIT) logs.splice(0, logs.length - MANAGED_SERVICE_LOG_LIMIT);
          } });
          managedHttpRunnerServices.set(command, managed);
          return json(res, 202, { status: await managed.start({ cwd }) });
        } catch (error) {
          if (managed) managedHttpRunnerServices.set(command, managed);
          return json(res, error instanceof TypeError ? 400 : 500, { error: error.message, status: managed?.getStatus() ?? null });
        }
      }
      if (req.method === "POST" && action === "stop") {
        if (!service) return json(res, 200, { command, state: "stopped", running: false, pid: null, exitCode: null, signal: null, error: null });
        const status = await service.stop();
        return json(res, status.state === "failed" ? 503 : 200, { status });
      }
      if (req.method === "POST" && action === "input") {
        if (command !== "mcphost" || !service) return json(res, 409, { error: "mcphost is not running." });
        const body = await readJson(req, 20 * 1024);
        try { return json(res, 200, { status: service.sendInput(body.text) }); }
        catch (error) { return json(res, 400, { error: error.message }); }
      }
    }
    if (req.method === "GET" && url.pathname === "/api/capabilities") return json(res, 200, { commands: listHttpRunnerCommands() });
    if (req.method === "GET" && url.pathname === "/api/mcp/uixt/status") return json(res, 200, getMcpService().getStatus());
    if (req.method === "POST" && url.pathname === "/api/mcp/uixt/start") return json(res, 200, await getApplicationServiceLifecycle().start());
    if (req.method === "POST" && url.pathname === "/api/mcp/uixt/stop") {
      // Cancellation must bypass the device queue so it can terminate the
      // currently running MCP request instead of waiting behind that request.
      const result = await getApplicationServiceLifecycle().stopMcp();
      if (!result?.running) {
        await uixtDeviceSessionStore.closeActive({ reason: "mcp-stopped" });
        selectedDevice = null;
        discoveredDevices = { androidDevices: [], iosDevices: [], refreshedAt: null, mcpProcessGeneration: null, deviceListStale: true, deviceListError: null, selectionRestoreError: null };
      }
      return json(res, result?.running ? 503 : 200, result);
    }
    if (req.method === "GET" && url.pathname === "/api/mcp/uixt/recovery-diagnostics") {
      const current = uixtWorkflowManager.list();
      const activeIds = new Set(current.map(item => item.id));
      const workflows = [...current, ...uixtWorkflowHistory.filter(item => !activeIds.has(item.id))];
      const sessions = uixtDeviceSessionStore.list({ limit: 500 }).sessions;
      const screenshots = (await uixtScreenshotStore.list({ limit: 500 })).items;
      const diagnostics = diagnoseUixtAssociations({ runs: [...runs.values()], workflows, sessions, screenshots });
      diagnostics.screenshotStorage = uixtScreenshotDiagnostics;
      return json(res, 200, diagnostics);
    }
    if (req.method === "GET" && url.pathname === "/api/mcp/uixt/device-report") {
      const current = uixtWorkflowManager.list();
      const activeIds = new Set(current.map(item => item.id));
      const history = uixtWorkflowHistory.filter(item => !activeIds.has(item.id));
      const issueStates = await uixtIssueStore.list();
      return json(res, 200, summarizeUixtDeviceReport({ workflows: [...current, ...history], issueStates }));
    }
    if (req.method === "GET" && (url.pathname === "/api/mcp/uixt/audit" || url.pathname === "/api/mcp/uixt/audit.csv")) {
      const params = Object.fromEntries(["from", "to", "tool", "risk", "outcome", "serial", "limit", "offset"]
        .map(key => [key, url.searchParams.get(key)]).filter(([, value]) => value != null));
      try {
        const isExport = url.pathname.endsWith(".csv");
        const activeWorkflows = uixtWorkflowManager.list();
        const activeWorkflowIds = new Set(activeWorkflows.map(workflow => workflow.id));
        const workflowsForAudit = [
          ...activeWorkflows,
          ...uixtWorkflowHistory.filter(workflow => !activeWorkflowIds.has(workflow.id)),
        ];
        const result = queryUixtAuditRecords([...runs.values()], {
          ...params,
          workflows: workflowsForAudit,
          limit: isExport ? 5000 : params.limit,
          offset: isExport ? 0 : params.offset,
        });
        if (isExport) {
          const csv = renderUixtAuditCsv(result.records);
          res.writeHead(200, {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": 'attachment; filename="httprunner-harness-uixt-audit.csv"',
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          });
          return res.end(csv);
        }
        return json(res, 200, result);
      } catch (error) {
        return json(res, 400, { error: error.message });
      }
    }
    if (req.method === "GET" && url.pathname === "/api/mcp/uixt/sessions") {
      const filters = Object.fromEntries(["serial", "platform", "status", "limit", "offset"]
        .map(key => [key, url.searchParams.get(key)]).filter(([, value]) => value != null));
      try {
        if (filters.limit != null) filters.limit = Number(filters.limit);
        if (filters.offset != null) filters.offset = Number(filters.offset);
        return json(res, 200, uixtDeviceSessionStore.list(filters));
      } catch (error) {
        return json(res, 400, { error: error.message });
      }
    }
    const uixtSessionTimelineMatch = url.pathname.match(/^\/api\/mcp\/uixt\/sessions\/([0-9a-f-]{36})\/timeline$/i);
    if (uixtSessionTimelineMatch && req.method === "GET") {
      const timeline = uixtDeviceSessionStore.timeline(uixtSessionTimelineMatch[1]);
      if (!timeline) return json(res, 404, { error: "Device session not found." });
      const sessionId = uixtSessionTimelineMatch[1];
      for (const run of runs.values()) {
        if (run.kind !== "uixt") continue;
        const audit = run.uixt?.audit;
        if (!audit || (audit.before?.sessionId !== sessionId && audit.after?.sessionId !== sessionId)) continue;
        timeline.events.push({
          id: "operation-" + run.id, kind: "operation", type: "uixt-operation",
          at: audit.requestedAt || run.startedAt, finishedAt: audit.finishedAt || run.finishedAt || null,
          details: {
            action: audit.action || run.toolName, outcome: audit.outcome || run.status,
            riskLevel: audit.riskLevel, workflowId: audit.before?.workflowId ?? null,
            workflowStepId: audit.before?.workflowStepId ?? null, operationId: audit.operationId || run.id,
          },
        });
      }
      const screenshots = await uixtScreenshotStore.list({ sessionId, limit: 500 });
      for (const screenshot of screenshots.items) {
        timeline.events.push({
          id: "screenshot-" + screenshot.id, kind: "screenshot", type: "uixt-screenshot",
          at: screenshot.capturedAt, details: {
            screenshotId: screenshot.id, url: screenshot.url, toolName: screenshot.toolName,
            operationId: screenshot.operationId, workflowId: screenshot.workflowId,
            workflowStepId: screenshot.workflowStepId, mimeType: screenshot.mimeType,
          },
        });
      }
      timeline.events.sort((a, b) => String(a.at || "").localeCompare(String(b.at || "")));
      return json(res, 200, timeline);
    }
    const uixtSessionMatch = url.pathname.match(/^\/api\/mcp\/uixt\/sessions\/([0-9a-f-]{36})$/i);
    if (uixtSessionMatch && req.method === "GET") {
      const session = uixtDeviceSessionStore.get(uixtSessionMatch[1]);
      return session ? json(res, 200, { session }) : json(res, 404, { error: "Device session not found." });
    }
    if (req.method === "GET" && url.pathname === "/api/mcp/uixt/screenshots") {
      const filters = Object.fromEntries(["runId", "operationId", "workflowId", "workflowStepId", "sessionId", "limit", "offset"]
        .map(key => [key, url.searchParams.get(key)]).filter(([, value]) => value != null));
      try {
        if (filters.limit != null) filters.limit = Number(filters.limit);
        if (filters.offset != null) filters.offset = Number(filters.offset);
        return json(res, 200, await uixtScreenshotStore.list(filters));
      } catch (error) {
        return json(res, 400, { error: error.message });
      }
    }
    const uixtScreenshotMatch = url.pathname.match(/^\/api\/mcp\/uixt\/screenshots\/([0-9a-f-]{36})$/i);
    if (uixtScreenshotMatch && req.method === "GET") {
      try {
        const screenshot = await uixtScreenshotStore.read(uixtScreenshotMatch[1]);
        if (!screenshot) return json(res, 404, { error: "Screenshot not found." });
        res.writeHead(200, {
          "content-type": screenshot.metadata.mimeType,
          "content-length": screenshot.bytes.length,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-disposition": 'inline; filename="uixt-screenshot-' + screenshot.metadata.id + '"',
        });
        return res.end(screenshot.bytes);
      } catch (error) {
        return json(res, 500, { error: error.message });
      }
    }
    if (uixtScreenshotMatch && req.method === "DELETE") {
      try {
        const deleted = await uixtScreenshotStore.delete(uixtScreenshotMatch[1]);
        return json(res, deleted ? 200 : 404, { deleted });
      } catch (error) {
        return json(res, 500, { error: error.message });
      }
    }
    if (req.method === "GET" && url.pathname === "/api/mcp/uixt/issues") {
      return json(res, 200, { issues: await uixtIssueStore.list() });
    }
    const uixtIssueMatch = url.pathname.match(/^\/api\/mcp\/uixt\/issues\/([A-Za-z0-9._-]{1,128}(?::|%3A)[A-Za-z0-9._-]{1,64})$/i);
    if (uixtIssueMatch && req.method === "POST") {
      const body = await readJson(req, 4096);
      try {
        const issue = await uixtIssueStore.update({
          id: decodeURIComponent(uixtIssueMatch[1]),
          status: body.status,
          note: body.note || "",
          actor: "workbench",
          expectedUpdatedAt: body.expectedUpdatedAt,
        });
        return json(res, 200, { issue });
      } catch (error) {
        return json(res, error.statusCode || 500, { error: error.message });
      }
    }
    if (req.method === "GET" && url.pathname === "/api/mcp/uixt/lab") {
      const status = getMcpService().getStatus();
      return json(res, 200, summarizeUixtDeviceLab({ devices: discoveredDevices, selectedDevice, mcpStatus: status, history: [...runs.values()] }));
    }
    if (req.method === "GET" && url.pathname === "/api/mcp/uixt/devices") {
      const status = getMcpService().getStatus();
      return json(res, 200, { ...discoveredDevices, selectedDevice, deviceSelectionPending: Boolean(desiredDeviceSelection && !selectedDevice), desiredDeviceSelection, connection: summarizeDeviceConnection(discoveredDevices, selectedDevice, status.state, status.processGeneration) });
    }
    if (req.method === "POST" && url.pathname === "/api/mcp/uixt/devices/refresh") {
      return await runDeviceOperation(async () => {
        try {
        const service = getMcpService();
        const status = service.getStatus();
        if (status.state !== "ready") {
          discoveredDevices = { ...discoveredDevices, deviceListStale: true, deviceListError: "UIXT MCP is not ready." };
          return json(res, 409, { error: "UIXT MCP is not ready; reconnect before scanning devices.", status });
        }
        const processGeneration = status.processGeneration;
        if (discoveredDevices.mcpProcessGeneration != null && discoveredDevices.mcpProcessGeneration !== processGeneration) {
          await closeUixtSessionsForMcpReconnect(uixtDeviceSessionStore, discoveredDevices.mcpProcessGeneration, processGeneration);
        }
        const result = await service.callTool("list_available_devices", {});
        const after = service.getStatus();
        if (after.state !== "ready" || after.processGeneration !== processGeneration) {
          discoveredDevices = { ...discoveredDevices, deviceListStale: true, deviceListError: "MCP restarted during device discovery." };
          return json(res, 409, { error: "MCP restarted during device discovery. Scan devices again.", connection: { state: "refresh_required" } });
        }
        const payload = readMcpTextPayload(result);
        discoveredDevices = { ...normalizeMcpDeviceList(payload), refreshedAt: new Date().toISOString(), mcpProcessGeneration: processGeneration, deviceListStale: false, deviceListError: null, selectionRestoreError: null };
        const reconciled = await reconcileSelectedDevice({
          devices: discoveredDevices,
          selectedDevice: selectedDevice ?? desiredDeviceSelection,
          processGeneration,
          selectDevice: async selection => {
            const restored = await service.callTool("select_device", selection);
            const restoredStatus = service.getStatus();
            if (restoredStatus.state !== "ready" || restoredStatus.processGeneration !== processGeneration) {
              throw new Error("MCP restarted while refreshing the selected device.");
            }
            return readMcpTextPayload(restored);
          },
        });
        const previousSelection = selectedDevice ? { platform: selectedDevice.platform, serial: selectedDevice.serial } : null;
        selectedDevice = reconciled.selectedDevice;
        await syncUixtSessionSelection(previousSelection, selectedDevice, processGeneration);
        discoveredDevices = { ...discoveredDevices, selectionRestoreError: reconciled.selectionRestoreError };
        const finalStatus = service.getStatus();
        return json(res, 200, { ...discoveredDevices, selectedDevice, connection: summarizeDeviceConnection(discoveredDevices, selectedDevice, finalStatus.state, finalStatus.processGeneration) });
        } catch (error) {
          discoveredDevices = { ...discoveredDevices, deviceListStale: true, deviceListError: error.message };
          return json(res, 502, { error: error.message, ...discoveredDevices, selectedDevice, connection: { state: "refresh_required", checkedAt: discoveredDevices.refreshedAt } });
        }
      });
    }
    if (req.method === "POST" && url.pathname === "/api/mcp/uixt/devices/select") {
      const body = await readJson(req);
      return await runDeviceOperation(async () => {
        const status = getMcpService().getStatus();
        if (status.state !== "ready") return json(res, 409, { error: "UIXT MCP is not ready; reconnect before selecting a device.", status });
        if (discoveredDevices.deviceListStale) {
          return json(res, 409, { error: "Device list is stale. Refresh devices before selecting one.", connection: { state: "refresh_required" } });
        }
        if (discoveredDevices.mcpProcessGeneration !== status.processGeneration) {
          return json(res, 409, { error: "MCP has reconnected. Refresh the device list before selecting a device.", connection: { state: "refresh_required" } });
        }
        const device = validateDeviceSelection(discoveredDevices, body.platform, body.serial);
        const result = await executeUixtTool("select_device", device, device);
        const after = getMcpService().getStatus();
        if (after.state !== "ready" || after.processGeneration !== status.processGeneration) {
          return json(res, 409, { error: "MCP restarted while selecting the device. Refresh devices and select again.", connection: { state: "refresh_required" } });
        }
        const payload = readMcpTextPayload(result);
        if (payload.success === false) throw new Error(payload.message || "UIXT could not select this device.");
        const previousDevice = selectedDevice ? { platform: selectedDevice.platform, serial: selectedDevice.serial } : null;
        selectedDevice = { ...device, deviceUUID: payload.deviceUUID || null, selectedAt: new Date().toISOString() };
        desiredDeviceSelection = { platform: device.platform, serial: device.serial };
        await syncUixtSessionSelection(previousDevice, selectedDevice, status.processGeneration, "device-selected");
        discoveredDevices = { ...discoveredDevices, selectionRestoreError: null };
        return json(res, 200, { selectedDevice, result: payload });
      });
    }
    if (req.method === "POST" && url.pathname === "/api/mcp/uixt/devices/clear") {
      return await runDeviceOperation(async () => {
        const previousDevice = selectedDevice ? { platform: selectedDevice.platform, serial: selectedDevice.serial } : null;
        if (previousDevice) await uixtDeviceSessionStore.closeActive({ device: previousDevice, reason: "device-selection-cleared" });
        selectedDevice = null;
        desiredDeviceSelection = null;
        return json(res, 200, { selectedDevice: null });
      });
    }
    if (req.method === "POST" && url.pathname === "/api/mcp/uixt/tools/refresh") {
      const service = getMcpService();
      const tools = await service.refreshTools();
      const status = service.getStatus();
      return json(res, 200, { tools, toolListRevision: status.toolListRevision, status });
    }
    if (req.method === "POST" && url.pathname === "/api/mcp/uixt/workflows") {
      const body = await readJson(req, 512 * 1024);
      const steps = Array.isArray(body.steps) ? body.steps.map(step => ({ ...step, device: step.device ?? body.device ?? null })) : body.steps;
      if (!Array.isArray(steps) || steps.length < 1 || steps.length > 100) return json(res, 400, { error: "工作流必须包含 1-100 个步骤。" });
      const workflowService = getMcpService();
      const workflowStatus = workflowService.getStatus();
      if (workflowStatus.state !== "ready" || workflowStatus.toolListStale) return json(res, 409, { error: "UIXT MCP 或工具定义尚未就绪，请刷新后再启动工作流。" });
      for (const step of steps) {
        if (!step || typeof step.toolName !== "string") return json(res, 400, { error: "工作流步骤缺少 toolName。" });
        if (["list_available_devices", "select_device"].includes(step.toolName)) return json(res, 400, { error: "设备发现和设备选择必须在设备面板中完成，不能放入 UIXT 工作流。" });
        const tool = workflowService.tools.find(item => item.name === step.toolName);
        if (!tool) return json(res, 409, { error: "工作流工具不存在或已更新：" + step.toolName });
        if (uixtPolicy.isBlocked(step.toolName)) return json(res, 403, { error: "工具被本地 UIXT 安全策略禁止：" + step.toolName });
        const riskLevel = uixtPolicy.resolveRisk(step.toolName, tool.description || "");
        if (uixtPolicy.requiresConfirmation(riskLevel) && step.confirmHighRisk !== true) return json(res, 428, { code: "UIXT_WORKFLOW_CONFIRMATION_REQUIRED", stepId: step.id, toolName: step.toolName, riskLevel });
        const size = validateUixtArgumentSize(step.arguments ?? {}, uixtPolicy.maxArgumentBytes);
        if (!size.valid) return json(res, 413, { error: "工作流步骤参数超过安全策略限制：" + step.id });
        const binding = validateUixtWorkflowDevice({ step, tool, devices: discoveredDevices, status: workflowStatus });
        if (!binding.valid) return json(res, 409, { code: "UIXT_WORKFLOW_DEVICE_INVALID", stepId: step.id, error: binding.error });
        const preconditions = evaluateUixtPreconditions({ tool, status: workflowStatus, devices: discoveredDevices, selectedDevice: binding.device, policy: uixtPolicy });
        if (!preconditions.allowed) return json(res, 409, { code: "UIXT_WORKFLOW_PRECONDITION_FAILED", stepId: step.id, issues: preconditions.issues });
      }
      const requestId = typeof body.requestId === "string" ? body.requestId : crypto.randomUUID();
      try {
        if (!await uixtRequestGuard.claim(requestId)) return json(res, 409, { code: "DUPLICATE_UIXT_WORKFLOW_REQUEST", error: "该工作流请求已提交过，请先检查工作流历史。" });
      } catch (error) {
        return json(res, 503, { code: "UIXT_WORKFLOW_GUARD_UNAVAILABLE", error: "无法安全登记工作流请求，已阻止启动：" + error.message });
      }
      try {
        const workflow = await uixtWorkflowManager.start({ name: body.name, steps });
        return json(res, 202, { id: workflow.id, status: workflow.status, stepCount: workflow.steps.length });
      } catch (error) {
        return json(res, error.statusCode || 400, { error: error.message });
      }
    }
    if (req.method === "GET" && url.pathname === "/api/mcp/uixt/workflows") {
      const current = uixtWorkflowManager.list();
      const activeIds = new Set(current.map(item => item.id));
      const history = uixtWorkflowHistory.filter(item => !activeIds.has(item.id));
      return json(res, 200, { workflows: [...current, ...history].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))), capacity: { ...runDeviceOperation.getCapacity(), queuedWorkflowOperations: uixtWorkflowManager.getCapacity().queuedDeviceOperations } });
    }
    const uixtWorkflowVerification = url.pathname.match(/^\/api\/mcp\/uixt\/workflows\/([0-9a-f-]+)\/steps\/([A-Za-z0-9._-]{1,64})\/verification$/i);
    if (uixtWorkflowVerification && req.method === "POST") {
      const body = await readJson(req, 2048);
      let workflow = await uixtWorkflowManager.verifyStep(uixtWorkflowVerification[1], uixtWorkflowVerification[2], body.decision, body.note);
      if (!uixtWorkflowManager.get(uixtWorkflowVerification[1])) {
        const historicalResult = await uixtWorkflowHistoryMutationQueue.run(async () => {
          // Re-read the current in-memory record inside the queue. Concurrent
          // requests must not prepare candidates from the same stale snapshot.
          const active = uixtWorkflowManager.get(uixtWorkflowVerification[1]);
          const historicalIndex = uixtWorkflowHistory.findIndex(item => item.id === uixtWorkflowVerification[1]);
          const historical = historicalIndex >= 0 ? uixtWorkflowHistory[historicalIndex] : null;
          if (!canVerifyInterruptedUixtHistory(active, historical)) return { status: "not_verifiable" };
          const prepared = await persistInterruptedUixtVerification({
            workflow: historical,
            stepId: uixtWorkflowVerification[2],
            decision: body.decision,
            note: body.note,
            save: candidate => uixtWorkflowStore.save(candidate),
          });
          if (prepared.status === "prepared") {
            // Publish only after the serialized durable write completes.
            uixtWorkflowHistory[historicalIndex] = prepared.workflow;
          }
          return prepared;
        });
        if (historicalResult.status === "conflict") {
          return json(res, 409, { error: "该步骤已有不同的核实决定，不能覆盖。" });
        }
        if (historicalResult.status === "prepared" || historicalResult.status === "unchanged") {
          workflow = structuredClone(historicalResult.workflow);
        }
      }
      return workflow ? json(res, 200, { workflow }) : json(res, 409, { error: "该步骤当前不需要核实，或核实决定无效。" });
    }
    const uixtWorkflowAction = url.pathname.match(/^\/api\/mcp\/uixt\/workflows\/([0-9a-f-]+)(?:\/(pause|resume|cancel|recover))?$/i);
    if (uixtWorkflowAction && req.method === "GET") {
      const workflow = uixtWorkflowManager.get(uixtWorkflowAction[1]) || uixtWorkflowHistory.find(item => item.id === uixtWorkflowAction[1]);
      return workflow ? json(res, 200, { workflow }) : json(res, 404, { error: "UIXT workflow not found." });
    }
    if (uixtWorkflowAction && req.method === "POST" && uixtWorkflowAction[2]) {
      const [, id, action] = uixtWorkflowAction;
      if (action === "recover") {
        // A previous attempt may have durably restored this workflow to paused
        // before its queued-state write failed. Revalidate it below, then retry.
        const restoredInMemory = uixtWorkflowManager.get(id);
        const historical = restoredInMemory || uixtWorkflowHistory.find(item => item.id === id);
        if (!historical || !["interrupted", "paused"].includes(historical.status)) {
          return json(res, 409, { error: "只有已中断或待继续恢复的工作流可以恢复。" });
        }
        const service = getMcpService();
        const status = service.getStatus();
        if (status.state !== "ready" || status.toolListStale) return json(res, 409, { error: "请先重新连接 UIXT MCP 并刷新工具定义。" });
        const pendingSteps = historical.steps.filter(step => ["pending", "verified_not_applied"].includes(step.status));
        if (historical.steps.some(step => ["running", "verification_required", "failed", "interrupted"].includes(step.status))) {
          return json(res, 409, { error: "仍有步骤未完成核实或处于失败状态，不能恢复工作流。" });
        }
        if (historical.steps.some(step => step.device)) {
          const age = discoveredDevices.refreshedAt ? Date.now() - Date.parse(discoveredDevices.refreshedAt) : Infinity;
          if (discoveredDevices.deviceListStale || discoveredDevices.mcpProcessGeneration !== status.processGeneration || age > 30_000) {
            return json(res, 409, { error: "设备状态尚未在当前 MCP 连接中刷新。请先扫描设备，再恢复工作流。" });
          }
        }
        for (const step of pendingSteps) {
          const tool = service.tools.find(item => item.name === step.toolName);
          if (!tool || uixtPolicy.isBlocked(step.toolName)) return json(res, 409, { error: "待恢复步骤的工具不存在或已被安全策略禁止：" + step.toolName });
          const riskLevel = uixtPolicy.resolveRisk(step.toolName, tool.description || "");
          if (uixtPolicy.requiresConfirmation(riskLevel) && step.confirmHighRisk !== true) return json(res, 428, { error: "待恢复步骤缺少风险确认：" + step.id });
          const size = validateUixtArgumentSize(step.arguments ?? {}, uixtPolicy.maxArgumentBytes);
          if (!size.valid) return json(res, 413, { error: "待恢复步骤参数超过安全策略限制：" + step.id });
          const binding = validateUixtWorkflowDevice({ step, tool, devices: discoveredDevices, status });
          if (!binding.valid) return json(res, 409, { error: binding.error });
          const preconditions = evaluateUixtPreconditions({ tool, status, devices: discoveredDevices, selectedDevice: binding.device, policy: uixtPolicy });
          if (!preconditions.allowed) return json(res, 409, { error: preconditions.issues.map(issue => issue.message).join(" ") });
        }
        const restored = await registerHistoricalUixtWorkflowForRecovery(uixtWorkflowManager, historical);
        if (!restored) return json(res, 409, { error: "工作流包含不可安全重放的步骤，已阻止恢复。" });
        const resumed = await uixtWorkflowManager.resume(id);
        return resumed ? json(res, 202, { workflow: resumed }) : json(res, 409, { error: "工作流恢复未能启动。" });
      }
      const workflow = action === "pause" ? await uixtWorkflowManager.pause(id)
        : action === "resume" ? await uixtWorkflowManager.resume(id)
        : await uixtWorkflowManager.cancel(id);
      return workflow ? json(res, 200, { workflow }) : json(res, 409, { error: "UIXT workflow cannot perform this action in its current state." });
    }
    if (req.method === "GET" && url.pathname === "/api/mcp/uixt/policy") {
      const service = getMcpService();
      return json(res, 200, {
        confirmationRequired: ["high", ...[...uixtPolicy.confirmationRequired].filter(value => value !== "high")],
        blockedTools: [...uixtPolicy.blockedTools],
        maxArgumentBytes: uixtPolicy.maxArgumentBytes,
        requireFreshDeviceState: uixtPolicy.requireFreshDeviceState,
        tools: service.tools.map(tool => ({ name: tool.name, riskLevel: uixtPolicy.resolveRisk(tool.name, tool.description || ""), blocked: uixtPolicy.isBlocked(tool.name) })),
      });
    }
    if (req.method === "GET" && url.pathname === "/api/mcp/uixt/tools") {
      const status = getMcpService().getStatus();
      if (status.state !== "ready") return json(res, 409, { error: "UIXT MCP server is not ready.", status });
      if (status.toolListStale) return json(res, 409, { error: "UIXT tool definitions are stale. Refresh the tool list before calling tools.", status });
      return json(res, 200, { tools: getMcpService().tools, toolListRevision: status.toolListRevision });
    }
    if (req.method === "POST" && url.pathname === "/api/mcp/uixt/call") {
      const body = await readJson(req);
      const requestId = body.requestId || crypto.randomUUID();
      const preflightService = getMcpService();
      const preflightTool = preflightService.tools.find(item => item.name === body.name);
      if (!preflightTool) return json(res, 409, { error: "所选 UIXT 工具已不存在，请刷新工具列表。" });
      const riskLevel = uixtPolicy.resolveRisk(body.name, preflightTool.description || "");
      if (uixtPolicy.isBlocked(body.name)) {
        return json(res, 403, { code: "UIXT_TOOL_BLOCKED_BY_POLICY", toolName: body.name, error: "该工具已被本地 UIXT 安全策略禁止执行。" });
      }
      const argumentValidation = validateUixtArgumentSize(body.arguments ?? {}, uixtPolicy.maxArgumentBytes);
      if (!argumentValidation.valid) {
        return json(res, 413, { code: "UIXT_ARGUMENT_LIMIT_EXCEEDED", maxBytes: uixtPolicy.maxArgumentBytes, sizeBytes: argumentValidation.sizeBytes, error: "工具参数超过本地安全策略限制。" });
      }
      if (uixtPolicy.requiresConfirmation(riskLevel) && body.confirmHighRisk !== true) {
        return json(res, 428, { code: "UIXT_HIGH_RISK_CONFIRMATION_REQUIRED", riskLevel, toolName: body.name, error: "该工具属于需要确认的操作，必须明确确认后才能执行。" });
      }
      const preflightProperties = preflightTool.inputSchema?.properties ?? {};
      const preflightRequiresDevice = !["list_available_devices", "select_device"].includes(body.name)
        && (Object.hasOwn(preflightProperties, "platform") || Object.hasOwn(preflightProperties, "serial"));
      const queuedDevice = preflightRequiresDevice ? selectedDevice : null;
      try {
        if (!await uixtRequestGuard.claim(requestId)) return json(res, 409, { error: "该操作请求已提交过。请先检查执行历史和设备实际状态，再决定是否重新操作。", code: "DUPLICATE_UIXT_REQUEST", requestId });
      } catch (error) {
        const unavailable = /valid UIXT requestId/.test(error.message) ? 400 : 503;
        return json(res, unavailable, { error: unavailable === 503 ? "无法安全保存 UIXT 请求记录，已阻止本次操作。请检查应用数据目录的磁盘空间和写入权限后重试。" : error.message, code: unavailable === 503 ? "UIXT_REQUEST_GUARD_UNAVAILABLE" : "INVALID_UIXT_REQUEST_ID" });
      }
      return await runDeviceOperation(async () => {
        const service = getMcpService();
        const status = service.getStatus();
        if (!Number.isInteger(body.toolListRevision) || body.toolListRevision !== status.toolListRevision) {
          return json(res, 409, { error: "UIXT 工具定义已更新，请刷新工具列表并检查新的参数后重试。", toolListRevision: status.toolListRevision });
        }
        const tool = service.tools.find(item => item.name === body.name);
        if (!tool) return json(res, 409, { error: "所选 UIXT 工具已不存在，请刷新工具列表。", toolListRevision: status.toolListRevision });
        const args = { ...(body.arguments ?? {}) };
        const device = selectedDevice;
        if (preflightRequiresDevice && (!queuedDevice || !device
          || queuedDevice.platform !== device.platform || queuedDevice.serial !== device.serial)) {
          return json(res, 409, { error: "设备选择在操作排队期间发生变化，请检查当前设备并重新提交。" });
        }
        let requestedSelection = null;
        if (body.name === "select_device") {
          if (discoveredDevices.deviceListStale) {
            return json(res, 409, { error: "Device list is stale. Refresh devices before selecting one." });
          }
          if (discoveredDevices.mcpProcessGeneration !== status.processGeneration) {
            return json(res, 409, { error: "MCP has reconnected. Refresh the device list before selecting a device." });
          }
          requestedSelection = validateDeviceSelection(discoveredDevices, args.platform, args.serial);
          args.platform = requestedSelection.platform;
          args.serial = requestedSelection.serial;
        }
        const preconditions = evaluateUixtPreconditions({
          tool, status, devices: discoveredDevices, selectedDevice: device, policy: uixtPolicy,
        });
        if (!preconditions.allowed) {
          return json(res, 409, { code: "UIXT_PRECONDITION_FAILED", issues: preconditions.issues, error: preconditions.issues.map(issue => issue.message).join(" ") });
        }
        const requiresDevice = preconditions.requiresDevice;
        const properties = tool.inputSchema?.properties ?? {};
        if (requiresDevice) {
          if (Object.hasOwn(properties, "platform")) args.platform = device.platform;
          if (Object.hasOwn(properties, "serial")) args.serial = device.serial;
        }
        const processGeneration = status.processGeneration;
        if (discoveredDevices.mcpProcessGeneration != null && discoveredDevices.mcpProcessGeneration !== processGeneration) {
          await closeUixtSessionsForMcpReconnect(uixtDeviceSessionStore, discoveredDevices.mcpProcessGeneration, processGeneration);
        }
        let result;
        try {
          const auditConnection = () => {
            const current = service.getStatus();
            return {
              mcpState: current.state,
              mcpProcessGeneration: current.processGeneration,
              sessionId: getUixtDeviceSession(device, current.processGeneration)?.id ?? null,
              deviceListStale: Boolean(discoveredDevices.deviceListStale),
              deviceListRefreshedAt: discoveredDevices.refreshedAt,
              selectedDevice: selectedDevice ? { platform: selectedDevice.platform, serial: selectedDevice.serial } : null,
            };
          };
          const auditRecord = createUixtAuditRecord({
            operationId: requestId, toolName: body.name, riskLevel,
            device, arguments: sanitizeUixtData(args), connection: auditConnection(),
          });
          result = await executeUixtTool(body.name, args, device, {
            expectedToolListRevision: body.toolListRevision, requestId, auditRecord, getAuditConnection: auditConnection,
          });
        } catch (error) {
          const currentStatus = service.getStatus();
          if (currentStatus.processGeneration !== processGeneration) {
            await closeUixtSessionsForMcpReconnect(uixtDeviceSessionStore, processGeneration, currentStatus.processGeneration);
          }
          if (body.name === "list_available_devices" || body.name === "select_device" || requiresDevice) {
            // Keep the previous selection as a recovery hint, but fail closed
            // until a fresh scan confirms whether the device is still present.
            discoveredDevices = markDeviceListStale(discoveredDevices, error);
          }
          throw error;
        }
        const after = service.getStatus();
        if (after.state !== "ready" || after.processGeneration !== processGeneration) {
          if (after.processGeneration !== processGeneration) await closeUixtSessionsForMcpReconnect(uixtDeviceSessionStore, processGeneration, after.processGeneration);
          if (body.name === "list_available_devices" || body.name === "select_device" || requiresDevice) {
            discoveredDevices = markDeviceListStale(discoveredDevices, "MCP restarted during the device operation.");
          }
          return json(res, 409, { error: "MCP restarted during the tool call. Refresh device and tool state before retrying." });
        }
        if (body.name === "list_available_devices") {
          let normalized;
          try { normalized = normalizeMcpDeviceList(readMcpTextPayload(result)); }
          catch (error) {
            discoveredDevices = { ...discoveredDevices, deviceListStale: true, deviceListError: error.message };
            throw error;
          }
          if (discoveredDevices.mcpProcessGeneration != null && discoveredDevices.mcpProcessGeneration !== processGeneration) {
            await closeUixtSessionsForMcpReconnect(uixtDeviceSessionStore, discoveredDevices.mcpProcessGeneration, processGeneration);
          }
          discoveredDevices = { ...normalized, refreshedAt: new Date().toISOString(), mcpProcessGeneration: processGeneration, deviceListStale: false, deviceListError: null, selectionRestoreError: null };
          const reconciled = await reconcileSelectedDevice({
            devices: discoveredDevices,
            selectedDevice: selectedDevice ?? desiredDeviceSelection,
            processGeneration,
            selectDevice: async selection => {
              const restored = await service.callTool("select_device", selection);
              const restoredStatus = service.getStatus();
              if (restoredStatus.state !== "ready" || restoredStatus.processGeneration !== processGeneration) {
                throw new Error("MCP restarted while refreshing the selected device.");
              }
              return readMcpTextPayload(restored);
            },
          });
          const previousSelection = selectedDevice ? { platform: selectedDevice.platform, serial: selectedDevice.serial } : null;
          selectedDevice = reconciled.selectedDevice;
          await syncUixtSessionSelection(previousSelection, selectedDevice, processGeneration);
          discoveredDevices = { ...discoveredDevices, selectionRestoreError: reconciled.selectionRestoreError };
          return json(res, 200, { result, devices: discoveredDevices, selectedDevice, deviceSelectionPending: Boolean(desiredDeviceSelection && !selectedDevice), selectionRestoreError: reconciled.selectionRestoreError });
        }
        if (body.name === "select_device") {
          const payload = readMcpTextPayload(result);
          if (payload.success === false) throw new Error(payload.message || "UIXT could not select this device.");
          const previousDevice = selectedDevice ? { platform: selectedDevice.platform, serial: selectedDevice.serial } : null;
          if (previousDevice && (previousDevice.platform !== requestedSelection.platform || previousDevice.serial !== requestedSelection.serial)) {
            await uixtDeviceSessionStore.closeActive({ device: previousDevice, reason: "device-selection-changed" });
          }
          selectedDevice = { ...requestedSelection, deviceUUID: payload.deviceUUID || null, selectedAt: new Date().toISOString() };
          desiredDeviceSelection = { platform: requestedSelection.platform, serial: requestedSelection.serial };
          await syncUixtSessionSelection(previousDevice, selectedDevice, processGeneration, "device-selected");
          return json(res, 200, { result, selectedDevice });
        }
        return json(res, 200, result);
      }, queuedDevice);
    }
    if (req.method === "POST" && url.pathname === "/api/testcases/validate") {
      try {
        const body = await readJson(req);
        const extension = path.extname(String(body.path || "")).toLowerCase();
        return json(res, 200, inspectTestcaseContent(body.content, extension));
      } catch (error) {
        return json(res, 400, { valid: false, errors: [{ message: error.message, line: null, column: null }] });
      }
    }
    if (req.method === "PUT" && url.pathname === "/api/testcases/content") {
      try {
        const body = await readJson(req);
        const testcase = await saveWorkspaceTestcase(WORKSPACE, body.path, body.content, body.expectedSha256);
        return json(res, 200, testcase);
      } catch (error) {
        const status = error.code === "TESTCASE_CONFLICT" ? 409 : error.code === "ENOENT" ? 404 : 400;
        return json(res, status, { error: error.message, conflict: error.code === "TESTCASE_CONFLICT" });
      }
    }
    if (req.method === "GET" && url.pathname === "/api/testcases/content") {
      try {
        const testcase = await readWorkspaceTestcase(WORKSPACE, url.searchParams.get("path"));
        return json(res, 200, testcase);
      } catch (error) {
        const status = error.code === "ENOENT" ? 404 : 400;
        return json(res, status, { error: error.message });
      }
    }
    if (req.method === "GET" && url.pathname === "/api/workspace/files") {
      try {
        const result = await listWorkspaceFiles(WORKSPACE, url.searchParams.get("path") || ".");
        return json(res, 200, result);
      } catch (error) {
        const status = error.code === "ENOENT" ? 404 : 400;
        return json(res, status, { error: error.message });
      }
    }
    if (req.method === "GET" && url.pathname === "/api/workspace/file") {
      try {
        const result = await readWorkspaceFile(WORKSPACE, url.searchParams.get("path"));
        return json(res, 200, result);
      } catch (error) {
        const status = error.code === "ENOENT" ? 404 : 400;
        return json(res, status, { error: error.message });
      }
    }
    if (req.method === "GET" && url.pathname === "/api/workspace/python-dependencies") {
      try {
        const result = await inspectProjectPythonRequirements(
          WORKSPACE,
          url.searchParams.get("path") || "requirements.txt",
        );
        return json(res, 200, result);
      } catch (error) {
        const status = error.code === "ENOENT" ? 404 : 400;
        return json(res, status, { error: error.message });
      }
    }
    if (req.method === "GET" && url.pathname === "/api/workspace/python-dependencies/environment") {
      try {
        const manager = getProjectPythonEnvironmentReadManager();
        const environment = await manager.resolve(WORKSPACE);
        return json(res, 200, environment
          ? { source: "project", ...environment }
          : { source: "application-managed", message: "No matching project environment is installed; HttpRunner uses the application-managed Python environment." });
      } catch (error) {
        return json(res, 400, { error: error.message });
      }
    }
    if (req.method === "GET" && url.pathname === "/api/workspace/python-dependencies/environments") {
      try {
        const manager = getProjectPythonEnvironmentReadManager();
        return json(res, 200, await manager.list(WORKSPACE, url.searchParams.get("path") || "requirements.txt"));
      } catch (error) {
        return json(res, error.code === "ENOENT" ? 404 : 400, { error: error.message });
      }
    }
    if (req.method === "POST" && url.pathname === "/api/workspace/python-dependencies/cleanup") {
      try {
        const activeRuns = [...runs.values()].filter(run => ["queued", "running"].includes(run.status));
        if (activeRuns.length) return json(res, 409, {
          error: "Stop or wait for active HttpRunner runs before cleaning old project environments.",
          activeRunCount: activeRuns.length,
        });
        const body = await readJson(req);
        const manager = getProjectPythonEnvironmentReadManager();
        const result = await manager.cleanup(WORKSPACE, {
          keep: body.keep ?? 2,
          relativePath: body.path || "requirements.txt",
        });
        return json(res, 200, result);
      } catch (error) {
        return json(res, error.code === "ENOENT" ? 404 : 400, { error: error.message });
      }
    }
    if (req.method === "POST" && url.pathname === "/api/workspace/python-dependencies/install") {
      try {
        const body = await readJson(req);
        const manager = await getProjectPythonEnvironmentManager();
        const result = await manager.install(WORKSPACE, {
          relativePath: body.path || "requirements.txt",
          expectedSha256: body.expectedSha256,
        });
        return json(res, 200, result);
      } catch (error) {
        const status = error.code === "PROJECT_DEPENDENCIES_CHANGED" ? 409
          : error.code === "ENOENT" ? 404 : 400;
        return json(res, status, { error: error.message, code: error.code || "PROJECT_DEPENDENCY_INSTALL_FAILED" });
      }
    }
    await handleHarHttpRoute(req, res, url.pathname);
    if (res.writableEnded) return;
    if (req.method === "GET" && url.pathname === "/api/testcases") {
      try {
        const scan = await listTestcases();
        return json(res, 200, scan);
      } catch (error) {
        return json(res, 500, { error: "无法扫描当前项目用例：" + error.message, code: "WORKSPACE_SCAN_FAILED" });
      }
    }
    if (req.method === "GET" && url.pathname === "/api/status") {
      startRuntimeInitialization();
      const hrp = await getHrpStatus();
      return json(res, 200, { app: "HttpRunner Harness", workspace: WORKSPACE, hrp, activeRunId: runScheduler.activeRunId, queue: runScheduler.getSnapshot() });
    }
    if (req.method === "POST" && url.pathname === "/api/commands") {
      const body = await readJson(req);
      if (body.command === "boom") return json(res, 400, { error: "Use /api/performance/runs so the testcase is verified inside the active workspace." });
      const run = await startCommand(body);
      return json(res, 202, { id: run.id, command: run.command, status: run.status });
    }
    const retryMatch = url.pathname.match(/^\/api\/runs\/([0-9a-f-]+)\/retry$/i);
    if (req.method === "POST" && retryMatch) {
      const previous = runs.get(retryMatch[1]);
      if (!previous) return json(res, 404, { error: "Run not found." });
      const retryInput = buildRetryRunInput(previous);
      const run = await startRun(retryInput, {
        retryOf: previous.id,
        retryAttempt: (previous.retryAttempt ?? 0) + 1,
      });
      return json(res, 202, { id: run.id, retryOf: previous.id, status: run.status });
    }
    if (req.method === "POST" && url.pathname === "/api/runs") {
      const body = await readJson(req);
      const run = await startRun(body);
      return json(res, 202, { id: run.id, status: run.status });
    }
    if (req.method === "POST" && url.pathname === "/api/results/summary") {
      const body = await readJson(req, 5 * 1024 * 1024);
      return json(res, 200, parseHttpRunnerSummary(body.summary));
    }
    if (req.method === "POST" && url.pathname === "/api/results/parse") {
      const body = await readJson(req, 2 * 1024 * 1024);
      return json(res, 200, parseHttpRunnerOutput(body.output));
    }
    if (req.method === "POST" && url.pathname === "/api/performance/runs") {
      try {
        const body = await readJson(req, 20 * 1024);
        const testcase = await workspaceFile(body.testcase);
        const args = buildBoomerArgs({ ...body, testcase: testcase.safe.split(path.sep).join("/") });
        const run = await startCommand({ command: "boom", args, timeoutMs: (body.runTime ?? 60) * 1000 + 60_000 });
        return json(res, 202, { id: run.id, command: "boom", status: run.status, testcase: testcase.safe, args });
      } catch (error) {
        return json(res, error.code === "ENOENT" ? 404 : 400, { error: error.message, code: "BOOMER_INVALID_CONFIGURATION" });
      }
    }
    if (req.method === "POST" && url.pathname === "/api/performance/summarize") {
      const body = await readJson(req, 2 * 1024 * 1024);
      return json(res, 200, { summary: summarizePerformance(body.samples, { elapsedMs: body.elapsedMs }) });
    }
    if (req.method === "GET" && url.pathname === "/api/reports/archive/status") {
      return json(res, 200, { ...await reportArchiveStore.getUsage(), cleanup: reportArchiveCleanupState });
    }
    if (req.method === "POST" && url.pathname === "/api/reports/archive/retry") {
      try {
        const result = await runHistoryMutationQueue.run(() => retryRunReportArchival({
          runs: [...runs.values()],
          readReport: readWorkspaceReport,
          saveArchive: reportArchiveStore.save,
          persist: () => persistRuns({ strict: true }),
        }));
        return json(res, 200, result);
      } catch (error) {
        return json(res, 500, { error: "Report archive retry failed.", detail: error.message });
      }
    }
    if (req.method === "GET" && url.pathname === "/api/reports/archive/diagnostics") {
      const diagnostics = await runHistoryMutationQueue.run(async () => {
        const referencedArchives = [...runs.values()].flatMap(item =>
          Array.isArray(item.reports) ? item.reports.map(report => report?.archiveSha256).filter(Boolean) : []);
        return reportArchiveStore.diagnose(referencedArchives);
      });
      return json(res, 200, diagnostics);
    }
    if (req.method === "POST" && url.pathname === "/api/reports/archive/quarantine") {
      try {
        const result = await runHistoryMutationQueue.run(async () => {
          const referencedArchives = [...runs.values()].flatMap(item =>
            Array.isArray(item.reports) ? item.reports.map(report => report?.archiveSha256).filter(Boolean) : []);
          return reportArchiveStore.quarantineCorrupt(referencedArchives);
        });
        const maintenance = summarizeReportArchiveMaintenance(result, { action: "quarantine" });
        reportArchiveCleanupState = maintenance.cleanup;
        return json(res, maintenance.httpStatus, { ...result, cleanup: maintenance.cleanup });
      } catch (error) {
        reportArchiveCleanupState = { status: "failed", lastError: error.message, lastRunAt: new Date().toISOString() };
        return json(res, 500, { error: "Corrupt report quarantine failed.", cleanup: reportArchiveCleanupState });
      }
    }
    if (req.method === "POST" && url.pathname === "/api/reports/archive/prune") {
      try {
        const result = await runHistoryMutationQueue.run(async () => {
          const referencedArchives = [...runs.values()].flatMap(item =>
            Array.isArray(item.reports) ? item.reports.map(report => report?.archiveSha256).filter(Boolean) : []);
          return reportArchiveStore.prune(referencedArchives);
        });
        const maintenance = summarizeReportArchiveMaintenance(result, { action: "prune" });
        reportArchiveCleanupState = maintenance.cleanup;
        return json(res, maintenance.httpStatus, { ...result, cleanup: maintenance.cleanup });
      } catch (error) {
        reportArchiveCleanupState = { status: "failed", lastError: error.message, lastRunAt: new Date().toISOString() };
        return json(res, 500, { error: "Report archive cleanup failed.", cleanup: reportArchiveCleanupState });
      }
    }
    if (req.method === "GET" && url.pathname === "/api/reports") {
      return json(res, 200, { reports: await listWorkspaceReports() });
    }
    if (req.method === "GET" && url.pathname === "/api/reports/content") {
      const reportPath = url.searchParams.get("path");
      return json(res, 200, await readWorkspaceReport(reportPath));
    }
    if (req.method === "GET" && url.pathname === "/api/reports/view") {
      const reportPath = url.searchParams.get("path");
      const report = await readWorkspaceReport(reportPath);
      const type = reportContentType(report.path);
      res.writeHead(200, {
        "content-type": type,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        ...(type.startsWith("text/html") ? createReportPreviewSecurityHeaders() : {}),
      });
      return res.end(report.content);
    }
    if (req.method === "GET" && url.pathname === "/api/quality/report") {
      const history = [...runs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      const html = renderQualityReportHtml(history);
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-disposition": 'attachment; filename="httprunner-harness-quality-report.html"',
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox"
      });
      return res.end(html);
    }
    if (req.method === "GET" && url.pathname === "/api/quality/report.csv") {
      const history = [...runs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      const csv = renderQualityReportCsv(history);
      res.writeHead(200, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="httprunner-harness-quality-report.csv"',
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      });
      return res.end(csv);
    }
    if (req.method === "GET" && url.pathname === "/api/history/recovery") {
      return json(res, 200, { ...runHistoryRecovery });
    }
    if (req.method === "GET" && url.pathname === "/api/runs/queue") {
      const snapshot = runScheduler.getSnapshot();
      const queued = snapshot.queuedRunIds.map((id, index) => {
        const run = runs.get(id);
        return run ? { ...summarizeRun(run), queuePosition: index + (snapshot.activeRunId ? 1 : 0) + 1 } : null;
      }).filter(Boolean);
      const active = snapshot.activeRunId ? runs.get(snapshot.activeRunId) : null;
      return json(res, 200, {
        active: active ? summarizeRun(active) : null,
        queued,
        size: snapshot.size,
        accepting: !snapshot.closed,
      });
    }
    if (req.method === "GET" && url.pathname === "/api/runs") {
      const allItems = [...runs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      const items = allItems.slice(0, 100);
      const summaries = items.map(run => {
        const previous = (run.parentRunId ? allItems.find(candidate => candidate.id === run.parentRunId) : null)
          || allItems.find(candidate => candidate.id !== run.id && candidate.finishedAt
            && candidate.startedAt < run.startedAt && candidate.command === run.command
            && JSON.stringify(candidate.args || []) === JSON.stringify(run.args || []));
        return { ...summarizeRun(run), comparison: previous ? sanitizeRunEventPayload(compareRunHistory(run, previous)) : null };
      });
      return json(res, 200, { runs: summaries, activeRunId: runScheduler.activeRunId, queue: runScheduler.getSnapshot(), quality: summarizeHistoryQuality(allItems), retryOutcomes: summarizeRetryOutcomes(allItems) });
    }
    const verificationMatch = url.pathname.match(/^\/api\/runs\/([0-9a-f-]+)\/verification$/i);
    if (req.method === "POST" && verificationMatch) {
      const run = runs.get(verificationMatch[1]);
      if (!run || run.kind !== "uixt") return json(res, 404, { error: "UIXT operation not found." });
      if (!run.finishedAt || !run.uixt?.outcomeAssessment?.requiresVerification) return json(res, 409, { error: "This UIXT operation does not require outcome verification." });
      const body = await readJson(req);
      const decision = validateUixtVerification(body);
      if (run.uixt.verification) {
        const previous = run.uixt.verification;
        if (previous.decision === decision.decision && previous.note === decision.note) {
          return json(res, 200, { id: run.id, verification: previous });
        }
        return json(res, 409, { error: "This UIXT operation already has a different verification decision." });
      }
      const verification = { ...decision, verifiedAt: new Date().toISOString() };
      const outcome = await runHistoryMutationQueue.run(async () => {
        const current = runs.get(run.id);
        if (!current || current !== run) return { status: "not_found" };
        if (!current.finishedAt || !current.uixt?.outcomeAssessment?.requiresVerification) return { status: "conflict" };
        if (current.uixt.verification) return { status: "already_verified" };
        const candidateRuns = createUixtVerificationSnapshot([...runs.values()], run.id, verification);
        if (!candidateRuns) return { status: "not_found" };
        // Commit the candidate history first. Do not mutate the live run if disk persistence fails.
        await persistRuns({ strict: true, items: candidateRuns });
        current.uixt.verification = verification;
        return { status: "saved" };
      });
      if (outcome.status === "not_found") return json(res, 404, { error: "UIXT operation not found." });
      if (outcome.status !== "saved") return json(res, 409, { error: "This UIXT operation was already verified or no longer requires verification." });
      return json(res, 200, { id: run.id, verification });
    }
    if (req.method === "DELETE" && url.pathname === "/api/runs") {
      const body = await readJson(req);
      if (!Array.isArray(body.ids) || body.ids.length === 0 || body.ids.length > 100
        || body.ids.some(id => typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id))) {
        return json(res, 400, { error: "ids must be a non-empty array of at most 100 run UUIDs." });
      }
      if (new Set(body.ids).size !== body.ids.length) return json(res, 400, { error: "Duplicate run IDs are not allowed." });
      const requested = body.ids.map(id => runs.get(id));
      const blocked = requested.filter(run => run && (!run.finishedAt || activeRunId === run.id));
      if (blocked.length) return json(res, 409, { error: "Active runs cannot be deleted.", blocked: blocked.map(run => run.id) });
      const outcome = await runHistoryMutationQueue.run(async () => {
        const deletion = await deleteRunsTransactionally({
          runs,
          ids: body.ids,
          persist: remainingRuns => persistRuns({ strict: true, items: remainingRuns }),
        });
        const referencedArchives = deletion.remaining.flatMap(item =>
          Array.isArray(item.reports) ? item.reports.map(report => report?.archiveSha256).filter(Boolean) : []);
        let archiveCleanup = { removed: [], removedBytes: 0 };
        try {
          archiveCleanup = await reportArchiveStore.prune(referencedArchives);
          reportArchiveCleanupState = summarizeReportArchiveMaintenance(archiveCleanup, { action: "prune" }).cleanup;
        } catch (error) {
          archiveCleanup = { error: error.message, removed: [], removedBytes: 0 };
          reportArchiveCleanupState = { status: "failed", lastError: error.message, lastRunAt: new Date().toISOString() };
        }
        return { deletion, archiveCleanup };
      });
      return json(res, 200, { deleted: outcome.deletion.deleted, notFound: outcome.deletion.notFound, archiveCleanup: outcome.archiveCleanup });
    }
    const deleteRunMatch = url.pathname.match(/^\/api\/runs\/([0-9a-f-]+)$/i);
    if (req.method === "DELETE" && deleteRunMatch) {
      const run = runs.get(deleteRunMatch[1]);
      if (!run) return json(res, 404, { error: "Run not found." });
      if (!run.finishedAt || activeRunId === run.id) return json(res, 409, { error: "An active run cannot be deleted." });
      const outcome = await runHistoryMutationQueue.run(async () => {
        const deletion = await deleteRunsTransactionally({
          runs,
          ids: [run.id],
          persist: remainingRuns => persistRuns({ strict: true, items: remainingRuns }),
        });
        const referencedArchives = deletion.remaining.flatMap(item =>
          Array.isArray(item.reports) ? item.reports.map(report => report?.archiveSha256).filter(Boolean) : []);
        let archiveCleanup = { removed: [], removedBytes: 0 };
        try {
          archiveCleanup = await reportArchiveStore.prune(referencedArchives);
          reportArchiveCleanupState = summarizeReportArchiveMaintenance(archiveCleanup, { action: "prune" }).cleanup;
        } catch (error) {
          // History deletion is already durable. Report cleanup failure without
          // reverting the user's deletion; the next maintenance pass can retry.
          archiveCleanup = { error: error.message, removed: [], removedBytes: 0 };
          reportArchiveCleanupState = { status: "failed", lastError: error.message, lastRunAt: new Date().toISOString() };
        }
        return { deletion, archiveCleanup };
      });
      return json(res, 200, { deleted: outcome.deletion.deleted[0], archiveCleanup: outcome.archiveCleanup });
    }
    const detailId = url.pathname.startsWith("/api/runs/") ? url.pathname.slice("/api/runs/".length) : "";
    if (req.method === "GET" && detailId && !detailId.includes("/")) {
      const run = runs.get(detailId);
      if (!run) return json(res, 404, { error: "Run not found." });
      return json(res, 200, { ...summarizeRun(run), output: run.output || "", events: run.events.slice(-200) });
    }
    const archivedReportMatch = url.pathname.match(/^\/api\/runs\/([0-9a-f-]+)\/reports\/([a-f0-9]{64})\/content$/i);
    if (req.method === "GET" && archivedReportMatch) {
      const run = runs.get(archivedReportMatch[1]);
      if (!run) return json(res, 404, { error: "Run not found." });
      const digest = archivedReportMatch[2];
      const associated = Array.isArray(run.reports) && run.reports.some(report =>
        report && report.sha256 === digest && report.archiveSha256 === digest);
      if (!associated) return json(res, 404, { error: "Archived report is not associated with this run." });
      try {
        return json(res, 200, await reportArchiveStore.read(digest));
      } catch (error) {
        if (error.code === "ENOENT") return json(res, 404, { error: "Archived report content is unavailable." });
        return json(res, 409, { error: "Archived report failed integrity verification.", detail: error.message });
      }
    }
    const archivedReportDeliveryMatch = url.pathname.match(/^\/api\/runs\/([0-9a-f-]+)\/reports\/([a-f0-9]{64})\/(preview|download)$/i);
    if (req.method === "GET" && archivedReportDeliveryMatch) {
      const run = runs.get(archivedReportDeliveryMatch[1]);
      if (!run) return json(res, 404, { error: "Run not found." });
      const digest = archivedReportDeliveryMatch[2];
      const associated = Array.isArray(run.reports) && run.reports.find(report =>
        report && report.sha256 === digest && report.archiveSha256 === digest);
      if (!associated) return json(res, 404, { error: "Archived report is not associated with this run." });
      try {
        const report = await reportArchiveStore.read(digest);
        const filename = path.basename(String(associated.path || "report.txt")).replace(/[\r\n"\\]/g, "_").slice(0, 180) || "report.txt";
        const type = reportContentType(filename);
        const preview = archivedReportDeliveryMatch[3].toLowerCase() === "preview";
        res.writeHead(200, {
          "content-type": type,
          "content-disposition": (preview ? "inline" : "attachment") + "; filename=\"" + filename + "\"",
          "content-length": report.size,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          ...(preview && type.startsWith("text/html") ? createReportPreviewSecurityHeaders() : {}),
        });
        return res.end(report.content);
      } catch (error) {
        if (error.code === "ENOENT") return json(res, 404, { error: "Archived report content is unavailable." });
        return json(res, 409, { error: "Archived report failed integrity verification.", detail: error.message });
      }
    }
    const testcaseSourceMatch = url.pathname.match(/^\/api\/runs\/([0-9a-f-]+)\/testcase-source$/i);
    if (req.method === "GET" && testcaseSourceMatch) {
      const run = runs.get(testcaseSourceMatch[1]);
      if (!run) return json(res, 404, { error: "Run not found." });
      if (!run.testcase?.snapshot) return json(res, 404, { error: "This run predates persistent testcase snapshots." });
      try {
        const snapshot = await testcaseSnapshotStore.read(run.testcase.snapshot);
        let current = null;
        try { current = await readWorkspaceTestcase(WORKSPACE, run.testcase.path); } catch {}
        return json(res, 200, {
          path: run.testcase.path, executedSha256: snapshot.sha256, currentSha256: current?.sha256 ?? null,
          unchanged: current?.sha256 === snapshot.sha256, snapshot: snapshot.content, current: current?.content ?? null,
        });
      } catch (error) {
        return json(res, 409, { error: "Historical testcase snapshot is unavailable or failed integrity verification.", detail: error.message });
      }
    }
    const testcaseStatusMatch = url.pathname.match(/^\/api\/runs\/([0-9a-f-]+)\/testcase-status$/i);
    if (req.method === "GET" && testcaseStatusMatch) {
      const run = runs.get(testcaseStatusMatch[1]);
      if (!run) return json(res, 404, { error: "Run not found." });
      if (!run.testcase?.path || !run.testcase?.sha256) return json(res, 404, { error: "This run has no testcase revision metadata." });
      try {
        const current = await readWorkspaceTestcase(WORKSPACE, run.testcase.path);
        return json(res, 200, {
          path: run.testcase.path,
          executedSha256: run.testcase.sha256,
          currentSha256: current.sha256,
          unchanged: current.sha256 === run.testcase.sha256,
          currentModifiedAt: current.modifiedAt,
        });
      } catch (error) {
        return json(res, 200, { path: run.testcase.path, executedSha256: run.testcase.sha256, unchanged: false, unavailable: true, error: error.message });
      }
    }
    const eventMatch = url.pathname.match(/^\/api\/runs\/([0-9a-f-]+)\/events$/i);
    if (req.method === "GET" && eventMatch) {
      const run = runs.get(eventMatch[1]);
      if (!run) return json(res, 404, { error: "Run not found." });
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      for (const event of run.events) res.write(`data: ${JSON.stringify(event)}\n\n`);
      if (!run.finishedAt) {
        run.clients.add(res);
        req.on("close", () => run.clients.delete(res));
      } else res.end();
      return;
    }
    const cancelMatch = url.pathname.match(/^\/api\/runs\/([0-9a-f-]+)\/cancel$/i);
    if (req.method === "POST" && cancelMatch) {
      const run = runs.get(cancelMatch[1]);
      if (!run || run.finishedAt) return json(res, 404, { error: "Active run not found." });
      const cancellation = runScheduler.cancel(run.id);
      if (cancellation.status === "queued") {
        run.status = "cancelled";
        run.error = "Run cancelled before execution.";
        await finishRun(run, null, "cancelled");
        return json(res, 202, { id: run.id, status: run.status });
      }
      if (cancellation.status === "running") {
        run.status = "cancelling";
        publish(run, "status", { status: "cancelling" });
        return json(res, 202, { id: run.id, status: run.status });
      }
      return json(res, 404, { error: "Run is not scheduled." });
    }
    if (req.method === "GET" && url.pathname === "/logo.svg") {
      const logo = await readFile(path.resolve(HERE, "../../../assets/branding/logo.svg"));
      res.writeHead(200, {
        "content-type": "image/svg+xml; charset=utf-8",
        "cache-control": "public, max-age=86400",
        "x-content-type-options": "nosniff",
      });
      return res.end(logo);
    }
    if (req.method === "GET" && /\.(?:mjs|js|css)$/.test(url.pathname)) {
      const asset = await readWorkbenchAsset({ webRoot: WEB_ROOT, requestPath: url.pathname });
      if (!asset) return json(res, 404, { error: "Workbench asset not found." });
      res.writeHead(200, {
        "content-type": asset.contentType,
        "cache-control": "no-cache",
        "x-content-type-options": "nosniff",
      });
      return res.end(asset.content);
    }
    if (req.method === "GET" && url.pathname === "/") {
      const html = await readFile(path.join(WEB_ROOT, "index.html"), "utf8");
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        ...createWorkbenchSecurityHeaders(html),
      });
      return res.end(html);
    }
    return json(res, 404, { error: "Not found." });
  } catch (error) {
    return json(res, error.statusCode || 400, { error: error.message || "Request failed." });
  }
});

export function shutdown() {
  if (shutdownPromise) return shutdownPromise;
  shuttingDown = true;
  // Establish both workflow and shared device-operation barriers synchronously,
  // before any await lets an already accepted HTTP handler enqueue new work.
  uixtWorkflowManager.beginShutdown();
  runDeviceOperation.close();
  shutdownPromise = (async () => {
    const schedulerShutdown = runScheduler.close();
    for (const queuedRun of schedulerShutdown.cancelled) {
      queuedRun.status = "cancelled";
      queuedRun.error = "Run cancelled because the Workbench is shutting down.";
      await finishRun(queuedRun, null, "application-shutdown");
    }
    const activeRun = activeRunId ? runs.get(activeRunId) : null;
    const activeRunCancelled = Boolean(activeRun && !activeRun.finishedAt);
    const completion = activeRunCompletion;
    if (activeRunCancelled) {
      activeRun.status = "cancelling";
      activeRun.controller.abort();
      publish(activeRun, "status", { status: "cancelling", reason: "application-shutdown" });
    }
    if (completion) await completion;
    // Stop queued workflow steps before tearing down MCP. In-flight steps are
    // allowed to settle and retain verification_required when their outcome is uncertain.
    const workflowShutdown = await cancelUixtWorkflowsForShutdown(uixtWorkflowManager);
    const shutdownWorkflowIds = workflowShutdown.workflowIds;
    let mcpShutdown = null;
    if (applicationServiceLifecycle || mcpService) {
      try {
        mcpShutdown = applicationServiceLifecycle
          ? await applicationServiceLifecycle.stop()
          : await mcpService.stop();
      } catch (error) {
        console.error("[HttpRunner MCP] shutdown failed:", error.message);
        mcpShutdown = { state: "failed", running: true, error: error.message };
      }
    }
    const [workflowWaitErrors] = await Promise.all([
      waitForUixtWorkflowsAfterShutdown(uixtWorkflowManager, shutdownWorkflowIds),
      Promise.allSettled([...activeUixtOperations]),
      runDeviceOperation.waitForIdle(),
    ]);
    const workflowShutdownWarnings = [...workflowShutdown.persistenceErrors, ...workflowWaitErrors];
    // Close sessions only after operation audit and screenshot persistence has settled,
    // so the final operation remains inside its originating session timeline.
    if (mcpShutdown && !mcpShutdown.running) await uixtDeviceSessionStore.closeActive({ reason: "application-shutdown" });
    const managedServiceShutdown = await Promise.all([...managedHttpRunnerServices.values()].map(service => service.stop().catch(error => ({ state: "failed", error: error.message }))));
    if (managedServiceShutdown.some(result => result?.state === "failed")) console.error("[HttpRunner services] One or more managed services did not stop cleanly:", JSON.stringify(managedServiceShutdown));
    if (mcpShutdown?.running) {
      uixtWorkflowManager.reopen();
      runDeviceOperation.reopen();
      runScheduler.reopen();
      shuttingDown = false;
      await persistRunsQueued();
      return {
        stopped: false,
        activeRunCancelled,
        mcp: { state: mcpShutdown.state, running: true, error: mcpShutdown.error || "MCP child process did not exit." },
        workflowShutdownWarnings,
      };
    }
    if (runtimeInitializationController?.promise) await runtimeInitializationController.promise;
    if (server.listening) {
      await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
      });
    }
    await persistRunsQueued();
    return {
      stopped: true,
      activeRunCancelled,
      mcp: mcpShutdown ? { state: mcpShutdown.state, running: false } : { state: "not_started", running: false },
      workflowShutdownWarnings,
    };
  })();
  shutdownPromise.then(result => {
    if (!result?.stopped) {
      shuttingDown = false;
      shutdownPromise = null;
    }
  }, () => {
    shuttingDown = false;
    shutdownPromise = null;
  });
  return shutdownPromise;
}

export function getWorkspace() { return WORKSPACE; }

export async function setWorkspace(candidate) {
  if (typeof candidate !== "string" || !path.isAbsolute(candidate)) {
    throw new TypeError("项目目录必须是绝对路径。");
  }
  const resolved = await realpath(candidate);
  const info = await stat(resolved);
  if (!info.isDirectory()) throw new TypeError("所选项目路径不是目录。");
  if (runScheduler.activeRunId || runScheduler.queuedRunIds.length) {
    const error = new Error("当前仍有测试任务运行或排队，请结束任务后再切换项目。");
    error.code = "WORKSPACE_BUSY";
    throw error;
  }
  WORKSPACE = resolved;
  process.env.HTTPRUNNER_HARNESS_WORKSPACE = resolved;
  console.log(`[workbench] Active project changed: ${WORKSPACE}`);
  return { workspace: WORKSPACE };
}

export function listen({ port = PORT, host = HOST } = {}) {
  server.listen(port, host, () => {
    const address = server.address();
    const actualPort = typeof address === "object" && address ? address.port : port;
    console.log(`HttpRunner Harness: http://${host}:${actualPort}`);
    console.log(`Workspace: ${WORKSPACE}`);
    console.log(`HttpRunner: application-managed runtime (no PATH fallback)`);
    void getApplicationServiceLifecycle().start();
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let signalShutdownStarted = false;
  const handleShutdownSignal = signal => {
    if (signalShutdownStarted) return;
    signalShutdownStarted = true;
    console.log(`[HttpRunner Harness] Received ${signal}; flushing run history before exit.`);
    void shutdown().then(result => {
      if (!result?.stopped) {
        console.error("[HttpRunner Harness] Graceful shutdown did not complete; service resources remain active.");
        process.exitCode = 1;
      }
    }).catch(error => {
      console.error("[HttpRunner Harness] Graceful shutdown failed:", error.message);
      process.exitCode = 1;
    });
  };
  process.once("SIGTERM", handleShutdownSignal);
  process.once("SIGINT", handleShutdownSignal);
  listen();
}
