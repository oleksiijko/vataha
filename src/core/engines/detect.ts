import {
  claudeAuthStatusSchema,
  type EngineDefinition,
  type EngineStatus,
} from "@shared/contracts";
import { OWN_PROCESS_GROUP, resolveExecutable, runFor, stopProcessTree } from "../platform/process";
import { engineEnvironment } from "./environment";

export const VERSION_TIMEOUT_MS = 5_000;
const OUTPUT_CAP = 4_096;

/**
 * Whether an engine can run here: its `requires` binary is on PATH (or is an executable
 * path), its launch command resolves, and its version command answers in time.
 */
export async function detectEngine(
  definition: EngineDefinition,
  versionArgs: readonly string[],
  options: { timeoutMs?: number; now?: () => number; runAuthStatus?: typeof runFor } = {},
): Promise<EngineStatus> {
  const now = options.now ?? Date.now;
  const status = (installed: boolean, version: string | null, problem: string | null) => ({
    installed,
    version,
    problem,
    loggedIn: null,
    notice: null,
    checkedAt: now(),
  });

  const env = engineEnvironment(definition.launch);
  const binary = resolveExecutable(definition.requires, env);
  if (!binary) return status(false, null, `"${definition.requires}" was not found on PATH`);
  if (!resolveExecutable(definition.launch.command, env)) {
    return status(false, null, `Cannot find the launch command "${definition.launch.command}"`);
  }

  const timeoutMs = options.timeoutMs ?? VERSION_TIMEOUT_MS;
  const shown = [definition.requires, ...versionArgs].join(" ");
  let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
  try {
    proc = Bun.spawn([binary, ...versionArgs], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env,
      // A CLI that relaunches itself is stopped whole on timeout.
      detached: OWN_PROCESS_GROUP,
    });
  } catch (error) {
    return status(false, null, `\`${shown}\` could not start: ${messageOf(error)}`);
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stopProcessTree(proc, 0).catch((error: unknown) => {
      console.error(`[engines] stopping \`${shown}\` failed:`, error);
    });
  }, timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (timedOut) {
      return status(true, null, `\`${shown}\` did not answer within ${timeoutMs / 1000} s`);
    }
    if (code !== 0) {
      const detail = lastLines(stderr || stdout);
      return status(
        true,
        null,
        `\`${shown}\` exited with code ${code}${detail ? `: ${detail}` : ""}`,
      );
    }
    const version = firstLine(stdout) ?? firstLine(stderr);
    if ((definition.account?.engineId ?? definition.id) === "claude-code") {
      const auth = await (options.runAuthStatus ?? runFor)(
        [binary, "auth", "status"],
        env,
        timeoutMs,
      );
      if (auth) {
        try {
          const parsed = claudeAuthStatusSchema.safeParse(JSON.parse(auth.out));
          if (parsed.success && (auth.code === 0 || parsed.data.authMethod === "none"))
            return { ...status(true, version, null), loggedIn: parsed.data.authMethod !== "none" };
        } catch {
          // Older CLIs can print help instead of JSON. Do not mistake that for signed out.
        }
      }
      return {
        ...status(true, version, null),
        notice: "Sign-in could not be checked. Use the sign-in command, then check again.",
      };
    }
    return status(true, version, null);
  } finally {
    clearTimeout(timer);
  }
}

function firstLine(text: string): string | null {
  const line = text
    .slice(0, OUTPUT_CAP)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== "");
  return line ? line.slice(0, 120) : null;
}

function lastLines(text: string): string {
  return text.trim().split(/\r?\n/).slice(-3).join(" ").slice(-300);
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
