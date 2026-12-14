import test from "node:test";
import assert from "node:assert/strict";
import { inspectWorkflowExecution, listWorkflowExecutionCapabilities } from "../src/execution.mjs";

function workflow(nodes, edges = []) {
  return { schemaVersion: 1, id: "flow", name: "Flow", description: "", metadata: {}, nodes, edges };
}
const request = (id, testcase = "tests/" + id + ".yaml") => ({ id, type: "request", title: id, config: { testcase } });

test("reports conditional request adapter and explicitly blocked node types", () => {
  const capabilities = listWorkflowExecutionCapabilities();
  assert.equal(capabilities.find(item => item.type === "request").adapter, "hrp-run");
  for (const type of ["assert", "extract"]) assert.equal(capabilities.find(item => item.type === type).status, "supported");
  for (const type of ["browser", "mobile", "wait", "reusable"]) assert.equal(capabilities.find(item => item.type === type).status, "blocked");
});

test("preflights a single request node into a managed hrp run command", () => {
  const result = inspectWorkflowExecution(workflow([request("login", "tests/login.yaml")]));
  assert.equal(result.runnable, true);
  assert.deepEqual(result.steps, [{ nodeId: "login", type: "request", title: "login", adapter: "hrp-run",
    config: { testcase: "tests/login.yaml" }, command: "run", args: ["run", "tests/login.yaml", "--log-json"] }]);
});

test("preflights a linear request chain in deterministic topological order", () => {
  const result = inspectWorkflowExecution(workflow([request("second"), request("first")], [
    { id: "edge-1", source: "first", target: "second" },
  ]));
  assert.equal(result.runnable, true);
  assert.deepEqual(result.steps.map(step => step.nodeId), ["first", "second"]);
});

test("validates assertion node configuration and blocks conditional edges", () => {
  const result = inspectWorkflowExecution(workflow([
    request("request"), { id: "assertion", type: "assert", config: {} },
  ], [{ id: "edge", source: "request", target: "assertion", condition: "success" }]));
  assert.equal(result.runnable, false);
  assert.ok(result.errors.some(item => item.code === "INVALID_ASSERTION"));
  assert.ok(result.errors.some(item => item.code === "EDGE_CONDITION_UNSUPPORTED"));
});

test("blocks branches, merges, and disconnected graphs", () => {
  const branch = inspectWorkflowExecution(workflow([
    request("a"), request("b"), request("c"),
  ], [{ id: "ab", source: "a", target: "b" }, { id: "ac", source: "a", target: "c" }]));
  assert.ok(branch.errors.some(item => item.code === "GRAPH_SHAPE_UNSUPPORTED"));
});

test("rejects missing, absolute, traversal, and unsupported testcase paths", () => {
  for (const testcase of [undefined, "/tmp/test.yaml", "../secret.yaml", "C:\\secret.yaml", "tests\\..\\secret.yaml", "tests/data.txt"]) {
    const result = inspectWorkflowExecution(workflow([{ id: "request", type: "request", config: testcase ? { testcase } : {} }]));
    assert.equal(result.runnable, false, String(testcase));
    assert.ok(result.errors.some(item => ["TESTCASE_REQUIRED", "UNSAFE_TESTCASE_PATH", "UNSUPPORTED_TESTCASE_FORMAT"].includes(item.code)));
  }
});

test("rejects invalid workflow documents before mapping nodes", () => {
  const result = inspectWorkflowExecution({ schemaVersion: 1, id: "../bad", name: "", nodes: [], edges: [] });
  assert.equal(result.runnable, false);
  assert.ok(result.errors.some(item => item.code === "INVALID_WORKFLOW"));
});

test("preflights a safe workspace download node", () => {
  const result = inspectWorkflowExecution(workflow([{
    id: "download", type: "download", title: "Download report",
    config: { url: "https://example.test/report.pdf", outputPath: "artifacts/report.pdf", maxBytes: 4096, expectedSha256: "a".repeat(64) },
  }]));
  assert.equal(result.runnable, true);
  assert.equal(result.steps[0].adapter, "workspace-download");
  assert.equal(result.steps[0].type, "download");
});

test("rejects unsafe download URLs, paths, limits and hashes", () => {
  const configs = [
    { url: "file:///etc/passwd", outputPath: "report.pdf" },
    { url: "https://user:pass@example.test/report", outputPath: "report.pdf" },
    { url: "https://example.test/report", outputPath: "../report.pdf" },
    { url: "https://example.test/report", outputPath: "/tmp/report.pdf" },
    { url: "https://example.test/report", outputPath: "report.pdf", maxBytes: 0 },
    { url: "https://example.test/report", outputPath: "report.pdf", expectedSha256: "not-a-hash" },
  ];
  for (const config of configs) {
    const result = inspectWorkflowExecution(workflow([{ id: "download", type: "download", config }]));
    assert.equal(result.runnable, false, JSON.stringify(config));
    assert.ok(result.errors.some(item => item.code === "INVALID_DOWNLOAD_CONFIG"));
  }
});
