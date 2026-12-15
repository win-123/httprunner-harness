import { constants as fsConstants } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { parseHttpRunnerOutput, parseHttpRunnerSummary } from "@httprunner-harness/results";
import { createWorkflowTestcaseOverlay } from "./workflow-testcase-overlay.mjs";
import { downloadWorkflowArtifact } from "./workflow-download.mjs";

function retainOutputTail(current, chunk, limit = 64 * 1024) {
  return (current + chunk).slice(-limit);
}

function readSafePath(value, dottedPath) {
  const parts = dottedPath.split(".");
  let current = value;
  for (const part of parts) {
    if (!current || typeof current !== "object" || !Object.hasOwn(current, part)) return { found: false };
    current = current[part];
  }
  return { found: true, value: current };
}

function sameValue(left, right) {
  if (Object.is(left, right)) return true;
  if (left && right && typeof left === "object" && typeof right === "object") {
    try { return JSON.stringify(left) === JSON.stringify(right); } catch { return false; }
  }
  return false;
}

function evaluateWorkflowAssertion(config, context) {
  const exists = Object.hasOwn(context, config.variable);
  const actual = context[config.variable];
  switch (config.operator) {
    case "exists": return exists;
    case "truthy": return Boolean(actual);
    case "equals": return exists && sameValue(actual, config.expected);
    case "notEquals": return exists && !sameValue(actual, config.expected);
    case "contains":
      return exists && (typeof actual === "string" ? actual.includes(String(config.expected))
        : Array.isArray(actual) ? actual.some(item => sameValue(item, config.expected))
        : actual && typeof actual === "object" && Object.hasOwn(actual, String(config.expected)));
    default: return false;
  }
}

function collectExtractedValues(output) {
  if (!output) return {};
  const parsed = parseHttpRunnerOutput(output);
  const extracted = Object.create(null);
  for (const record of parsed.records) {
    if (record.extracted && typeof record.extracted === "object" && !Array.isArray(record.extracted)) {
      Object.assign(extracted, record.extracted);
    }
  }
  return extracted;
}

function findSummaryPath(output) {
  for (const line of String(output || "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (record.message === "summary saved successfully" && typeof record.path === "string") return record.path;
    } catch {}
  }
  return null;
}

async function readBoundedSummary(filePath) {
  const noFollow = fsConstants.O_NOFOLLOW || 0;
  const handle = await open(filePath, fsConstants.O_RDONLY | noFollow);
  try {
    const info = await handle.stat();
    const before = await handle.stat({ bigint: true });
    if (!info.isFile() || info.size > 10 * 1024 * 1024 || before.size !== BigInt(info.size)) {
      throw new Error("HttpRunner summary is not a readable file or exceeds the 10 MB limit.");
    }
    const chunks = [];
    let total = 0;
    while (total <= 10 * 1024 * 1024) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, 10 * 1024 * 1024 + 1 - total));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, total);
      if (bytesRead === 0) break;
      chunks.push(chunk.subarray(0, bytesRead));
      total += bytesRead;
    }
    if (total > 10 * 1024 * 1024) {
      throw new Error("HttpRunner summary exceeds the 10 MB limit.");
    }
    if (total !== info.size) {
      throw new Error("HttpRunner summary changed while being read.");
    }
    const after = await handle.stat({ bigint: true });
    if (after.size !== BigInt(info.size)
      || after.mtimeNs !== before.mtimeNs
      || after.ctimeNs !== before.ctimeNs
      || after.ino !== before.ino
      || after.dev !== before.dev) {
      throw new Error("HttpRunner summary changed while being read.");
    }
    return { content: Buffer.concat(chunks, total), info };
  } finally {
    await handle.close();
  }
}

const workspaceExecutionLocks = new Map();

async function acquireWorkspaceExecutionLock(workspaceRoot) {
  const key = await realpath(workspaceRoot);
  const previous = workspaceExecutionLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise(resolve => { release = resolve; });
  const tail = previous.then(() => current);
  workspaceExecutionLocks.set(key, tail);
  await previous;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    release();
    if (workspaceExecutionLocks.get(key) === tail) workspaceExecutionLocks.delete(key);
  };
}

