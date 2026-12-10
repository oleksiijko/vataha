import { memo } from "react";
import { cn } from "@/lib/utils";
import type { DiffRow } from "./diff";

const ROW_TONE = {
  added: "bg-success-tint",
  removed: "bg-danger-tint",
  context: "",
} as const;

const SIGN = { added: "+", removed: "−", context: " " } as const;
const SIGN_TONE = {
  added: "text-success-foreground",
  removed: "text-danger-foreground",
  context: "text-muted-foreground",
} as const;

/** Above this many rows only the first part is drawn; the rest is one line saying so. */
const MAX_ROWS = 2_000;

/**
 * A readable diff: line numbers, a +/− gutter with words for screen readers, wrapped long
 * lines. Colour is a tint behind the line, never the text itself.
 */
export const DiffView = memo(function DiffView({
  rows,
  label,
  className,
}: {
  rows: readonly DiffRow[];
  /** What the diff is of, for screen readers, e.g. "Changes to src/api.ts". */
  label: string;
  className?: string;
}) {
  const shown = rows.length > MAX_ROWS ? rows.slice(0, MAX_ROWS) : rows;
  return (
    <figure className={cn("overflow-x-auto font-mono text-mono", className)}>
      <figcaption className="sr-only">{label}</figcaption>
      <div className="min-w-fit">
        {shown.map((row, index) => {
          if (row.kind === "hunk") {
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional and never reorder
              <div key={index} className="flex bg-surface-2 text-muted-foreground">
                <span className="w-full px-3 py-0.5">{hunkLabel(row.text)}</span>
              </div>
            );
          }
          if (row.kind === "note") {
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional and never reorder
              <div key={index} className="flex text-muted-foreground">
                <span className="px-3 py-0.5 italic">{row.text}</span>
              </div>
            );
          }
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional and never reorder
            <div key={index} className={cn("flex", ROW_TONE[row.kind])}>
              <span className="w-10 shrink-0 pr-2 text-right text-muted-foreground select-none">
                {row.oldLine ?? ""}
              </span>
              <span className="w-10 shrink-0 pr-2 text-right text-muted-foreground select-none">
                {row.newLine ?? ""}
              </span>
              <span className={cn("w-4 shrink-0 select-none", SIGN_TONE[row.kind])}>
                <span aria-hidden>{SIGN[row.kind]}</span>
                <span className="sr-only">
                  {row.kind === "added" ? "added" : row.kind === "removed" ? "removed" : ""}
                </span>
              </span>
              <span className="pr-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
                {row.text === "" ? " " : row.text}
              </span>
            </div>
          );
        })}
        {rows.length > shown.length && (
          <div className="flex text-muted-foreground">
            <span className="px-3 py-1">{rows.length - shown.length} more lines not shown</span>
          </div>
        )}
      </div>
    </figure>
  );
});

/** "@@ -10,6 +10,8 @@ function x()" → "Line 10 · function x()". */
function hunkLabel(text: string): string {
  const match = /^@@ -\d*(?:,\d+)? \+(\d*)(?:,\d+)? @@\s*(.*)$/.exec(text);
  if (!match) return "…";
  const [, line, context] = match;
  const where = line ? `Line ${line}` : "…";
  return context ? `${where} · ${context}` : where;
}
