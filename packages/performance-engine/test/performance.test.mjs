import test from "node:test";
import assert from "node:assert/strict";
import { summarizePerformance, normalizePerformanceSample, createPerformanceTask, transitionPerformanceTask, buildBoomerArgs, parseBoomerOutput } from "../src/index.mjs";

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
test("builds safe HttpRunner Boomer CLI arguments with bounded load settings", () => {
  assert.deepEqual(buildBoomerArgs({ testcase: "testcases/load.yaml", spawnCount: 50, spawnRate: 5, runTime: 120, maxRps: 500, requestIncreaseRate: "100/1s", prometheusGateway: "http://127.0.0.1:9091" }), [
    "testcases/load.yaml", "--auto-start", "--spawn-count", "50", "--spawn-rate", "5", "--run-time", "120",
    "--max-rps", "500", "--request-increase-rate", "100/1s", "--prometheus-gateway", "http://127.0.0.1:9091",
  ]);
  assert.deepEqual(buildBoomerArgs({ testcase: "case.json", loopCount: 20 }), [
    "case.json", "--auto-start", "--spawn-count", "10", "--spawn-rate", "1", "--run-time", "60", "--loop-count", "20",
  ]);
});
test("rejects unsafe Boomer testcase paths, invalid load limits, and untrusted Prometheus URLs", () => {
  for (const testcase of ["", "../outside.yaml", "/etc/passwd.json", "https://example.com/test.yaml"]) {
    assert.throws(() => buildBoomerArgs({ testcase }), /workspace-relative/);
  }
  assert.throws(() => buildBoomerArgs({ testcase: "case.yaml", spawnCount: 0 }), /spawnCount/);
  assert.throws(() => buildBoomerArgs({ testcase: "case.yaml", spawnRate: 0 }), /spawnRate/);
  assert.throws(() => buildBoomerArgs({ testcase: "case.yaml", runTime: 86401 }), /runTime/);
  assert.throws(() => buildBoomerArgs({ testcase: "case.yaml", maxRps: -1 }), /maxRps/);
  assert.throws(() => buildBoomerArgs({ testcase: "case.yaml", requestIncreaseRate: "fast" }), /requestIncreaseRate/);
  assert.throws(() => buildBoomerArgs({ testcase: "case.yaml", prometheusGateway: "file:///tmp/push" }), /HTTP\(S\)/);
  assert.throws(() => buildBoomerArgs({ testcase: "case.yaml", prometheusGateway: "https://user:pass@example.com" }), /without embedded credentials/);
});

test("parses live and final Boomer performance statistics", () => {
  const output = [
    "Current time: 2026/12/28 01:00:03, Users: 10, State: running, Total RPS: 61.0, Total Average Response Time: 25.5ms, Total Fail Ratio: 1.6%",
    "Accumulated Transactions: 120 Passed, 2 Failed",
    "=========================================== Statistics Summary ==========================================",
    "Current time: 2026/12/28 01:00:05, Users: 10, Duration: 2s, Accumulated Transactions: 120 Passed, 2 Failed",
    "+-------+------------+---------+--------+---------+-----+-------+--------------+------------+-------------+",
    "| NAME  | # REQUESTS | # FAILS | MEDIAN | AVERAGE | MIN |  MAX  | CONTENT SIZE | # REQS/SEC | # FAILS/SEC |",
    "| Total |      122   |    2    |   20   |  25.50  | 10  |  120  |     512      |    61.00   |    1.00     |",
    "+-------+------------+---------+--------+---------+-----+-------+--------------+------------+-------------+",
  ].join("\n");
  assert.deepEqual(parseBoomerOutput(output), {
    users: 10, durationSeconds: 2, totalRps: 61, totalAverageResponseMs: 25.5, failRatioPercent: 1.6,
    transactionsPassed: 120, transactionsFailed: 2, totalRequests: 122, failedRequests: 2,
    medianMs: 20, averageMs: 25.5, minMs: 10, maxMs: 120, contentSizeBytes: 512,
    requestsPerSecond: 61, failuresPerSecond: 1,
  });
  assert.equal(parseBoomerOutput("ordinary HttpRunner output"), null);
});