async function captureSummaryFingerprints(workspaceRoot) {
  const rootReal = await realpath(workspaceRoot);
  const fingerprints = new Map();
  const pending = [{ directory: rootReal, depth: 0 }];
  let visited = 0;
  while (pending.length) {
    const current = pending.pop();
    let entries;
    try { entries = await readdir(current.directory, { withFileTypes: true }); }
    catch (error) {
      if (error?.code === "ENOENT" || error?.code === "ENOTDIR") continue;
      throw error;
    }
    for (const entry of entries) {
      if (++visited > 5000) throw new Error("HttpRunner result directory contains too many entries to safely snapshot.");
      const entryPath = path.join(current.directory, entry.name);
      if (entry.isDirectory()) {
        // Only descend into the workspace root and HttpRunner's native results tree.
        if (current.depth === 0 && entry.name !== "results") continue;
        pending.push({ directory: entryPath, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile() || entry.name !== "hrp_summary.json") continue;
      try {
        const fileReal = await realpath(entryPath);
        if (!fileReal.startsWith(rootReal + path.sep) || path.basename(fileReal) !== "hrp_summary.json") continue;
        const { content } = await readBoundedSummary(fileReal);
        fingerprints.set(path.resolve(entryPath), createHash("sha256").update(content).digest("hex"));
      } catch (error) {
        if (error?.code === "ENOENT" || error?.code === "ENOTDIR" || error?.code === "ELOOP") continue;
        if (/not a readable file|exceeds the 10 MB limit/.test(error?.message || "")) continue;
        throw error;
      }
    }
  }
  return fingerprints;
}

async function collectExtractedValuesFromSummary(output, workspaceRoot, executionStartedAt, previousSummaryFingerprints) {
  const summaryPath = findSummaryPath(output);
  if (!summaryPath) return null;
  const rootReal = await realpath(workspaceRoot);
  const candidate = path.resolve(workspaceRoot, summaryPath);
  const fileReal = await realpath(candidate);
  if (!fileReal.startsWith(rootReal + path.sep) || path.basename(fileReal) !== "hrp_summary.json") {
    throw new Error("HttpRunner summary path is outside the workspace or has an unexpected filename.");
  }
  const { content: summaryContent, info } = await readBoundedSummary(fileReal);
  const currentFingerprint = createHash("sha256").update(summaryContent).digest("hex");
  const previousFingerprint = previousSummaryFingerprints instanceof Map
    ? previousSummaryFingerprints.get(path.resolve(candidate))
    : undefined;
  const changedSinceStart = previousFingerprint === undefined || currentFingerprint !== previousFingerprint;
  if (!changedSinceStart && (!Number.isFinite(executionStartedAt) || info.mtimeMs <= executionStartedAt)) return null;
  const parsed = parseHttpRunnerSummary(summaryContent.toString("utf8"));
  const extracted = Object.create(null);
  for (const testcase of parsed.cases) {
    for (const step of testcase.steps) {
      if (step.extracted && typeof step.extracted === "object" && !Array.isArray(step.extracted)) {
        Object.assign(extracted, step.extracted);
      }
    }
    if (testcase.exportVars && typeof testcase.exportVars === "object" && !Array.isArray(testcase.exportVars)) {
      Object.assign(extracted, testcase.exportVars);
    }
  }
  return extracted;
}

export async function executeWorkflowSequence({
  preflight,
  engineService,
  resolveTestcase,
  cwd,
  signal,
  onEvent = () => {},
  startNodeId = null,
}) {
  if (!preflight || preflight.runnable !== true || !Array.isArray(preflight.steps) || !preflight.steps.length) {
    throw new Error("A successful workflow execution preflight is required.");
  }
  if (!engineService || typeof engineService.executeCommand !== "function") {
    throw new TypeError("A managed HttpRunner engine service is required.");
  }
  if (typeof resolveTestcase !== "function") throw new TypeError("A workspace testcase resolver is required.");

  const startIndex = startNodeId === null ? 0 : preflight.steps.findIndex(step => step.nodeId === startNodeId);
  if (startIndex < 0) throw new Error("The requested start node is not part of this executable workflow.");
  // Replaying the prefix rebuilds in-memory variables without persisting secret values.
  const results = [];
  const requestOutputs = new Map();
  const truncatedOutputs = new Set();
  const context = Object.create(null);
  let exitCode = 0;
  let childSignal = null;
  let status = "succeeded";

  for (const [absoluteIndex, step] of preflight.steps.entries()) {
    if (signal?.aborted) {
      status = "cancelled";
      for (const pending of preflight.steps.slice(absoluteIndex)) {
        results.push({ nodeId: pending.nodeId, title: pending.title, status: "skipped", exitCode: null, signal: null });
      }
      break;
    }

    const startedAt = new Date().toISOString();
    const contextRebuilt = startIndex > 0 && absoluteIndex < startIndex;
    onEvent({ type: "step-start", nodeId: step.nodeId, title: step.title, index: absoluteIndex, total: preflight.steps.length, at: startedAt, ...(contextRebuilt ? { contextRebuilt: true } : {}) });
    if (step.type === "download") {
      try {
        const artifact = await downloadWorkflowArtifact({
          workspaceRoot: cwd,
          url: step.config.url,
          outputPath: step.config.outputPath,
          headers: step.config.headers,
          expectedSha256: step.config.expectedSha256,
          maxBytes: step.config.maxBytes,
          timeoutMs: step.config.timeoutMs,
          signal,
        });
        const finishedAt = new Date().toISOString();
        const stepResult = {
          nodeId: step.nodeId, nodeType: step.type, title: step.title,
          status: "succeeded", exitCode: 0, signal: null,
          artifact, startedAt, finishedAt,
          durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)),
        };
        results.push(stepResult);
        onEvent({ type: "step-complete", ...stepResult });
      } catch (error) {
        const cancelled = signal?.aborted === true;
        const finishedAt = new Date().toISOString();
        const stepResult = {
          nodeId: step.nodeId, nodeType: step.type, title: step.title,
          status: cancelled ? "cancelled" : "failed",
          exitCode: cancelled ? null : 1, signal: null, error: error.message,
          startedAt, finishedAt,
          durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)),
        };
        results.push(stepResult);
        onEvent({ type: "step-complete", ...stepResult });
        status = cancelled ? "cancelled" : "failed";
        exitCode = cancelled ? null : 1;
        for (const pending of preflight.steps.slice(absoluteIndex + 1)) {
          results.push({ nodeId: pending.nodeId, title: pending.title, status: "skipped", exitCode: null, signal: null });
        }
        break;
      }
      continue;
    }
    if (step.type === "extract") {
      const missing = [];
      const incompleteSources = new Set();
      for (const mapping of step.config?.mappings || []) {
        if (truncatedOutputs.has(mapping.fromNodeId)) incompleteSources.add(mapping.fromNodeId);
        const source = requestOutputs.get(mapping.fromNodeId);
        const found = readSafePath(source, mapping.path);
        if (!found.found) missing.push(mapping.fromNodeId + "." + mapping.path);
        else context[mapping.name] = found.value;
      }
      const extractionIncomplete = incompleteSources.size > 0;
      const extractionFailed = missing.length > 0 || extractionIncomplete;
      const finishedAt = new Date().toISOString();
      const stepResult = { nodeId: step.nodeId, nodeType: step.type, title: step.title, status: extractionFailed ? "failed" : "succeeded", ...(contextRebuilt ? { contextRebuilt: true } : {}),
        exitCode: extractionFailed ? 1 : 0, signal: null, extractedNames: (step.config?.mappings || []).filter(item => Object.hasOwn(context, item.name)).map(item => item.name),
        ...(extractionIncomplete ? { error: "HttpRunner output exceeded the 1 MiB capture limit; extraction may be incomplete for: " + [...incompleteSources].join(", ") }
          : missing.length ? { error: "Extraction source path not found: " + missing.join(", ") } : {}),
        startedAt, finishedAt, durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)) };
      results.push(stepResult); onEvent({ type: "step-complete", ...stepResult });
      if (extractionFailed) { status = "failed"; exitCode = 1; for (const pending of preflight.steps.slice(absoluteIndex + 1)) results.push({ nodeId: pending.nodeId, title: pending.title, status: "skipped", exitCode: null, signal: null }); break; }
      continue;
    }
    if (step.type === "assert") {
      const passed = evaluateWorkflowAssertion(step.config || {}, context);
      const finishedAt = new Date().toISOString();
      const stepResult = { nodeId: step.nodeId, nodeType: step.type, title: step.title, status: passed ? "succeeded" : "failed", ...(contextRebuilt ? { contextRebuilt: true } : {}),
        exitCode: passed ? 0 : 1, signal: null, assertion: { variable: step.config.variable, operator: step.config.operator, passed },
        ...(!passed ? { error: "Workflow assertion failed for variable: " + step.config.variable } : {}),
        startedAt, finishedAt, durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)) };
      results.push(stepResult); onEvent({ type: "step-complete", ...stepResult });
      if (!passed) { status = "failed"; exitCode = 1; for (const pending of preflight.steps.slice(absoluteIndex + 1)) results.push({ nodeId: pending.nodeId, title: pending.title, status: "skipped", exitCode: null, signal: null }); break; }
      continue;
    }
    let resolved;
    let overlay = null;
    let releaseWorkspaceExecution = null;
    try {
      resolved = await resolveTestcase(step.args?.[1]);
      if (!resolved || typeof resolved.relative !== "string" || !resolved.relative) {
        throw new Error("Workspace testcase resolver returned an invalid relative path.");
      }
      overlay = Object.keys(context).length
        ? await createWorkflowTestcaseOverlay({ testcasePath: resolved.absolute, workspaceRoot: cwd, variables: context })
        : null;
      const testcaseArgument = overlay?.relative || resolved.relative;
      const args = [testcaseArgument, ...(step.args || []).slice(2)];
      if (!args.includes("--save-tests") && !args.includes("-s")) args.push("--save-tests");
      releaseWorkspaceExecution = await acquireWorkspaceExecutionLock(cwd);
      const previousSummaryFingerprints = await captureSummaryFingerprints(cwd);
      const executionStartedAt = Date.now();
      let stdoutOutput = "";
      let stderrOutput = "";
      let stdoutTruncated = false;
      let stderrTruncated = false;
      // Keep a bounded tail as well as the initial output window: HttpRunner
      // writes its summary notice at process completion, after verbose logs.
      let stdoutTail = "";
      let stderrTail = "";
      let execution;
      let executionError = null;
      try {
        execution = await engineService.executeCommand("run", args, {
          cwd,
          signal,
          onOutput: output => {
            if (output.stream === "stdout" && typeof output.text === "string") {
              stdoutTail = retainOutputTail(stdoutTail, output.text);
              const remaining = 1024 * 1024 - stdoutOutput.length;
              if (output.text.length > remaining) stdoutTruncated = true;
              if (remaining > 0) stdoutOutput += output.text.slice(0, remaining);
            } else if (output.stream === "stderr" && typeof output.text === "string") {
              stderrTail = retainOutputTail(stderrTail, output.text);
              const remaining = 1024 * 1024 - stderrOutput.length;
              if (output.text.length > remaining) stderrTruncated = true;
              if (remaining > 0) stderrOutput += output.text.slice(0, remaining);
            }
            onEvent({ type: "log", nodeId: step.nodeId, ...output });
          },
          onState: state => onEvent({ type: "step-status", nodeId: step.nodeId, ...state }),
        });
      } catch (error) {
        executionError = error;
      }
      let cleanupError = null;
      try {
        await overlay?.cleanup();
        overlay = null;
      } catch (error) {
        cleanupError = error;
      }
      if (executionError && cleanupError) {
        throw new AggregateError([executionError, cleanupError], "HttpRunner execution failed: " + executionError.message + "; temporary testcase cleanup failed: " + cleanupError.message);
      }
      if (executionError) throw executionError;
      if (cleanupError) {
        throw new Error("Temporary testcase overlay cleanup failed: " + cleanupError.message, { cause: cleanupError });
      }
      let extracted = {};
      let summaryAvailable = false;
      try {
        const summaryNoticeOutput = [stdoutOutput, stderrOutput, stdoutTail, stderrTail].join("\n");
        const summaryValues = await collectExtractedValuesFromSummary(summaryNoticeOutput, cwd, executionStartedAt, previousSummaryFingerprints);
        if (summaryValues) { extracted = summaryValues; summaryAvailable = true; }
        else extracted = collectExtractedValues(stdoutOutput + "\n" + stderrOutput);
      } catch (error) {
        throw new Error("Could not safely read HttpRunner execution summary: " + error.message);
      } finally {
        releaseWorkspaceExecution?.();
        releaseWorkspaceExecution = null;
      }
      requestOutputs.set(step.nodeId, extracted);
      const outputTruncated = stdoutTruncated || stderrTruncated;
      if (outputTruncated && !summaryAvailable) truncatedOutputs.add(step.nodeId);
      for (const [name, value] of Object.entries(extracted)) context[name] = value;
      const finishedAt = new Date().toISOString();
      const stepResult = {
        nodeId: step.nodeId, nodeType: step.type || "request", title: step.title, testcase: resolved.relative,
        ...(contextRebuilt ? { contextRebuilt: true } : {}),
        status: execution.status, exitCode: execution.exitCode, signal: execution.signal,
        extractedNames: Object.keys(extracted), outputTruncated,
        startedAt, finishedAt, durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)),
      };
      results.push(stepResult);
      onEvent({ type: "step-complete", ...stepResult });
      if (execution.status === "cancelled" || signal?.aborted) {
        status = "cancelled";
        exitCode = execution.exitCode;
        childSignal = execution.signal;
        for (const pending of preflight.steps.slice(absoluteIndex + 1)) {
          results.push({ nodeId: pending.nodeId, title: pending.title, status: "skipped", exitCode: null, signal: null });
        }
        break;
      }
      if (execution.status !== "succeeded") {
        status = "failed";
        exitCode = execution.exitCode ?? 1;
        childSignal = execution.signal;
        for (const pending of preflight.steps.slice(absoluteIndex + 1)) {
          results.push({ nodeId: pending.nodeId, title: pending.title, status: "skipped", exitCode: null, signal: null });
        }
        break;
      }
    } catch (error) {
      let failure = error;
      if (overlay) {
        try {
          await overlay.cleanup();
          overlay = null;
        } catch (cleanupError) {
          failure = new AggregateError([error, cleanupError],
            error.message + "; temporary testcase overlay cleanup failed: " + cleanupError.message);
        }
      }
      releaseWorkspaceExecution?.();
      releaseWorkspaceExecution = null;
      const finishedAt = new Date().toISOString();
      const stepResult = {
        nodeId: step.nodeId, nodeType: step.type || "request", title: step.title, status: signal?.aborted ? "cancelled" : "failed",
        ...(contextRebuilt ? { contextRebuilt: true } : {}),
        exitCode: null, signal: null, error: failure.message,
        startedAt, finishedAt, durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)),
      };
      results.push(stepResult);
      onEvent({ type: "step-complete", ...stepResult });
      status = signal?.aborted ? "cancelled" : "failed";
      exitCode = status === "failed" ? 1 : null;
      for (const pending of preflight.steps.slice(absoluteIndex + 1)) {
        results.push({ nodeId: pending.nodeId, title: pending.title, status: "skipped", exitCode: null, signal: null });
      }
      break;
    }
  }

  return { status, exitCode: status === "succeeded" ? 0 : exitCode, signal: childSignal, steps: results, contextNames: Object.keys(context) };
}
