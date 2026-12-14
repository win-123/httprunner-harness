export const WORKFLOW_SCHEMA_VERSION = 1;
export const WORKFLOW_NODE_TYPES = Object.freeze([
  "request", "browser", "mobile", "wait", "assert", "extract", "reusable", "download"
]);
const NODE_TYPE_SET = new Set(WORKFLOW_NODE_TYPES);
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DEFAULT_LIMITS = Object.freeze({ maxNodes: 200, maxEdges: 400, maxJsonBytes: 1024 * 1024 });

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function jsonClone(value) {
  return JSON.parse(JSON.stringify(value));
}
function add(errors, path, message) {
  errors.push({ path, message });
}

export function createWorkflow({ id, name, description = "", metadata = {} } = {}) {
  return {
    schemaVersion: WORKFLOW_SCHEMA_VERSION,
    id,
    name,
    description,
    nodes: [],
    edges: [],
    metadata: jsonClone(metadata),
  };
}

export function createWorkflowNode({ id, type, title, config = {}, ...extensions } = {}) {
  if (!NODE_TYPE_SET.has(type)) throw new TypeError("Unsupported workflow node type: " + type);
  if (!isRecord(config)) throw new TypeError("Workflow node config must be an object.");
  return { id, type, title: title || type, config: jsonClone(config), ...jsonClone(extensions) };
}

export function validateWorkflow(workflow, limits = {}) {
  const errors = [];
  const options = { ...DEFAULT_LIMITS, ...limits };
  if (!isRecord(workflow)) return { valid: false, errors: [{ path: "$", message: "Workflow must be an object." }], executionOrder: [] };
  let serialized;
  try {
    serialized = JSON.stringify(workflow);
  } catch {
    return { valid: false, errors: [{ path: "$", message: "Workflow must be JSON-serializable." }], executionOrder: [] };
  }
  if (Buffer.byteLength(serialized, "utf8") > options.maxJsonBytes) add(errors, "$", "Workflow exceeds the JSON size limit.");
  if (workflow.schemaVersion !== WORKFLOW_SCHEMA_VERSION) add(errors, "schemaVersion", "Unsupported workflow schema version.");
  if (typeof workflow.id !== "string" || !ID_PATTERN.test(workflow.id)) add(errors, "id", "Workflow id must be 1-64 safe characters.");
  if (typeof workflow.name !== "string" || !workflow.name.trim() || workflow.name.length > 160) add(errors, "name", "Workflow name must contain 1-160 characters.");
  if (!Array.isArray(workflow.nodes)) add(errors, "nodes", "Workflow nodes must be an array.");
  if (!Array.isArray(workflow.edges)) add(errors, "edges", "Workflow edges must be an array.");
  if (!Array.isArray(workflow.nodes) || !Array.isArray(workflow.edges)) return { valid: false, errors, executionOrder: [] };
  if (workflow.nodes.length > options.maxNodes) add(errors, "nodes", "Workflow exceeds the node limit.");
  if (workflow.edges.length > options.maxEdges) add(errors, "edges", "Workflow exceeds the edge limit.");

  const nodeIds = new Set();
  for (const [index, node] of workflow.nodes.entries()) {
    const path = "nodes[" + index + "]";
    if (!isRecord(node)) { add(errors, path, "Node must be an object."); continue; }
    if (typeof node.id !== "string" || !ID_PATTERN.test(node.id)) add(errors, path + ".id", "Node id must be 1-64 safe characters.");
    else if (nodeIds.has(node.id)) add(errors, path + ".id", "Node ids must be unique.");
    else nodeIds.add(node.id);
    if (!NODE_TYPE_SET.has(node.type)) add(errors, path + ".type", "Unsupported workflow node type.");
    if (node.title !== undefined && (typeof node.title !== "string" || node.title.length > 160)) add(errors, path + ".title", "Node title must be a string of at most 160 characters.");
    if (!isRecord(node.config)) add(errors, path + ".config", "Node config must be an object.");
  }

  const edgeIds = new Set();
  const edgePairs = new Set();
  const adjacency = new Map([...nodeIds].map(id => [id, []]));
  const indegree = new Map([...nodeIds].map(id => [id, 0]));
  for (const [index, edge] of workflow.edges.entries()) {
    const path = "edges[" + index + "]";
    if (!isRecord(edge)) { add(errors, path, "Edge must be an object."); continue; }
    if (typeof edge.id !== "string" || !ID_PATTERN.test(edge.id)) add(errors, path + ".id", "Edge id must be 1-64 safe characters.");
    else if (edgeIds.has(edge.id)) add(errors, path + ".id", "Edge ids must be unique.");
    else edgeIds.add(edge.id);
    if (!nodeIds.has(edge.source)) add(errors, path + ".source", "Edge source does not exist.");
    if (!nodeIds.has(edge.target)) add(errors, path + ".target", "Edge target does not exist.");
    if (edge.source === edge.target) add(errors, path, "Self-referencing edges are not allowed.");
    if (edge.condition !== undefined && (typeof edge.condition !== "string" || edge.condition.length > 500)) add(errors, path + ".condition", "Edge condition must be a string of at most 500 characters.");
    const pair = String(edge.source) + "\0" + String(edge.target);
    if (edgePairs.has(pair)) add(errors, path, "Duplicate source/target edges are not allowed.");
    edgePairs.add(pair);
    if (adjacency.has(edge.source) && indegree.has(edge.target)) {
      adjacency.get(edge.source).push(edge.target);
      indegree.set(edge.target, indegree.get(edge.target) + 1);
    }
  }

  const queue = [...indegree].filter(([, degree]) => degree === 0).map(([id]) => id);
  const executionOrder = [];
  while (queue.length) {
    const id = queue.shift();
    executionOrder.push(id);
    for (const target of adjacency.get(id) || []) {
      const degree = indegree.get(target) - 1;
      indegree.set(target, degree);
      if (degree === 0) queue.push(target);
    }
  }
  if (executionOrder.length !== nodeIds.size) add(errors, "edges", "Workflow graph must be acyclic.");
  return { valid: errors.length === 0, errors, executionOrder: errors.length ? [] : executionOrder };
}

export function normalizeWorkflow(workflow, limits = {}) {
  const result = validateWorkflow(workflow, limits);
  if (!result.valid) {
    const error = new TypeError("Invalid workflow: " + result.errors.map(item => item.path + " " + item.message).join("; "));
    error.details = result.errors;
    throw error;
  }
  return jsonClone(workflow);
}

export function buildWorkflowExecutionPlan(workflow) {
  const normalized = normalizeWorkflow(workflow);
  const validation = validateWorkflow(normalized);
  const nodesById = new Map(normalized.nodes.map(node => [node.id, node]));
  return {
    workflowId: normalized.id,
    schemaVersion: normalized.schemaVersion,
    steps: validation.executionOrder.map((id, index) => ({
      index,
      node: jsonClone(nodesById.get(id)),
      outgoing: normalized.edges.filter(edge => edge.source === id).map(edge => jsonClone(edge)),
    })),
  };
}
