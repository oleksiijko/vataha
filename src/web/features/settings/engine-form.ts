import type { CustomEngineInput } from "@shared/contracts";
import { COMMAND_MAX, NAME_MAX } from "@shared/limits";

export type EngineForm = { name: string; command: string; args: string };
export type EngineField = keyof EngineForm;
export type EngineErrors = Partial<Record<EngineField, string>>;

/** An engine's id, from its name: "My Agent 2" → "my-agent-2". Empty when nothing is left. */
export function engineIdFromName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

const argList = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** The rules of `customEngineInputSchema`, checked before sending. */
export function validateEngineForm(form: EngineForm): EngineErrors {
  const errors: EngineErrors = {};
  const name = form.name.trim();
  if (name === "") errors.name = "Give the engine a name.";
  else if (name.length > NAME_MAX) errors.name = `Use at most ${NAME_MAX} characters.`;
  else if (engineIdFromName(name) === "") errors.name = "Use at least one letter or digit.";

  const command = form.command.trim();
  if (command === "") errors.command = "Enter the program that starts the engine.";
  else if (/[\r\n]/.test(command)) errors.command = "Use one line.";
  else if (command.length > COMMAND_MAX) errors.command = "This command is too long.";

  const args = argList(form.args);
  if (args.length > 50) errors.args = "Use at most 50 arguments.";
  else if (args.some((arg) => arg.length > COMMAND_MAX)) errors.args = "An argument is too long.";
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
