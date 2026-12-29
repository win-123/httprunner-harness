import { parseDocument } from "yaml";

const STEP_TYPES = ["request", "api", "testcase", "transaction", "rendezvous", "think_time", "websocket"];

function lineAndColumn(source, offset) {
  const before = source.slice(0, offset);
  const line = before.split("\n").length;
  const lastNewline = before.lastIndexOf("\n");
  return { line, column: offset - lastNewline };
}

function mappingEntries(node) {
  if (!node || !Array.isArray(node.items) || !node.items.some(item => item && Object.hasOwn(item, "key"))) return null;
  return node.items;
}

function scalarKey(pair) {
  return typeof pair?.key?.value === "string" ? pair.key.value : null;
}

/**
 * Reads source coordinates for top-level HttpRunner steps without guessing
 * which execution record belongs to a step. The caller must still validate
 * the runtime's record shape before attaching these coordinates to results.
 */
export function inspectTestcaseSourceSteps(source, extension) {
  if (typeof source !== "string") throw new TypeError("Testcase source must be text.");
  const format = String(extension || "").toLowerCase();
  if (![".yaml", ".yml", ".json"].includes(format)) {
    return { valid: false, supported: false, reason: "unsupported-extension", steps: [] };
  }

  try {
    // JSON is a YAML 1.2 subset. JSON.parse enforces strict JSON syntax while
    // yaml's document nodes provide source ranges for both supported formats.
    if (format === ".json") JSON.parse(source);
    const document = parseDocument(source, { uniqueKeys: true, maxAliasCount: 100 });
    if (document.errors.length) {
      return { valid: false, supported: false, reason: "invalid-source", steps: [] };
    }

    const rootEntries = mappingEntries(document.contents);
    if (!rootEntries) return { valid: false, supported: false, reason: "root-must-be-object", steps: [] };
    const teststepsPair = rootEntries.find(pair => scalarKey(pair) === "teststeps");
    if (!teststepsPair) return { valid: true, supported: true, reason: null, steps: [] };
    const sequence = teststepsPair.value;
    if (!sequence || !Array.isArray(sequence.items) || mappingEntries(sequence)) {
      return { valid: false, supported: false, reason: "teststeps-must-be-array", steps: [] };
    }

    const steps = [];
    let unsupportedReason = null;
    for (const [index, node] of sequence.items.entries()) {
      const entries = mappingEntries(node);
      if (!entries || !Number.isSafeInteger(node.range?.[0])) {
        unsupportedReason ||= "step-source-position-unavailable";
        continue;
      }
      const presentTypes = STEP_TYPES.filter(type => entries.some(pair => scalarKey(pair) === type));
      const coordinates = lineAndColumn(source, node.range[0]);
      let kind = "unknown";
      if (presentTypes.length !== 1) {
        unsupportedReason ||= presentTypes.length ? "ambiguous-step-type" : "unknown-step-type";
      } else {
        kind = presentTypes[0];
        if (kind === "testcase") unsupportedReason ||= "nested-testcase-flattens-execution-records";
        else if (kind === "websocket") unsupportedReason ||= "websocket-record-shape-not-mapped";
      }
      steps.push({
        index,
        line: coordinates.line,
        column: coordinates.column,
        kind,
        recordCandidate: kind === "request" || kind === "api",
      });
    }
    return {
      valid: true,
      supported: unsupportedReason === null,
      reason: unsupportedReason,
      steps,
    };
  } catch {
    return { valid: false, supported: false, reason: "invalid-source", steps: [] };
  }
}
