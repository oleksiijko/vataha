// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { EngineAccount, EngineDefinition } from "@shared/contracts";
import { HttpError } from "../http/server";
import { samePath } from "../platform/paths";
import { resolveExecutable } from "../platform/process";
import { engineEnvironment } from "./environment";
import type { BuiltinEngine } from "./registry";

const ACCOUNT_CREDENTIALS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "CURSOR_API_KEY",
  "XAI_API_KEY",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GOOGLE_GENAI_USE_GCA",
];

/** Never reuse a missing, redirected or shared credential root. */
export function validateAccountDirectory(account: EngineAccount, otherDirectories: string[]): void {
  try {
    const root = lstatSync(account.directory);
    if (
      root.isDirectory() &&
      !root.isSymbolicLink() &&
      !samePath(account.directory, homedir()) &&
      !otherDirectories.some((directory) => samePath(account.directory, directory))
    )
      return;
  } catch {
    // Missing or unreadable roots are account failures, not a request to recreate them.
  }
  throw new HttpError(
    409,
    `Account "${account.name}" has an unavailable or shared configuration folder. Restore its private folder as a real directory, or choose another account in Settings → Engines.`,
  );
}

/** Dedicated overrides preserve the CLI's intended credential-store behavior. */
export function accountEnvironment(kind: string, directory: string): Record<string, string> {
  if (kind === "claude-code") return { CLAUDE_CONFIG_DIR: directory };
  if (kind === "gemini") return { GEMINI_CLI_HOME: directory };
  return {
    HOME: directory,
    USERPROFILE: directory,
    XDG_CONFIG_HOME: join(directory, ".config"),
    XDG_DATA_HOME: join(directory, ".local", "share"),
    XDG_CACHE_HOME: join(directory, ".cache"),
    APPDATA: join(directory, "AppData", "Roaming"),
    LOCALAPPDATA: join(directory, "AppData", "Local"),
    ...(kind === "codex" ? { CODEX_HOME: join(directory, ".codex") } : {}),
  };
}

/** An account keeps the base engine's protocol and capabilities, with its own binary/env. */
export function accountEntry(
  base: BuiltinEngine,
  id: string,
  account: EngineAccount,
): BuiltinEngine {
  const definition = base.definition;
  const env = accountEnvironment(account.engineId, account.directory);
  const command = account.command ?? definition.requires;
  const launch = {
    ...definition.launch,
    ...(definition.launch.command === definition.requires ? { command } : {}),
    env: {
      ...definition.launch.env,
      ...env,
      ...(account.engineId === "claude-code"
        ? {
            CLAUDE_CODE_EXECUTABLE:
              resolveExecutable(command, engineEnvironment({ env })) ?? command,
          }
        : {}),
    },
    unsetEnv: ACCOUNT_CREDENTIALS,
  };
  return {
    ...base,
    definition: {
      ...definition,
      id,
      label: `${definition.label} · ${account.name}`,
      builtin: false,
      account,
      requires: command,
      launch,
      exec: definition.exec
        ? {
            ...definition.exec,
            command,
            env: { ...definition.exec.env, ...env },
            unsetEnv: ACCOUNT_CREDENTIALS,
          }
        : null,
    },
  };
}

const LOGIN_ARGS: Record<string, string[]> = {
  "claude-code": ["auth", "login"],
  codex: ["login"],
  gemini: [],
  cursor: ["login"],
  antigravity: ["login"],
};

/** Copyable instructions only; Vataha never runs a login or installer itself. */
export function engineSetup(definition: EngineDefinition, platform = process.platform) {
  const kind = definition.account?.engineId ?? definition.id;
  const args = LOGIN_ARGS[kind];
  const shell = platform === "win32" ? ("powershell" as const) : ("posix" as const);
  if (!args) return { loginCommand: null, shell };
  const quote = (word: string) =>
    shell === "powershell"
      ? `'${word.replaceAll("'", "''")}'`
      : `'${word.replaceAll("'", `'"'"'`)}'`;
  const command = [definition.requires, ...args].map(quote).join(" ");
  if (!definition.account)
    return { loginCommand: shell === "powershell" ? `& ${command}` : command, shell };
  const env = accountEnvironment(kind, definition.account.directory);
  if (shell === "powershell") {
    const clear = ACCOUNT_CREDENTIALS.map((key) => `$env:${key}=$null`);
    const set = Object.entries(env).map(([key, value]) => `$env:${key}=${quote(value)}`);
    // A child PowerShell keeps these overrides out of the user's current terminal session.
    return {
      loginCommand: `powershell.exe -NoProfile -Command ${quote([...clear, ...set, `& ${command}`].join("; "))}`,
      shell,
    };
  }
  const clear = ACCOUNT_CREDENTIALS.map((key) => `-u ${key}`).join(" ");
  const set = Object.entries(env)
    .map(([key, value]) => `${key}=${quote(value)}`)
    .join(" ");
  return { loginCommand: `env ${clear} ${set} ${command}`, shell };
}