test("aggregates structured native Boomer statistics across reporting intervals", () => {
  const first = {
    user_count: 2,
    stats_total: {
      num_requests: 3, num_failures: 0, total_response_time: 60,
      min_response_time: 10, max_response_time: 30, total_content_length: 1024,
      num_reqs_per_sec: { "1": 3 }, num_fail_per_sec: {},
      response_times: { "10": 1, "20": 1, "30": 1 }
    }
  };
  const second = {
    user_count: 2,
    stats_total: {
      num_requests: 2, num_failures: 1, total_response_time: 140,
      min_response_time: 40, max_response_time: 100, total_content_length: 3072,
      num_reqs_per_sec: { "2": 2 }, num_fail_per_sec: { "2": 1 },
      response_times: { "40": 1, "100": 1 }
    }
  };
  const output = [
    "HTTPRUNNER_BOOMER_METRICS " + JSON.stringify(first),
    "HTTPRUNNER_BOOMER_METRICS " + JSON.stringify(second),
  ].join("\n");
  assert.deepEqual(parseBoomerOutput(output), {
    users: 2, durationSeconds: 2, totalRps: 2.5, totalAverageResponseMs: 40, failRatioPercent: 20,
    transactionsPassed: 4, transactionsFailed: 1, totalRequests: 5, failedRequests: 1,
    medianMs: 30, averageMs: 40, minMs: 10, maxMs: 100, contentSizeBytes: 4096,
    requestsPerSecond: 2.5, failuresPerSecond: 0.5,
  });
});


test("prefers final Boomer totals over partial interval snapshots", () => {
  const interval = {
    user_count: 2,
    stats_total: {
      num_requests: 3, num_failures: 0, total_response_time: 60,
      min_response_time: 10, max_response_time: 30, total_content_length: 100,
      num_reqs_per_sec: { "1": 3 }, num_fail_per_sec: {},
      response_times: { "10": 1, "20": 1, "30": 1 }
    }
  };
  const final = {
    final: true, user_count: 2, duration_seconds: 4,
    stats_total: {
      num_requests: 5, num_failures: 1, total_response_time: 200,
      min_response_time: 10, max_response_time: 100,
      num_reqs_per_sec: { "1": 3, "2": 2 }, num_fail_per_sec: { "2": 1 },
      response_times: { "10": 1, "20": 1, "30": 1, "40": 1, "100": 1 }
    }
  };
  const output = [
    "HTTPRUNNER_BOOMER_METRICS " + JSON.stringify(interval),
    "HTTPRUNNER_BOOMER_METRICS " + JSON.stringify(final),
  ].join("\n");
  const result = parseBoomerOutput(output);
  assert.equal(result.totalRequests, 5);
  assert.equal(result.failedRequests, 1);
  assert.equal(result.durationSeconds, 4);
  assert.equal(result.requestsPerSecond, 1.25);
  assert.equal(result.contentSizeBytes, null, "final metrics must not report unmeasured response bytes as zero");
  assert.equal(result.averageMs, 40);
});

test("enforces performance task lifecycle transitions", () => {
  const task = createPerformanceTask({ id: "perf-1", name: "smoke", startedAt: "2026-12-07T00:00:00.000Z" });
  const running = transitionPerformanceTask(task, "running");
  const done = transitionPerformanceTask(running, "succeeded", { finishedAt: "2026-12-07T00:00:02.000Z", summary: { total: 10 } });
  assert.equal(done.status, "succeeded");
  assert.deepEqual(done.summary, { total: 10 });
  assert.throws(() => transitionPerformanceTask(done, "running"), /Invalid/);
});
