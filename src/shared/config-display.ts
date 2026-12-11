import type { LimitKey, PermissionRule } from "./config";

const MINUTE_MS = 60_000;

export function formatLimit(key: LimitKey, value: number | null): string {
  if (value === null) return "off";
  if (key === "checkTimeoutMs") {
    return value % MINUTE_MS === 0 ? `${value / MINUTE_MS} min` : `${Math.round(value / 1000)} s`;
  }
  if (key === "taskTokenBudget") return `${value.toLocaleString("en-US")} tokens`;
  return String(value);
}

/** One sentence per rule, for the review card and the rule list. */
export function describeRule(rule: PermissionRule): string {
  const verb = { allow: "Allow", deny: "Refuse", ask: "Ask about" }[rule.decision];
  const { kind, command, path } = rule.match;
  const what: string[] = [];
  if (command?.at(-1) === "*") {
    what.push(`the command \`${command.slice(0, -1).join(" ")}\` with any arguments after it`);
  } else if (command) what.push(`the command \`${command.join(" ")}\``);
  else if (kind) what.push(`${kind} requests`);
  else what.push("every request");
  if (command && kind) what.push(`(${kind})`);
  if (path) what.push(`on ${path}`);
  const who = rule.scope.agent ? `for ${rule.scope.agent}` : "for every agent";
  return `${verb} ${what.join(" ")} ${who}`;
}

/** The same sentence in a task, the Advisor and the rule editor. */
export function rulesCannotStop(engine: string): string {
  return `${engine} does not ask before acting, so this project's rules cannot stop it.`;
}
