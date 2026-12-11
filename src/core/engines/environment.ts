import type { EngineDefinition } from "@shared/contracts";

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
  return env;
}
