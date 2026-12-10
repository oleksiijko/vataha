/** `text` split on backtick spans: odd parts are code. An unpaired backtick stays as text. */
export function codeSpans(text: string): string[] {
  return text.split(/`([^`\n]+)`/);
}

/**
 * Text from the core with its backtick spans (commands, file names) shown as inline code.
 * The one implementation for any such text: the Inbox's checks line, Settings' install hints.
 */
export function InlineCode({ text }: { text: string }) {
  return codeSpans(text).map((part, index) =>
    index % 2 === 1 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed string
      <code key={index} className="rounded-sm bg-surface-2 px-1 font-mono text-mono">
        {part}
      </code>
    ) : (
      part
    ),
  );
}
