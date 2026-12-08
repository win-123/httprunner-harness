import { normalizeWorkflow, validateWorkflow, WORKFLOW_NODE_TYPES } from "./index.mjs";

const CAPABILITY = Object.freeze({
  request: { status: "conditional", adapter: "hrp-run", description: "Runs one existing YAML/JSON HttpRunner testcase through the application-managed runtime when config.testcase is provided." },
  browser: { status: "blocked", adapter: null, description: "No workflow Browser node adapter is connected yet." },
  mobile: { status: "blocked", adapter: null, description: "No workflow Mobile node adapter is connected yet." },
  wait: { status: "blocked", adapter: null, description: "No workflow wait-node adapter is connected yet." },
  assert: { status: "blocked", adapter: null, description: "No workflow assertion-node adapter is connected yet." },
  extract: { status: "blocked", adapter: null, description: "No workflow extraction-node adapter is connected yet." },
  reusable: { status: "blocked", adapter: null, description: "Reusable workflow invocation is not connected yet." },
});

export function listWorkflowExecutionCapabilities() {
  return WORKFLOW_NODE_TYPES.map(type => ({ type, ...CAPABILITY[type] }));
}

function validateTestcaseReference(value, nodeId) {
  if (typeof value !== "string" || !value.trim()) {
    return { code: "TESTCASE_REQUIRED", nodeId, message: "Request node requires config.testcase with a workspace-relative YAML/JSON testcase path." };
  }
  const testcase = value.trim();
  const segments = testcase.replace(/\\/g, "/").split("/");
  if (testcase.includes("\\0") || testcase.startsWith("/") || /^[A-Za-z]:/.test(testcase)
    || segments.some(segment => segment === ".." || segment === "." || !segment)) {
    return { code: "UNSAFE_TESTCASE_PATH", nodeId, message: "Testcase path must be a normalized relative path inside the workspace." };
  }
  if (![".yaml", ".yml", ".json"].includes(testcase.slice(testcase.lastIndexOf(".")).toLowerCase())) {
    return { code: "UNSUPPORTED_TESTCASE_FORMAT", nodeId, message: "Testcase path must end in .yaml, .yml, or .json." };
  }
  return { testcase };
}

export function inspectWorkflowExecution(workflow) {
  const validation = validateWorkflow(workflow);
  if (!validation.valid) {
    return { runnable: false, capabilities: listWorkflowExecutionCapabilities(), errors: validation.errors.map(item => ({
      code: "INVALID_WORKFLOW", path: item.path, message: item.message,
    })), steps: [] };
  }

  const normalized = normalizeWorkflow(workflow);
  const errors = [];
  if (!normalized.nodes.length) errors.push({ code: "EMPTY_WORKFLOW", message: "Add at least one node before execution." });

  for (const node of normalized.nodes) {
    if (node.type !== "request") {
      errors.push({ code: "NODE_ADAPTER_UNAVAILABLE", nodeId: node.id, nodeType: node.type,
        message: "Node type \"" + node.type + "\" has no connected execution adapter yet." });
    }
  }

  const outgoing = new Map(normalized.nodes.map(node => [node.id, []]));
  const incoming = new Map(normalized.nodes.map(node => [node.id, []]));
  for (const edge of normalized.edges) {
    if (edge.condition) errors.push({ code: "EDGE_CONDITION_UNSUPPORTED", edgeId: edge.id,
      message: "Conditional edges are metadata only; conditional branching is not executable yet." });
    outgoing.get(edge.source)?.push(edge);
    incoming.get(edge.target)?.push(edge);
  }
  if (normalized.nodes.length && (normalized.edges.length !== normalized.nodes.length - 1
    || [...outgoing.values()].some(edges => edges.length > 1)
    || [...incoming.values()].some(edges => edges.length > 1)
    || [...incoming.values()].filter(edges => edges.length === 0).length !== 1)) {
    errors.push({ code: "GRAPH_SHAPE_UNSUPPORTED", message: "The first execution adapter supports one linear chain only; branches, merges, and disconnected nodes are not executable yet." });
  }

  const steps = validation.executionOrder.map(nodeId => {
    const node = normalized.nodes.find(item => item.id === nodeId);
    if (!node || node.type !== "request") return null;
    const reference = validateTestcaseReference(node.config?.testcase, node.id);
    if (reference.code) { errors.push(reference); return null; }
    return { nodeId: node.id, title: node.title || node.id, adapter: "hrp-run",
      command: "run", args: ["run", reference.testcase, "--log-json"] };
  }).filter(Boolean);

  return { runnable: errors.length === 0 && steps.length === normalized.nodes.length,
    capabilities: listWorkflowExecutionCapabilities(), errors, steps };
}
