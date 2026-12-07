import test from "node:test";
import assert from "node:assert/strict";
import { createWorkflow, createWorkflowNode } from "../src/index.mjs";
import { addWorkflowNode, removeWorkflowNode, moveWorkflowNode, updateWorkflowNode, connectWorkflowNodes, disconnectWorkflowEdge } from "../src/editor.mjs";

function sample() {
  return {
    ...createWorkflow({ id: "flow-1", name: "Login flow" }),
    nodes: [
      createWorkflowNode({ id: "start", type: "request", title: "Login", config: { method: "POST" } }),
      createWorkflowNode({ id: "check", type: "assert", title: "Check", config: { status: 200 } }),
    ],
    edges: [{ id: "edge-1", source: "start", target: "check" }],
  };
}

test("adds nodes at a requested position without mutating the source workflow", () => {
  const original = sample();
  const next = addWorkflowNode(original, createWorkflowNode({ id: "wait", type: "wait" }), 1);
  assert.deepEqual(next.nodes.map(node => node.id), ["start", "wait", "check"]);
  assert.deepEqual(original.nodes.map(node => node.id), ["start", "check"]);
});

test("rejects duplicate node ids and invalid insertion positions", () => {
  const workflow = sample();
  assert.throws(() => addWorkflowNode(workflow, createWorkflowNode({ id: "start", type: "wait" })), /already exists/);
  assert.throws(() => addWorkflowNode(workflow, createWorkflowNode({ id: "later", type: "wait" }), 9), /out of range/);
});

test("removes a node and all incident edges", () => {
  const next = removeWorkflowNode(sample(), "start");
  assert.deepEqual(next.nodes.map(node => node.id), ["check"]);
  assert.deepEqual(next.edges, []);
});

test("moves nodes while preserving graph connectivity", () => {
  const next = moveWorkflowNode(sample(), "check", 0);
  assert.deepEqual(next.nodes.map(node => node.id), ["check", "start"]);
  assert.equal(next.edges[0].source, "start");
});

test("updates node fields and merges configuration without mutating source", () => {
  const original = sample();
  const next = updateWorkflowNode(original, "start", { title: "Sign in", config: { method: "GET", path: "/login" } });
  assert.equal(next.nodes[0].title, "Sign in");
  assert.deepEqual(next.nodes[0].config, { method: "GET", path: "/login" });
  assert.equal(original.nodes[0].title, "Login");
});

test("rejects invalid updates and graph connections", () => {
  const workflow = sample();
  assert.throws(() => updateWorkflowNode(workflow, "missing", { title: "x" }), /not found/);
  assert.throws(() => connectWorkflowNodes(workflow, { id: "cycle", source: "check", target: "start" }), /acyclic/);
  assert.throws(() => connectWorkflowNodes(workflow, { id: "bad", source: "start", target: "missing" }), /does not exist/);
});

test("connects and disconnects edges with schema validation", () => {
  const workflow = { ...sample(), nodes: [...sample().nodes, createWorkflowNode({ id: "done", type: "extract" })] };
  const connected = connectWorkflowNodes(workflow, { id: "edge-2", source: "check", target: "done", condition: "status == 200" });
  assert.equal(connected.edges.length, 2);
  const disconnected = disconnectWorkflowEdge(connected, "edge-2");
  assert.equal(disconnected.edges.length, 1);
  assert.throws(() => disconnectWorkflowEdge(disconnected, "absent"), /not found/);
});
