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

/** Length of an argument once quoted the way Windows command lines need. */
const quotedLength = (arg: string) => arg.length + 3 + (arg.match(/["\\]/g)?.length ?? 0);

/**
 * Why a command line holding the prompt as an argument cannot run, or null when it can.
 * Never truncates: the caller refuses the turn instead. `argv` includes the prompt.
 */
export function argvPromptProblem(
  argv: readonly string[],
  prompt: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform === "win32") {
    const shim = /\.(cmd|bat)$/i.test(argv[0] ?? "");
    const max = shim ? WINDOWS_SHIM_COMMAND_LINE_MAX : WINDOWS_COMMAND_LINE_MAX;
    const length = argv.reduce((sum, arg) => sum + quotedLength(arg), 0);
    if (length <= max) return null;
    return `The message is too long for this engine on Windows: its command line would be ${length} characters, over the ${max} Windows allows. Shorten the message or attach the text as a file.`;
  }
  const bytes = Buffer.byteLength(prompt, "utf8");
  if (bytes <= POSIX_ARGUMENT_MAX_BYTES) return null;
  return `The message is too long for this engine: ${bytes} bytes, over the ${POSIX_ARGUMENT_MAX_BYTES} one command-line argument can hold. Shorten the message or attach the text as a file.`;
}
