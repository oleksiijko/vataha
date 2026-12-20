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
export const MAX_DIFF_ROWS = 2_000;

/**
 * A readable diff: line numbers, a +/− gutter with words for screen readers, horizontally scrolling long
 * lines. Colour is a tint behind the line, never the text itself.
 */
export const DiffView = memo(function DiffView({
  rows,
  label,
  className,
  selected,
  onSelectLine,
}: {
  rows: readonly DiffRow[];
  /** What the diff is of, for screen readers, e.g. "Changes to src/api.ts". */
  label: string;
  className?: string;
  selected?: ReadonlySet<number>;
  onSelectLine?: (index: number, extend: boolean) => void;
}) {
  const shown = rows.length > MAX_DIFF_ROWS ? rows.slice(0, MAX_DIFF_ROWS) : rows;
  return (
    <figure className={cn("min-w-0 max-w-full overflow-x-auto font-mono text-mono", className)}>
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
          const Row = onSelectLine ? "button" : "div";
          return (
            <Row
              // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional and never reorder
              key={index}
              type={onSelectLine ? "button" : undefined}
              aria-label={
                onSelectLine ? `Select ${row.kind} line ${row.newLine ?? row.oldLine}` : undefined
              }
              aria-pressed={onSelectLine ? (selected?.has(index) ?? false) : undefined}
              onClick={onSelectLine ? (event) => onSelectLine(index, event.shiftKey) : undefined}
              className={cn(
                "flex w-full min-w-max text-left",
                ROW_TONE[row.kind],
                onSelectLine &&
                  "hover:brightness-95 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                selected?.has(index) && "bg-accent font-medium",
              )}
            >
              {onSelectLine && (
                <span aria-hidden className="w-8 shrink-0 text-center">
                  {selected?.has(index) ? "✓" : "+"}
                </span>
              )}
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
              <span className="pr-3 whitespace-pre">{row.text === "" ? " " : row.text}</span>
            </Row>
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
