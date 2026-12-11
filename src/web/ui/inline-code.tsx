import { CopyButton } from "@/ui/copy-button";
import { Truncated } from "@/ui/layout";

/**
 * `text` split on code spans: odd parts are code. As in Markdown, a span opens on a run of
 * backticks and closes on the next run of the same length, within the line; one space on
 * each side is padding. A run that never closes stays as text.
 */
export function codeSpans(text: string): string[] {
  const parts: string[] = [];
  let plain = "";
  let at = 0;
  while (at < text.length) {
    const open = text.indexOf("`", at);
    if (open === -1) break;
    const fence = /^`+/.exec(text.slice(open))?.[0] ?? "`";
    const close = closingRun(text, open + fence.length, fence.length);
    if (close === -1) {
      plain += text.slice(at, open + fence.length);
      at = open + fence.length;
      continue;
    }
    let code = text.slice(open + fence.length, close);
    if (code.length > 1 && code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "") {
      code = code.slice(1, -1);
    }
    parts.push(plain + text.slice(at, open), code);
    plain = "";
    at = close + fence.length;
  }
  parts.push(plain + text.slice(at));
  return parts;
}

/** Where a run of exactly `length` backticks starts at or after `from` on the same line, or -1. */
function closingRun(text: string, from: number, length: number): number {
  const runs = /`+|\n/g;
  runs.lastIndex = from;
  for (let match = runs.exec(text); match; match = runs.exec(text)) {
    if (match[0] === "\n") return -1;
    if (match[0].length === length) return match.index;
  }
  return -1;
}

/**
 * Text from the core with its backtick spans (commands, file names) shown as inline code:
 * the one implementation for any such text (checks lines, engine hints and notices, chat
 * notices). With `copy`, each span is a command the user may run, so it gets a copy button
 * and, when cut off, its whole text on hover.
 */
export function InlineCode({
  text,
  copy = false,
  literal = false,
}: {
  text: string;
  copy?: boolean;
  /** Executable values are data, never Markdown. Keep every character visible. */
  literal?: boolean;
}) {
  if (literal) {
    return (
      <span className="inline-flex max-w-full items-start align-middle">
        <code className="min-w-0 rounded-sm bg-surface-2 px-1 font-mono text-mono whitespace-pre-wrap break-all">
          {text}
        </code>
        {copy && <CopyButton text={text} label="Copy command" className="size-6 shrink-0" />}
      </span>
    );
  }
  return codeSpans(text).map((part, index) => {
    if (index % 2 === 0) return part;
    if (!copy) {
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed string
        <code key={index} className="rounded-sm bg-surface-2 px-1 font-mono text-mono">
          {part}
        </code>
      );
    }
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed string
      <span key={index} className="inline-flex max-w-full items-center align-middle">
        <code className="min-w-0 rounded-sm border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-mono text-foreground">
          <Truncated>{part}</Truncated>
        </code>
        <CopyButton text={part} label={`Copy “${part}”`} className="size-6" />
      </span>
    );
  });
}
