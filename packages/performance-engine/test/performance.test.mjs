import test from "node:test";
import assert from "node:assert/strict";
import { summarizePerformance, normalizePerformanceSample, createPerformanceTask, transitionPerformanceTask } from "../src/index.mjs";

test("summarizes request counts, latency percentiles, throughput, and bytes", () => {
  const result = summarizePerformance([
    { durationMs: 10, statusCode: 200, bytes: 100 },
    { durationMs: 20, statusCode: 204, bytes: 200 },
    { durationMs: 40, statusCode: 500, bytes: 300 },
    { durationMs: 30, success: true, bytes: 400 },
  ], { elapsedMs: 2000 });
  assert.equal(result.total, 4);
  assert.equal(result.successful, 3);
  assert.equal(result.failed, 1);
  assert.equal(result.successRate, 0.75);
  assert.equal(result.averageMs, 25);
  assert.equal(result.p50Ms, 20);
  assert.equal(result.p90Ms, 40);
  assert.equal(result.p95Ms, 40);
  assert.equal(result.p99Ms, 40);
  assert.equal(result.requestsPerSecond, 2);
  assert.equal(result.bytesPerSecond, 500);
});
test("handles empty samples without inventing metrics", () => {
  const result = summarizePerformance([], { elapsedMs: 1000 });
  assert.equal(result.total, 0);
  assert.equal(result.successRate, null);
  assert.equal(result.averageMs, null);
  assert.equal(result.requestsPerSecond, 0);
});
test("rejects malformed metrics and excessive sample counts", () => {
  assert.throws(() => normalizePerformanceSample({ durationMs: -1, success: true }), /non-negative/);
  assert.throws(() => normalizePerformanceSample({ durationMs: 1 }), /needs success or statusCode/);
  assert.throws(() => normalizePerformanceSample({ durationMs: 1, statusCode: 99 }), /HTTP status code/);
  assert.throws(() => summarizePerformance("not-an-array"), /array/);
  assert.throws(() => summarizePerformance([{ durationMs: 1, success: true }], { elapsedMs: 0 }), /greater than zero/);
});
test("enforces performance task lifecycle transitions", () => {
  const task = createPerformanceTask({ id: "perf-1", name: "smoke", startedAt: "2026-12-07T00:00:00.000Z" });
  const running = transitionPerformanceTask(task, "running");
  const done = transitionPerformanceTask(running, "succeeded", { finishedAt: "2026-12-07T00:00:02.000Z", summary: { total: 10 } });
  assert.equal(done.status, "succeeded");
  assert.deepEqual(done.summary, { total: 10 });
  assert.throws(() => transitionPerformanceTask(done, "running"), /Invalid/);
});
