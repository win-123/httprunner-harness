import { LineCounter, parseDocument } from "yaml";

function getMapValue(node, key) {
  if (!node || !Array.isArray(node.items)) return null;
  const pair = node.items.find(item => item?.key?.value === key);
  return pair?.value ?? null;
}

function readStepNodes(content, extension) {
  if (extension === ".json") {
    const value = JSON.parse(content);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  }
  const lineCounter = new LineCounter();
  const document = parseDocument(content, {
    lineCounter,
    uniqueKeys: true,
    maxAliasCount: 100,
  });
  if (document.errors.length || document.warnings.length) return null;
  const steps = getMapValue(document.contents, "teststeps");
  if (!steps || !Array.isArray(steps.items)) return null;
  const output = [];
  for (const node of steps.items) {
    if (!node || !Array.isArray(node.range) || !Number.isSafeInteger(node.range[0])) return null;
    const nameNode = getMapValue(node, "name");
    const name = nameNode?.value;
    if (typeof name !== "string" || !name.trim()) return null;
    const position = lineCounter.linePos(node.range[0]);
    if (!Number.isSafeInteger(position?.line) || position.line < 1
      || !Number.isSafeInteger(position?.col) || position.col < 1) return null;
    output.push({ name, sourceLine: position.line, sourceColumn: position.col });
  }
  return output;
}

/**
 * Attach source coordinates only when the native summary and testcase have a
 * one-to-one, ordered match. Names are compared exactly; no fuzzy matching,
 * step-ID arithmetic, or guessed line numbers are used.
 */
export function mapHttpRunnerSummaryStepsToSource(details, content, extension) {
  if (!details || !Array.isArray(details.cases) || details.cases.length !== 1
    || typeof content !== "string" || ![".yaml", ".yml", ".json"].includes(extension)) {
    return { details, mappedCount: 0, reason: "unsupported_shape" };
  }
  let sourceSteps;
  try {
    sourceSteps = readStepNodes(content, extension);
  } catch {
    return { details, mappedCount: 0, reason: "source_parse_failed" };
  }
  const summarySteps = details.cases[0]?.steps;
  if (!sourceSteps?.length || !Array.isArray(summarySteps) || sourceSteps.length !== summarySteps.length) {
    return { details, mappedCount: 0, reason: "step_count_mismatch" };
  }
  for (let index = 0; index < sourceSteps.length; index += 1) {
    if (typeof summarySteps[index]?.name !== "string"
      || summarySteps[index].name !== sourceSteps[index].name) {
      return { details, mappedCount: 0, reason: "step_order_or_name_mismatch" };
    }
  }
  let mappedCount = 0;
  const steps = summarySteps.map((step, index) => {
    if (Number.isSafeInteger(step.sourceLine) && step.sourceLine > 0) return step;
    mappedCount += 1;
    return {
      ...step,
      sourceLine: sourceSteps[index].sourceLine,
      sourceColumn: sourceSteps[index].sourceColumn,
    };
  });
  const cases = details.cases.map((item, index) => index === 0 ? { ...item, steps } : item);
  return {
    details: { ...details, cases },
    mappedCount,
    reason: "ordered_exact_name_match",
  };
}
