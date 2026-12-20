import type { Element, ElementContent } from "hast";
import type { Nodes, Root } from "mdast";
import { memo } from "react";
import ReactMarkdown, { type Components, defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";
import { CopyButton } from "@/ui/copy-button";
import { FileTile, isLocalFile, TaskImage } from "./TaskFiles";

/** The text of a hast node, for the copy button of a code block. */
function textOf(node: Element | ElementContent): string {
  if (node.type === "text") return node.value;
  if (node.type === "element") return node.children.map(textOf).join("");
  return "";
}

// A single line of words and punctuation cannot contain Markdown constructs or GFM links.
// Keep prose cheap when a page of old messages is mounted; everything else uses the parser.
const PLAIN_PROSE = /^[\p{L}][\p{L}\p{N} ,;:!?"'()-]*[.!?]?$/u;

function fileCount() {
  return (tree: Root) => {
    const definitions = new Map(
      tree.children.flatMap((node) =>
        node.type === "definition" ? [[node.identifier, node.url] as const] : [],
      ),
    );
    const paths = new Set<string>();
    function visit(node: Nodes) {
      const url =
        node.type === "image" || node.type === "link"
          ? node.url
          : node.type === "imageReference" || node.type === "linkReference"
            ? definitions.get(node.identifier)
            : undefined;
      if (url && isLocalFile(markdownUrl(url))) paths.add(markdownUrl(url));
      if ("children" in node) node.children.forEach(visit);
    }
    visit(tree);
    if (paths.size)
      tree.children.push({
        type: "paragraph",
        data: { hProperties: { className: ["text-meta", "text-muted-foreground"] } },
        children: [{ type: "text", value: `${paths.size} ${paths.size === 1 ? "file" : "files"}` }],
      });
  };
}

function markdownUrl(url: string): string {
  if (!isLocalFile(url)) return defaultUrlTransform(url);
  if (url.startsWith("file:")) return url;
  try {
    const decoded = decodeURIComponent(url);
    return isLocalFile(decoded) ? decoded : defaultUrlTransform(decoded);
  } catch {
    return url;
  }
}

const COMPONENTS: Components = {
  p: ({ node: _, ...props }) => <p {...props} />,
  a: ({ node: _, href, children, ...props }) =>
    href && isLocalFile(href) ? (
      <FileTile path={href} />
    ) : (
      <a
        {...props}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-foreground underline decoration-muted-foreground underline-offset-2 hover:decoration-foreground"
      >
        {children}
      </a>
    ),
  img: ({ alt, src }) =>
    typeof src === "string" ? <TaskImage key={src} src={src} alt={alt ?? ""} /> : null,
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
  if (!className && PLAIN_PROSE.test(text)) {
    return <p className="text-body break-words">{text}</p>;
  }
  return (
    <div className={cn("flex flex-col gap-3 text-body break-words", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, fileCount]}
        components={COMPONENTS}
        urlTransform={markdownUrl}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
