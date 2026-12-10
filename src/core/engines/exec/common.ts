import type { ToolContent } from "@shared/contracts";
import type { ToolEvent } from "../acp-session";

/** Windows caps a whole command line at 32,767 characters (CreateProcess). */
export const WINDOWS_COMMAND_LINE_MAX = 32_767;
/** Linux caps one argument at 128 KiB (MAX_ARG_STRLEN); macOS allows more in total. */
export const POSIX_ARGUMENT_MAX_BYTES = 131_072;
/** Tool output kept per call; CLIs report whole command outputs. */
const TOOL_OUTPUT_MAX = 50_000;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const str = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

export const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** An error as a CLI reports it: a string, or an object with `message`. */
export function errorText(value: unknown): string | null {
  if (typeof value === "string") return str(value.trim());
  if (isRecord(value)) return str(value.message) ?? str(value.error) ?? null;
  return null;
}

export function textContent(text: string): ToolContent[] {
  const kept =
    text.length > TOOL_OUTPUT_MAX ? `${text.slice(0, TOOL_OUTPUT_MAX)}\n[… output cut]` : text;
  return kept === "" ? [] : [{ type: "content", content: { type: "text", text: kept } }];
}

/** A tool's output, whatever shape the CLI gave it. */
export function outputText(value: unknown): string {
  if (value === undefined || value === null) return "";
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

/** The ACP tool kind a CLI tool name suggests. */
export function toolKindFor(name: string): NonNullable<ToolEvent["toolKind"]> {
  const n = name.toLowerCase();
  if (/shell|command|exec|bash|terminal|run/.test(n)) return "execute";
  if (/write|edit|replace|patch|create|file_change/.test(n)) return "edit";
  if (/delete|remove/.test(n)) return "delete";
  if (/grep|glob|search|find|list|ls/.test(n)) return "search";
  if (/read|view|cat|open/.test(n)) return "read";
  if (/fetch|web|url|http/.test(n)) return "fetch";
  return "other";
}

/** cmd.exe, which runs `.cmd`/`.bat` shims (npm installs), stops at 8,191 characters. */
export const WINDOWS_SHIM_COMMAND_LINE_MAX = 8_191;

/**
 * The variable that carries server `i`'s value `j` (a header, an environment variable) to a
 * CLI, never under its real name. Codex drops names containing TOKEN from the environment of
 * the commands its agent runs (its default `shell_environment_policy` excludes).
 */
export const hiddenVar = (i: number, j: number) => `VATAHA_MCP_TOKEN_${i}_${j}`;

/** Length of an argument once quoted the way Windows command lines need. */
const quotedLength = (arg: string) => arg.length + 3 + (arg.match(/["\\]/g)?.length ?? 0);

/**
 * What cmd.exe may read as its own syntax in a `.cmd` shim's arguments: line breaks end the
 * command, `%` and `!` expand variables even inside quotes, brackets close a `( … %* )` block,
 * and the rest chain or redirect commands once a `"` in an argument has flipped cmd's quoting.
 * A `"` alone is harmless with none of these on the line (Codex options carry it every turn).
 */
const CMD_SYNTAX = /[%!^&|<>()\r\n]/;

/** Whether cmd.exe could read part of `arg` as its own syntax (see CMD_SYNTAX). */
export const cmdWouldRead = (arg: string) => CMD_SYNTAX.test(arg);

/** Whether `binary` is a Windows script that runs through cmd.exe (an npm `.cmd` shim). */
export const isCmdShim = (binary: string) => /\.(cmd|bat)$/i.test(binary);

/**
 * Why the command line cannot run, or null when it can. `prompt` is the message when it rides
 * on the command line (null when it goes on stdin). Never truncates or rewrites: the caller
 * refuses the turn instead.
 */
export function commandLineProblem(
  argv: readonly string[],
  prompt: string | null,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const nul = argv.find((arg) => arg.includes("\0"));
  if (nul !== undefined) {
    return nul === prompt
      ? "The message contains a NUL character, which a command line cannot carry. Remove it and send the message again."
      : "This engine's command line would contain a NUL character, which a command line cannot carry. Check the engine's and its connections' settings.";
  }
  if (platform === "win32") {
    const shim = isCmdShim(argv[0] ?? "");
    const unsafe = shim ? argv.slice(1).find(cmdWouldRead) : undefined;
    if (unsafe !== undefined) {
      const what = unsafe === prompt ? "the message" : "its options";
      return `This engine is installed as a Windows .cmd script, and cmd.exe would read parts of ${what} as commands (line breaks, % ! ^ & | < > and brackets). Switch the engine to its ACP driver in Settings → Engines, or install the engine's own .exe.`;
    }
    const max = shim ? WINDOWS_SHIM_COMMAND_LINE_MAX : WINDOWS_COMMAND_LINE_MAX;
    const length = argv.reduce((sum, arg) => sum + quotedLength(arg), 0);
    if (length <= max) return null;
    return `The message is too long for this engine on Windows: its command line would be ${length} characters, over the ${max} Windows allows. Shorten the message or attach the text as a file.`;
  }
  if (prompt === null) return null;
  const bytes = Buffer.byteLength(prompt, "utf8");
  if (bytes <= POSIX_ARGUMENT_MAX_BYTES) return null;
  return `The message is too long for this engine: ${bytes} bytes, over the ${POSIX_ARGUMENT_MAX_BYTES} one command-line argument can hold. Shorten the message or attach the text as a file.`;
}
