const finite = (value, name) => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new TypeError(name + " must be a finite non-negative number.");
  return value;
};

function percentile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

export function normalizePerformanceSample(sample) {
  if (!sample || typeof sample !== "object" || Array.isArray(sample)) throw new TypeError("Each performance sample must be an object.");
  const durationMs = finite(sample.durationMs, "durationMs");
  const statusCode = sample.statusCode == null ? null : sample.statusCode;
  if (statusCode !== null && (!Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599)) throw new TypeError("statusCode must be an HTTP status code.");
  const success = typeof sample.success === "boolean" ? sample.success : statusCode !== null ? statusCode < 400 : null;
  if (success === null) throw new TypeError("Each sample needs success or statusCode.");
  const bytes = sample.bytes == null ? 0 : finite(sample.bytes, "bytes");
  return { durationMs, success, statusCode, bytes };
}

export function summarizePerformance(samples, { elapsedMs } = {}) {
  if (!Array.isArray(samples)) throw new TypeError("samples must be an array.");
  if (samples.length > 100000) throw new RangeError("A maximum of 100000 samples can be summarized at once.");
  const normalized = samples.map(normalizePerformanceSample);
  const durations = normalized.map(item => item.durationMs).sort((a, b) => a - b);
  const total = normalized.length;
  const successful = normalized.filter(item => item.success).length;
  const failed = total - successful;
  const durationTotal = durations.reduce((sum, value) => sum + value, 0);
  const bytes = normalized.reduce((sum, item) => sum + item.bytes, 0);
  const windowMs = elapsedMs == null ? null : finite(elapsedMs, "elapsedMs");
  if (windowMs === 0) throw new RangeError("elapsedMs must be greater than zero.");
  return {
    total, successful, failed,
    successRate: total ? successful / total : null,
    averageMs: total ? durationTotal / total : null,
    minMs: total ? durations[0] : null,
    maxMs: total ? durations[total - 1] : null,
    p50Ms: percentile(durations, 0.50),
    p90Ms: percentile(durations, 0.90),
    p95Ms: percentile(durations, 0.95),
    p99Ms: percentile(durations, 0.99),
    elapsedMs: windowMs,
    requestsPerSecond: windowMs === null ? null : total / (windowMs / 1000),
    bytesPerSecond: windowMs === null ? null : bytes / (windowMs / 1000),
    bytes,
  };
}

const BOOMER_VALUE_FLAGS = Object.freeze({
  "--spawn-count": ["spawnCount", value => Number.isInteger(value) && value >= 1 && value <= 100000],
  "--spawn-rate": ["spawnRate", value => Number.isFinite(value) && value > 0 && value <= 100000],
  "--run-time": ["runTime", value => Number.isInteger(value) && value >= 1 && value <= 86400],
  "--max-rps": ["maxRps", value => Number.isInteger(value) && value >= 1 && value <= 1000000],
  "--loop-count": ["loopCount", value => Number.isInteger(value) && value >= 1 && value <= 1000000000],
});

export function buildBoomerArgs({ testcase, spawnCount = 10, spawnRate = 1, runTime = 60, maxRps, loopCount, requestIncreaseRate, prometheusGateway } = {}) {
  if (typeof testcase !== "string" || !testcase.trim() || testcase.includes("\\0") || /^(?:[a-z]+:|[\\/])/i.test(testcase) || testcase.split(/[\\\\/]/).includes("..")) {
    throw new TypeError("Boomer testcase must be a safe workspace-relative path.");
  }
  const values = { spawnCount, spawnRate, runTime, maxRps, loopCount };
  for (const [flag, [name, valid]] of Object.entries(BOOMER_VALUE_FLAGS)) {
    const value = values[name];
    if (value !== undefined && !valid(value)) throw new RangeError(name + " is outside the supported range.");
  }
  if (requestIncreaseRate !== undefined && (typeof requestIncreaseRate !== "string" || !/^[1-9]\\d*(?:\\/[1-9]\\d*(?:ms|s|m))?$/.test(requestIncreaseRate))) {
    throw new TypeError("requestIncreaseRate must be a positive rate such as 100 or 100/1s.");
  }
  if (prometheusGateway !== undefined) {
    let url;
    try { url = new URL(prometheusGateway); } catch { throw new TypeError("prometheusGateway must be a valid HTTP(S) URL."); }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new TypeError("prometheusGateway must be a valid HTTP(S) URL without embedded credentials.");
    }
  }
  const args = [testcase, "--auto-start", "--spawn-count", String(spawnCount), "--spawn-rate", String(spawnRate), "--run-time", String(runTime)];
  if (maxRps !== undefined) args.push("--max-rps", String(maxRps));
  if (loopCount !== undefined) args.push("--loop-count", String(loopCount));
  if (requestIncreaseRate !== undefined) args.push("--request-increase-rate", requestIncreaseRate);
  if (prometheusGateway !== undefined) args.push("--prometheus-gateway", prometheusGateway);
  return args;
}

export function createPerformanceTask({ id, name, startedAt = new Date().toISOString() }) {
  if (typeof id !== "string" || !id.trim()) throw new TypeError("Task id is required.");
  if (typeof name !== "string" || !name.trim()) throw new TypeError("Task name is required.");
  const date = new Date(startedAt);
  if (!Number.isFinite(date.getTime())) throw new TypeError("startedAt must be a valid date.");
  return { id, name, status: "queued", startedAt: date.toISOString(), finishedAt: null, summary: null, error: null };
}

const TRANSITIONS = Object.freeze({
  queued: new Set(["running", "cancelled"]),
  running: new Set(["succeeded", "failed", "cancelled"]),
  succeeded: new Set(), failed: new Set(), cancelled: new Set(),
});

export function transitionPerformanceTask(task, status, { finishedAt = new Date().toISOString(), summary = null, error = null } = {}) {
  if (!task || !TRANSITIONS[task.status]?.has(status)) throw new Error("Invalid performance task state transition.");
  const terminal = ["succeeded", "failed", "cancelled"].includes(status);
  const result = { ...task, status };
  if (terminal) {
    const date = new Date(finishedAt);
    if (!Number.isFinite(date.getTime())) throw new TypeError("finishedAt must be a valid date.");
    result.finishedAt = date.toISOString();
    result.summary = status === "succeeded" ? summary : null;
    result.error = status === "failed" ? String(error || "Performance task failed.") : null;
  }
  return result;
}
