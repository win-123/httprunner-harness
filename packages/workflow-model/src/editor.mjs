import { normalizeWorkflow, validateWorkflow } from "./index.mjs";

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function requireWorkflow(workflow) {
  const result = validateWorkflow(workflow);
  if (!result.valid) {
    const error = new TypeError("Invalid workflow: " + result.errors.map(item => item.path + " " + item.message).join("; "));
    error.details = result.errors;
    throw error;
  }
}
function requireNodeId(id) {
  if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) {
    throw new TypeError("Node id must be 1-64 safe characters.");
  }
}
function requireIndex(index, length, allowEnd = false) {
  const max = allowEnd ? length : length - 1;
  if (!Number.isInteger(index) || index < 0 || index > max) throw new RangeError("Node index is out of range.");
}

export function addWorkflowNode(workflow, node, index = workflow?.nodes?.length) {
  requireWorkflow(workflow);
  const next = clone(workflow);
  if (!Array.isArray(next.nodes)) throw new TypeError("Workflow nodes must be an array.");
  requireIndex(index, next.nodes.length, true);
  if (next.nodes.some(item => item.id === node?.id)) throw new TypeError("Node id already exists.");
  next.nodes.splice(index, 0, clone(node));
  return normalizeWorkflow(next);
}

export function removeWorkflowNode(workflow, nodeId) {
  requireWorkflow(workflow);
  requireNodeId(nodeId);
  const next = clone(workflow);
  if (!next.nodes.some(node => node.id === nodeId)) throw new Error("Workflow node not found.");
  next.nodes = next.nodes.filter(node => node.id !== nodeId);
  next.edges = next.edges.filter(edge => edge.source !== nodeId && edge.target !== nodeId);
  return normalizeWorkflow(next);
}

export function moveWorkflowNode(workflow, nodeId, targetIndex) {
  requireWorkflow(workflow);
  requireNodeId(nodeId);
  const next = clone(workflow);
  const sourceIndex = next.nodes.findIndex(node => node.id === nodeId);
  if (sourceIndex < 0) throw new Error("Workflow node not found.");
  requireIndex(targetIndex, next.nodes.length);
  const [node] = next.nodes.splice(sourceIndex, 1);
  next.nodes.splice(targetIndex, 0, node);
  return normalizeWorkflow(next);
}

export function updateWorkflowNode(workflow, nodeId, patch = {}) {
  requireWorkflow(workflow);
  requireNodeId(nodeId);
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new TypeError("Node patch must be an object.");
  const next = clone(workflow);
  const index = next.nodes.findIndex(node => node.id === nodeId);
  if (index < 0) throw new Error("Workflow node not found.");
  const safePatch = clone(patch);\n  next.nodes[index] = { ...next.nodes[index], ...safePatch, config: safePatch.config === undefined\n    ? next.nodes[index].config\n    : { ...next.nodes[index].config, ...safePatch.config }, id: nodeId };
  return normalizeWorkflow(next);
}

export function connectWorkflowNodes(workflow, edge) {
  requireWorkflow(workflow);
  if (!edge || typeof edge !== "object" || Array.isArray(edge)) throw new TypeError("Workflow edge must be an object.");
  const next = clone(workflow);
  if (next.edges.some(item => item.id === edge.id)) throw new TypeError("Edge id already exists.");
  next.edges.push(clone(edge));
  return normalizeWorkflow(next);
}

export function disconnectWorkflowEdge(workflow, edgeId) {
  requireWorkflow(workflow);
  if (typeof edgeId !== "string" || !edgeId) throw new TypeError("Edge id is required.");
  const next = clone(workflow);
  const previousLength = next.edges.length;
  next.edges = next.edges.filter(edge => edge.id !== edgeId);
  if (next.edges.length === previousLength) throw new Error("Workflow edge not found.");
  return normalizeWorkflow(next);
}
