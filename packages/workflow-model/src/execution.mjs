import { normalizeWorkflow, validateWorkflow, WORKFLOW_NODE_TYPES } from "./index.mjs";

const CAPABILITY = Object.freeze({
  request: { status: "conditional", adapter: "hrp-run", description: "Runs one existing YAML/JSON HttpRunner testcase through the application-managed runtime when config.testcase is provided." },
  browser: { status: "blocked", adapter: null, description: "No workflow Browser node adapter is connected yet." },
  mobile: { status: "blocked", adapter: null, description: "No workflow Mobile node adapter is connected yet." },
  wait: { status: "blocked", adapter: null, description: "No workflow wait-node adapter is connected yet." },
  assert: { status: "supported", adapter: "workflow-context", description: "Evaluates a bounded assertion against variables extracted by earlier request nodes." },
  extract: { status: "supported", adapter: "workflow-context", description: "Maps extracted values from an earlier request node into workflow variables." },
  reusable: { status: "blocked", adapter: null, description: "Reusable workflow invocation is not connected yet." },
  download: { status: "supported", adapter: "workspace-download", description: "Downloads a bounded HTTP(S) response into a safe workspace-relative file and verifies its SHA-256." },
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
  if (testcase.includes("\0") || testcase.startsWith("/") || /^[A-Za-z]:/.test(testcase)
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
    if (!["request", "extract", "assert", "download"].includes(node.type)) {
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

  const orderedNodes = validation.executionOrder.map(nodeId => normalized.nodes.find(item => item.id === nodeId));
  const seenNodeIds = new Set();
  const seenRequestNodeIds = new Set();
  const steps = orderedNodes.map(node => {
    if (!node) return null;
    if (node.type === "download") {
      const config = node.config || {};
      let url;
      try { url = new URL(config.url); } catch {}
      const outputPath = config.outputPath;
      const segments = typeof outputPath === "string" ? outputPath.replace(/\\\\/g, "/").split("/") : [];
      if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password
        || typeof outputPath !== "string" || !outputPath.trim() || outputPath.startsWith("/")
        || /^[A-Za-z]:/.test(outputPath) || segments.some(part => !part || part === "." || part === "..")
        || (config.maxBytes !== undefined && (!Number.isInteger(config.maxBytes) || config.maxBytes < 1 || config.maxBytes > 100 * 1024 * 1024))
        || (config.timeoutMs !== undefined && (!Number.isInteger(config.timeoutMs) || config.timeoutMs < 1 || config.timeoutMs > 300000))
        || (config.expectedSha256 !== undefined && (typeof config.expectedSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(config.expectedSha256)))
        || (config.headers !== undefined && (!config.headers || typeof config.headers !== "object" || Array.isArray(config.headers)
          || Object.entries(config.headers).some(([name, value]) => !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || typeof value !== "string" || /[\\r\\n]/.test(value))))) {
        errors.push({ code: "INVALID_DOWNLOAD_CONFIG", nodeId: node.id,
          message: "Download node requires an HTTP(S) URL without credentials, a safe relative outputPath, optional bounded maxBytes/timeoutMs, optional SHA-256, and safe string headers." });
        return null;
      }
      seenNodeIds.add(node.id);
      return { nodeId: node.id, type: node.type, title: node.title || node.id, adapter: "workspace-download", config };
    }
    if (node.type === "request") {
      const reference = validateTestcaseReference(node.config?.testcase, node.id);
      if (reference.code) { errors.push(reference); return null; }
      seenNodeIds.add(node.id);
      seenRequestNodeIds.add(node.id);
      return { nodeId: node.id, type: node.type, title: node.title || node.id, adapter: "hrp-run",
        config: node.config, command: "run", args: ["run", reference.testcase, "--log-json"] };
    }
    if (node.type === "extract") {
      const mappings = node.config?.mappings;
      if (!Array.isArray(mappings) || !mappings.length || mappings.length > 50) {
        errors.push({ code: "EXTRACT_MAPPINGS_REQUIRED", nodeId: node.id, message: "Extract node requires 1-50 config.mappings entries." });
        return null;
      }
      const names = new Set();
      for (const mapping of mappings) {
        if (!mapping || typeof mapping.name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(mapping.name)
          || names.has(mapping.name) || typeof mapping.fromNodeId !== "string" || !seenRequestNodeIds.has(mapping.fromNodeId)
          || typeof mapping.path !== "string" || !/^[A-Za-z_][A-Za-z0-9_.-]{0,255}$/.test(mapping.path)
          || mapping.path.split(".").some(part => ["__proto__", "prototype", "constructor"].includes(part))) {
          errors.push({ code: "INVALID_EXTRACT_MAPPING", nodeId: node.id, message: "Each extract mapping needs a unique variable name, an earlier request node, and a safe dotted path." });
        }
      }
      seenNodeIds.add(node.id);
      return { nodeId: node.id, type: node.type, title: node.title || node.id, adapter: "workflow-context", config: node.config };
    }
    if (node.type === "assert") {
      const config = node.config || {};
      if (typeof config.variable !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(config.variable)
        || !["exists", "equals", "notEquals", "contains", "truthy"].includes(config.operator)
        || (config.operator !== "exists" && config.operator !== "truthy" && !Object.hasOwn(config, "expected"))) {
        errors.push({ code: "INVALID_ASSERTION", nodeId: node.id, message: "Assert node requires config.variable and a supported operator (exists, equals, notEquals, contains, truthy); value comparisons also require config.expected." });
      }
      seenNodeIds.add(node.id);
      return { nodeId: node.id, type: node.type, title: node.title || node.id, adapter: "workflow-context", config };
    }
    return null;
  }).filter(Boolean);

  return { runnable: errors.length === 0 && steps.length === normalized.nodes.length,
    capabilities: listWorkflowExecutionCapabilities(), errors, steps };
}
