import type { CustomEngineInput, Engine } from "@shared/contracts";
import { findHiddenChar, hiddenCharMessage } from "@shared/hidden-chars";
import { COMMAND_MAX, NAME_MAX } from "@shared/limits";

export type EngineForm = { name: string; command: string; args: string };
export type EngineField = keyof EngineForm;
export type EngineErrors = Partial<Record<EngineField, string>>;

/** Ids the core refuses even when no engine has them (`FAKE_ENGINE_ID` in registry.ts). */
const RESERVED_IDS = new Set(["fake"]);

/**
 * The id an engine gets from its name, which may be any text. The id keeps the name's
 * Latin letters and digits ("My Agent 2" → "my-agent-2"); when none are left ("Ватага") or
 * the id is reserved, it is "engine-" and a hash of the name, so the same name always makes
 * the same id and adding it twice is a clash rather than a second engine.
 */
export function engineIdFromName(name: string): string {
  const latin = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  if (latin !== "" && !RESERVED_IDS.has(latin)) return latin;
  // FNV-1a over the trimmed name.
  let hash = 0x811c9dc5;
  for (const char of name.trim()) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `engine-${hash.toString(36)}`;
}

/** The name error for the core's 409: which engine already has the id this name makes. */
export function engineClashError(id: string, engines: readonly Engine[]): string {
  const other = engines.find((engine) => engine.id === id);
  return other
    ? `This name clashes with the engine “${other.label}”. Pick another name.`
    : "An engine with this name already exists. Pick another name.";
}

const argList = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** The first argument the core's `command` check refuses, as "Argument N: …", or null. */
function hiddenInArgs(args: readonly string[]): string | null {
  for (const [index, arg] of args.entries()) {
    const hit = findHiddenChar(arg, "command");
    if (hit) return `Argument ${index + 1}: ${hiddenCharMessage(hit)}`;
  }
  return null;
}

/**
 * For a custom engine saved before arguments were checked: the argument today's check
 * would refuse, named, or null. The engine still loads; its card says what to fix.
 */
export function argsWarning(engine: Engine): string | null {
  return engine.builtin ? null : hiddenInArgs(engine.launch.args);
}

/** The rules of `customEngineInputSchema`, checked before sending. */
export function validateEngineForm(form: EngineForm): EngineErrors {
  const errors: EngineErrors = {};
  const name = form.name.trim();
  if (name === "") errors.name = "Give the engine a name.";
  else if (name.length > NAME_MAX) errors.name = `Use at most ${NAME_MAX} characters.`;

  const command = form.command.trim();
  if (command === "") errors.command = "Enter the program that starts the engine.";
  else if (/[\r\n]/.test(command)) errors.command = "Use one line.";
  else if (command.length > COMMAND_MAX) errors.command = "This command is too long.";

  const args = argList(form.args);
  const argsError =
    args.length > 50
      ? "Use at most 50 arguments."
      : args.some((arg) => arg.length > COMMAND_MAX)
        ? "An argument is too long."
        : hiddenInArgs(args);
  if (argsError) errors.args = argsError;
  return errors;
}

export function toCustomEngine(form: EngineForm): CustomEngineInput {
  const label = form.name.trim();
  return {
    id: engineIdFromName(label),
    label,
    command: form.command.trim(),
    args: argList(form.args),
    env: {},
  };
}

/** Which field a path in the core's 400 message is about; the id comes from the name. */
export function engineFieldOf(path: string): EngineField | null {
  if (path === "id" || path === "label") return "name";
  if (path === "command") return "command";
  if (path.startsWith("args")) return "args";
  return null;
}
