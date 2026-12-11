// What Vataha adds to the Claude Code engine: the ACP adapter
// (@agentclientprotocol/claude-agent-acp) drives the Claude Agent SDK, which runs the `claude`
// CLI. The SDK and `claude -p` draw on the user's Claude plan, unless an API key in the
// environment takes over the billing.
import type { EngineDefinition, EngineStatus } from "@shared/contracts";
import pkg from "../../../package.json" with { type: "json" };
import { engineEnvironment } from "./environment";

export const CLAUDE_CODE_ID = "claude-code";

/** Names Vataha to Anthropic in the SDK's User-Agent (documented in the SDK's `sdk.d.ts`). */
export const CLAUDE_CODE_CLIENT_APP = `vataha/${pkg.version}`;

/**
 * The adapter hands Claude Code a session's MCP servers and settings over stdin, which needs
 * Claude Code 2.1.328; an older `claude` named in CLAUDE_CODE_EXECUTABLE fails every session.
 */
export const CLAUDE_CODE_MIN_VERSION = "2.1.328";

/** Variables with which Claude Code bills an API key instead of the user's plan. */
const API_KEY_VARIABLES = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"] as const;

/** Whether `version` (as `claude --version` prints it) is at least `floor`; false when unknown. */
function atLeast(version: string | null, floor: string): boolean {
  const have = version
    ?.match(/(\d+)\.(\d+)\.(\d+)/)
    ?.slice(1)
    .map(Number);
  const need = floor.split(".").map(Number);
  if (!have) return false;
  for (let i = 0; i < 3; i++) {
    const diff = (have[i] ?? 0) - (need[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return true;
}

/**
 * The launch line for the detected `claude`: the user's own when it is new enough for the
 * adapter, else the Claude Code that comes with the adapter (same sign-in, its own version).
 */
export function claudeCodeLaunch(
  launch: EngineDefinition["launch"],
  version: string | null,
): EngineDefinition["launch"] {
  if (!launch.env?.CLAUDE_CODE_EXECUTABLE || atLeast(version, CLAUDE_CODE_MIN_VERSION)) {
    return launch;
  }
  const { CLAUDE_CODE_EXECUTABLE: _, ...env } = launch.env;
  return { ...launch, env };
}

/**
 * The status with what the user should know: an API key that takes over the billing (Vataha
 * passes its environment on and never strips the key, which a user may rely on), and a `claude`
 * too old to be the one that runs.
 */
export function claudeCodeStatus(
  definition: EngineDefinition,
  status: EngineStatus,
  env: Record<string, string | undefined> = process.env,
): EngineStatus {
  if ((definition.account?.engineId ?? definition.id) !== CLAUDE_CODE_ID || !status.installed)
    return status;
  const seen = engineEnvironment(definition.launch, env);
  const keys = API_KEY_VARIABLES.filter((name) => (seen[name] ?? "").trim() !== "");
  const notices = [status.notice];
  if (keys.length > 0) {
    notices.push(
      keys.length === 1
        ? `${keys[0]} is set, so Claude Code bills that key at API rates instead of your Claude plan.`
        : `${keys.join(" and ")} are set, so Claude Code bills them at API rates instead of your Claude plan.`,
    );
  }
  if (
    definition.launch.env?.CLAUDE_CODE_EXECUTABLE &&
    !atLeast(status.version, CLAUDE_CODE_MIN_VERSION)
  ) {
    notices.push(
      `Your claude (${status.version ?? "version unknown"}) is older than the ${CLAUDE_CODE_MIN_VERSION} Vataha's Claude Code adapter needs, so sessions run the Claude Code that comes with the adapter, signed in as yours. Update claude to have them run your own.`,
    );
  }
  const notice = notices.filter((n): n is string => n !== null).join("\n");
  return { ...status, notice: notice === "" ? null : notice };
}
