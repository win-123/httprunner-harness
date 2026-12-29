import { parseDocument } from "yaml";

const STEP_TYPES = ["request", "api", "testcase", "transaction", "rendezvous", "think_time", "websocket"];

function isMap(node) {
  return node?.constructor?.name === "YAMLMap" && Array.isArray(node.items);
}

function mappingEntries(node) {
  return isMap(node) ? node.items : null;
}

function scalarKey(pair) {
  return typeof pair?.key?.value === "string" ? pair.key.value : null;
}

function lineAndColumn(source, offset) {
  const before = source.slice(0, offset);
  const line = before.split("\n").length;
  const lastNewline = before.lastIndexOf("\n");
  return { line, column: offset - lastNewline };
}

/**
 * Inspects top-level HttpRunner testcase steps against summary.json records.
 * HttpRunner summary records contain request results; API steps execute through
 * the request runner and are recorded as request. Think-time, transaction and
 * rendezvous results are not appended to Summary.Records. Nested testcase
 * records are flattened into the parent summary and remain unsupported.
 */
export function inspectTestcaseSourceSteps(source, extension) {
  if (typeof source !== "string") throw new TypeError("Testcase source must be text.");
  const format = String(extension || "").toLowerCase();
  if (![".yaml", ".yml", ".json"].includes(format)) {
    return { valid: false, supported: false, reason: "unsupported-extension", steps: [] };
  }

  try {
    if (format === ".json") JSON.parse(source);
    const document = parseDocument(source, { uniqueKeys: true, maxAliasCount: 100 });
    if (document.errors.length || document.warnings.length) {
      return { valid: false, supported: false, reason: "invalid-source", steps: [] };
    }

    const rootEntries = mappingEntries(document.contents);
    if (!rootEntries) return { valid: false, supported: false, reason: "root-must-be-object", steps: [] };
    const teststepsPair = rootEntries.find(pair => scalarKey(pair) === "teststeps");
    if (!teststepsPair) return { valid: true, supported: true, reason: null, steps: [] };
    const sequence = teststepsPair.value;
    if (sequence?.constructor?.name !== "YAMLSeq" || !Array.isArray(sequence.items)) {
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
      const nameNode = entries.find(pair => scalarKey(pair) === "name")?.value;
      const name = typeof nameNode?.value === "string" ? nameNode.value : null;
      const coordinates = lineAndColumn(source, node.range[0]);
      if (presentTypes.length !== 1) {
        unsupportedReason ||= presentTypes.length ? "ambiguous-step-type" : "unknown-step-type";
        continue;
      }
      const kind = presentTypes[0];
      if (kind === "testcase") {
        unsupportedReason ||= "nested-testcase-flattens-execution-records";
        continue;
      }
      if (kind === "websocket") {
        unsupportedReason ||= "websocket-record-shape-not-mapped";
        continue;
      }
      // Only request-like steps are emitted as Summary.Records. API steps
      // execute through runStepRequest and therefore have summary type "request".
      // think_time, transaction and rendezvous return StepResults but the runner
      // deliberately does not append them to the summary record list.
      if (kind !== "request" && kind !== "api") continue;
      if (!name?.trim()) {
        unsupportedReason ||= "step-name-missing";
        continue;
      }
      {
        steps.push({
          index, name, line: coordinates.line, column: coordinates.column,
          kind, recordCandidate: true,
        });
      }
    }
    return { valid: true, supported: unsupportedReason === null, reason: unsupportedReason, steps };
  } catch {
    return { valid: false, supported: false, reason: "invalid-source", steps: [] };
  }
}
