import type { Engine, FlowBudget } from "./contracts";

/** Only drivers with measured per-turn totals can enforce a token limit. */
export function reportsFlowUsage(engine: Engine): boolean {
  if (engine.driver === "exec")
    return engine.exec !== null && ["codex", "gemini", "antigravity"].includes(engine.exec.adapter);
  return engine.id === "fake" || (engine.account?.engineId ?? engine.id) === "claude-code";
}

export function flowBudgetProblem(
  limit: FlowBudget | undefined,
  usage: Record<string, number | null>,
  elapsedMinutes: number,
): string | null {
  if (limit?.maxTokens !== undefined) {
    const values = Object.values(usage);
    if (values.some((value) => value === null))
      return "The engine did not report token usage. This token budget cannot be checked; stop the run and start without a token budget.";
    const used = values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
    if (used >= limit.maxTokens)
      return `Token budget reached: ${used} of ${limit.maxTokens}. Retry to raise the limit.`;
  }
  if (limit?.maxMinutes !== undefined && elapsedMinutes >= limit.maxMinutes)
    return `Time budget reached: ${limit.maxMinutes} minutes. Retry to raise the limit.`;
  return null;
}

export function raiseFlowBudget(
  base: FlowBudget,
  limit: FlowBudget,
  usage: Record<string, number | null>,
  elapsedMinutes: number,
): FlowBudget {
  const raised = { ...limit };
  const used = Object.values(usage).reduce<number>((sum, value) => sum + (value ?? 0), 0);
  if (base.maxTokens && limit.maxTokens && used >= limit.maxTokens)
    raised.maxTokens = used + base.maxTokens;
  if (base.maxMinutes && limit.maxMinutes && elapsedMinutes >= limit.maxMinutes)
    raised.maxMinutes = elapsedMinutes + base.maxMinutes;
  return raised;
}
