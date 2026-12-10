import type { Element, ElementContent } from "hast";
import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";
import { CopyButton } from "@/ui/copy-button";

/** The text of a hast node, for the copy button of a code block. */
function textOf(node: Element | ElementContent): string {
  if (node.type === "text") return node.value;
  if (node.type === "element") return node.children.map(textOf).join("");
  return "";
}

const COMPONENTS: Components = {
  p: ({ node: _, ...props }) => <p {...props} />,
  a: ({ node: _, ...props }) => (
    <a
      {...props}
      target="_blank"
      rel="noopener noreferrer"
      className="text-foreground underline decoration-muted-foreground underline-offset-2 hover:decoration-foreground"
    />
  ),
  // Remote images are blocked by the content policy; show where the image points instead.
  img: ({ alt, src }) => (
    <span className="text-muted-foreground">
      [image{alt ? `: ${alt}` : ""}
      {typeof src === "string" && src !== "" ? ` — ${src}` : ""}]
    </span>
  ),
  pre: ({ node, children }) => {
    const code = node?.children[0];
    const language =
      code?.type === "element" && Array.isArray(code.properties.className)
        ? String(
            code.properties.className.find((c) => String(c).startsWith("language-")) ?? "",
          ).replace("language-", "")
        : "";
    return (
      <div className="relative overflow-hidden rounded-lg border border-border bg-surface-2">
        <div className="flex h-8 items-center justify-between border-b border-border pr-1 pl-3">
          <span className="text-meta text-muted-foreground">{language || "code"}</span>
          <CopyButton text={node ? textOf(node).replace(/\n$/, "") : ""} label="Copy code" />
        </div>
        <pre className="overflow-x-auto p-3 font-mono text-mono">{children}</pre>
      </div>
    );
  },
  code: ({ node: _, className, ...props }) => (
    <code
      {...props}
      className={cn(
        // Inline code; inside a block the `pre` above sets the look.
        "rounded-sm bg-surface-2 px-1 py-px font-mono text-[0.92em] [pre_&]:bg-transparent [pre_&]:p-0 [pre_&]:text-mono",
        className,
      )}
    />
  ),
  ul: ({ node: _, ...props }) => <ul {...props} className="ml-5 list-disc space-y-1" />,
  ol: ({ node: _, ...props }) => <ol {...props} className="ml-5 list-decimal space-y-1" />,
  h1: ({ node: _, ...props }) => <h3 {...props} className="text-title-sm" />,
  h2: ({ node: _, ...props }) => <h3 {...props} className="text-title-sm" />,
  h3: ({ node: _, ...props }) => <h4 {...props} className="font-semibold" />,
  h4: ({ node: _, ...props }) => <h5 {...props} className="font-semibold" />,
  blockquote: ({ node: _, ...props }) => (
    <blockquote {...props} className="border-l-2 border-border pl-3 text-muted-foreground" />
  ),
  hr: () => <hr className="border-border" />,
  table: ({ node: _, ...props }) => (
    <div className="overflow-x-auto">
      <table {...props} className="w-full border-collapse text-ui" />
    </div>
  ),
  th: ({ node: _, ...props }) => (
    <th {...props} className="border-b border-border px-2 py-1 text-left font-medium" />
  ),
  td: ({ node: _, ...props }) => <td {...props} className="border-b border-border px-2 py-1" />,
};

/**
 * The agent's prose as Markdown (GitHub flavour). Raw HTML is never rendered: react-markdown
 * shows it as text, and its URL filter drops `javascript:` links.
 */
export const Markdown = memo(function Markdown({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-3 text-body break-words", className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  );
});

/** One line of plain text from the core or an engine, with its `code` spans set as code. */
export function CodeSpans({ text }: { text: string }) {
  return text.split(/`([^`\n]+)`/).map((part, index) =>
    index % 2 === 1 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one string never reorder
      <code key={index} className="rounded-sm bg-surface-2 px-1 font-mono text-mono">
        {part}
      </code>
    ) : (
      part
    ),
  );
}
