import type { EngineDefinition } from "@shared/contracts";

// These change runtime code loading before the engine can enforce its own settings.
// They are never supported launch overrides, including for real or custom engines.
const RUNTIME_INJECTION =
  /^(BUN_OPTIONS|NODE_OPTIONS|NODE_PATH|LD_.*|DYLD_.*|PYTHONPATH|PYTHONHOME|PYTHONSTARTUP|RUBYOPT|RUBYLIB|PERL5OPT|PERL5LIB|PERLLIB|JAVA_TOOL_OPTIONS|JDK_JAVA_OPTIONS|_JAVA_OPTIONS|BASH_ENV|ENV)$/i;

/** The same account environment is used for detection, discovery and every launch. */
export function engineEnvironment(
  launch: Pick<EngineDefinition["launch"], "env" | "unsetEnv">,
  inherited: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const env = { ...inherited };
  const unset = new Set(launch.unsetEnv?.map((key) => key.toUpperCase()));
  const overrides = new Set(Object.keys(launch.env ?? {}).map((key) => key.toUpperCase()));
  for (const key of Object.keys(env)) {
    if (unset.has(key.toUpperCase()) || overrides.has(key.toUpperCase())) delete env[key];
  }
  for (const [key, value] of Object.entries(launch.env ?? {})) {
    if (!unset.has(key.toUpperCase())) env[key] = value;
  }
  // Last, after saved overrides: checking only the inherited environment is bypassable.
  for (const key of Object.keys(env)) {
    if (RUNTIME_INJECTION.test(key)) delete env[key];
  }
  return env;
}
