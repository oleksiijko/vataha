import { CopyButton } from "@/ui/copy-button";
import { Truncated } from "@/ui/layout";

/** `text` split on backtick spans: odd parts are code. An unpaired backtick stays as text. */
export function codeSpans(text: string): string[] {
  return text.split(/`([^`\n]+)`/);
}

/**
 * Text from the core with its backtick spans (commands, file names) shown as inline code:
 * the one implementation for any such text (checks lines, engine hints and notices, chat
 * notices). With `copy`, each span is a command the user may run, so it gets a copy button
 * and, when cut off, its whole text on hover.
 */
export function InlineCode({ text, copy = false }: { text: string; copy?: boolean }) {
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
