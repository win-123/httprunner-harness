import test from "node:test";
import assert from "node:assert/strict";
import {
  buildWorkflowExecutionPlan, createWorkflow, createWorkflowNode,
  normalizeWorkflow, validateWorkflow, WORKFLOW_NODE_TYPES,
} from "../src/index.mjs";
import { inspectWorkflowExecution } from "../src/execution.mjs";

function sampleWorkflow() {
  const workflow = createWorkflow({ id: "login-flow", name: "Login smoke test", metadata: { owner: "qa" } });
  workflow.nodes = [
    createWorkflowNode({ id: "start", type: "request", title: "Login", config: { method: "POST", url: "/login" }, upstreamExtension: { keep: true } }),
    createWorkflowNode({ id: "check", type: "assert", config: { expression: "status == 200" } }),
    createWorkflowNode({ id: "done", type: "extract", config: { variable: "token" } }),
  ];
  workflow.edges = [
    { id: "e1", source: "start", target: "check" },
    { id: "e2", source: "check", target: "done", condition: "success" },
  ];
  return workflow;
}

test("defines the supported workflow node vocabulary", () => {
  assert.deepEqual(WORKFLOW_NODE_TYPES, ["request", "browser", "mobile", "wait", "assert", "extract", "reusable", "download"]);
});

test("validates a directed acyclic workflow and creates a stable execution plan", () => {
  const workflow = sampleWorkflow();
  const validation = validateWorkflow(workflow);
  assert.equal(validation.valid, true);
  assert.deepEqual(validation.executionOrder, ["start", "check", "done"]);
  const plan = buildWorkflowExecutionPlan(workflow);
  assert.deepEqual(plan.steps.map(step => step.node.id), ["start", "check", "done"]);
  assert.equal(plan.steps[1].outgoing[0].condition, "success");
});

test("preserves unknown upstream fields during normalization", () => {
  const normalized = normalizeWorkflow(sampleWorkflow());
  assert.deepEqual(normalized.nodes[0].upstreamExtension, { keep: true });
  assert.deepEqual(normalized.metadata, { owner: "qa" });
});

test("rejects duplicate ids, dangling edges, self edges, and cycles", () => {
  const workflow = sampleWorkflow();
  workflow.nodes.push({ ...workflow.nodes[0] });
  workflow.edges.push({ id: "e3", source: "missing", target: "done" });
  workflow.edges.push({ id: "e4", source: "done", target: "done" });
  workflow.edges.push({ id: "e5", source: "done", target: "start" });
  const validation = validateWorkflow(workflow);
  assert.equal(validation.valid, false);
  assert.ok(validation.errors.some(error => error.message.includes("unique")));
  assert.ok(validation.errors.some(error => error.message.includes("does not exist")));
  assert.ok(validation.errors.some(error => error.message.includes("Self-referencing")));
  assert.ok(validation.errors.some(error => error.message.includes("acyclic")));
});

test("rejects unsupported node types and malformed node configuration", () => {
  const workflow = sampleWorkflow();
  workflow.nodes[0].type = "shell";
  workflow.nodes[0].config = [];
  const validation = validateWorkflow(workflow);
  assert.ok(validation.errors.some(error => error.path === "nodes[0].type"));
  assert.ok(validation.errors.some(error => error.path === "nodes[0].config"));
});

test("enforces bounded workflow size and graph complexity", () => {
  const workflow = sampleWorkflow();
  assert.ok(validateWorkflow(workflow, { maxNodes: 2 }).errors.some(error => error.path === "nodes"));
  assert.ok(validateWorkflow(workflow, { maxJsonBytes: 20 }).errors.some(error => error.message.includes("size limit")));
});

test("rejects invalid workflow identity and serialization", () => {
  const workflow = sampleWorkflow();
  workflow.id = "../outside";
  workflow.name = " ";
  const validation = validateWorkflow(workflow);
  assert.ok(validation.errors.some(error => error.path === "id"));
  assert.ok(validation.errors.some(error => error.path === "name"));
  const cyclic = sampleWorkflow();
  cyclic.metadata.self = cyclic;
  assert.match(validateWorkflow(cyclic).errors[0].message, /JSON-serializable/);
});

test("throws actionable validation details before building an execution plan", () => {
  const workflow = sampleWorkflow();
  workflow.edges.push({ id: "cycle", source: "done", target: "start" });
  assert.throws(() => buildWorkflowExecutionPlan(workflow), error => {
    assert.match(error.message, /acyclic/);
    assert.ok(Array.isArray(error.details));
    return true;
  });
});


test("preflights request, extraction, and assertion nodes in a linear workflow", () => {
  const workflow = createWorkflow({ id: "data-flow", name: "Request data flow" });
  workflow.nodes = [
    createWorkflowNode({ id: "login", type: "request", config: { testcase: "tests/login.yaml" } }),
    createWorkflowNode({ id: "extract", type: "extract", config: { mappings: [
      { name: "token", fromNodeId: "login", path: "access_token" },
    ] } }),
    createWorkflowNode({ id: "assert", type: "assert", config: { variable: "token", operator: "exists" } }),
  ];
  workflow.edges = [
    { id: "e1", source: "login", target: "extract" },
    { id: "e2", source: "extract", target: "assert" },
  ];
  const preflight = inspectWorkflowExecution(workflow);
  assert.equal(preflight.runnable, true);
  assert.deepEqual(preflight.steps.map(step => step.type), ["request", "extract", "assert"]);
  assert.equal(preflight.steps[1].config.mappings[0].name, "token");
});

test("rejects extraction mappings that reference a future or non-request node", () => {
  const workflow = createWorkflow({ id: "bad-data-flow", name: "Invalid extraction source" });
  workflow.nodes = [
    createWorkflowNode({ id: "extract", type: "extract", config: { mappings: [
      { name: "token", fromNodeId: "later", path: "access_token" },
    ] } }),
    createWorkflowNode({ id: "later", type: "request", config: { testcase: "tests/login.yaml" } }),
  ];
  workflow.edges = [{ id: "e1", source: "extract", target: "later" }];
  const preflight = inspectWorkflowExecution(workflow);
  assert.equal(preflight.runnable, false);
  assert.ok(preflight.errors.some(error => error.code === "INVALID_EXTRACT_MAPPING"));
});

test("rejects assertion operators outside the safe built-in set", () => {
  const workflow = createWorkflow({ id: "bad-assert", name: "Invalid assertion" });
  workflow.nodes = [createWorkflowNode({ id: "assert", type: "assert", config: {
    variable: "token", operator: "eval", expected: "true",
  } })];
  const preflight = inspectWorkflowExecution(workflow);
  assert.equal(preflight.runnable, false);
  assert.ok(preflight.errors.some(error => error.code === "INVALID_ASSERTION"));
});
