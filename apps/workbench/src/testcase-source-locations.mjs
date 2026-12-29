import { inspectTestcaseSourceSteps } from "./testcase-source-locator.mjs";

/**
 * Attach coordinates only for a single testcase whose top-level supported
 * steps match summary records one-to-one by count, order, exact name and type.
 * Nested testcase and unknown record shapes fail closed.
 */
export function mapHttpRunnerSummaryStepsToSource(details, content, extension) {
  const normalizedExtension = String(extension || "").toLowerCase();
  if (!details || !Array.isArray(details.cases) || details.cases.length !== 1
    || typeof content !== "string" || ![".yaml", ".yml", ".json"].includes(normalizedExtension)) {
    return { details, mappedCount: 0, reason: "unsupported_shape" };
  }

  const inspected = inspectTestcaseSourceSteps(content, normalizedExtension);
  if (!inspected.valid || !inspected.supported) {
    return { details, mappedCount: 0, reason: inspected.reason || "source_not_mappable" };
  }
  const sourceSteps = inspected.steps;
  const summarySteps = details.cases[0]?.steps;
  if (!sourceSteps.length || !Array.isArray(summarySteps) || sourceSteps.length !== summarySteps.length) {
    return { details, mappedCount: 0, reason: "step_count_mismatch" };
  }

  for (let index = 0; index < sourceSteps.length; index += 1) {
    const source = sourceSteps[index];
    const summary = summarySteps[index];
    if (summary?.name !== source.name) {
      return { details, mappedCount: 0, reason: "step_order_or_name_mismatch" };
    }
    // API references are executed by runStepRequest and appear as "request" in summary.json.
    const expectedTypes = source.kind === "api" ? ["request"] : [source.kind];
    if (!expectedTypes.includes(String(summary?.type || "").toLowerCase())) {
      return { details, mappedCount: 0, reason: "summary_step_type_mismatch" };
    }
  }

  let mappedCount = 0;
  const steps = summarySteps.map((step, index) => {
    if (Number.isSafeInteger(step.sourceLine) && step.sourceLine > 0) return step;
    mappedCount += 1;
    return { ...step, sourceLine: sourceSteps[index].line, sourceColumn: sourceSteps[index].column };
  });
  const cases = details.cases.map((item, index) => index === 0 ? { ...item, steps } : item);
  return {
    details: { ...details, cases },
    mappedCount,
    reason: "ordered_exact_name_and_type_match",
  };
}
