import type { FinishResult, FlowRun, OutputSchema } from "./contracts";

export function decisionResult(run: FlowRun) {
  const result = run.state.handoffs.at(-1)?.data;
  if (
    run.status !== "completed" ||
    typeof result?.decision !== "string" ||
    typeof result.acceptanceTest !== "string" ||
    !result.decision.trim() ||
    !result.acceptanceTest.trim()
  ) {
    return null;
  }
  return { decision: result.decision, acceptanceTest: result.acceptanceTest };
}

export function outputProblem(
  schema: OutputSchema | undefined,
  result: FinishResult,
): string | null {
  for (const field of schema ?? []) {
    if (!result.data || !Object.hasOwn(result.data, field.name))
      return `Output data is missing "${field.name}" (${field.type}).`;
    const value = result.data[field.name];
    if (field.type === "null" ? value !== null : typeof value !== field.type || value === null)
      return `Output data.${field.name} must be ${field.type}.`;
  }
  return null;
}
