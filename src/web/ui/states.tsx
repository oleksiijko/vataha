import type * as React from "react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/ui/skeleton";

type EmptyStateProps = {
  /** The DESIGN.md headline for the screen, e.g. "No tasks yet". */
  headline: string;
  /** At most one sentence. */
  description?: string;
  /** Up to two ways in: doing it by hand and describing it in words. */
  actions?: readonly [React.ReactNode] | readonly [React.ReactNode, React.ReactNode];
  /** A mark or glyph above the headline. */
  visual?: React.ReactNode;
  className?: string;
};

/** An empty screen: a headline, at most one sentence, two ways in. Centred in its area. */
export function EmptyState({ headline, description, actions, visual, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-3 overflow-auto px-5 py-8 text-center [overflow-wrap:anywhere] md:px-6 md:py-12",
        className,
      )}
    >
      {visual && (
        <div className="mb-1 flex size-14 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-2">
          {visual}
        </div>
      )}
      <h2 className="text-display">{headline}</h2>
      {description && <p className="max-w-sm text-body text-muted-foreground">{description}</p>}
      {actions && (
        <div className="mt-2 flex flex-wrap items-center justify-center gap-2">{actions}</div>
      )}
    </div>
  );
}

type ErrorStateProps = {
  /** What happened, in the user's terms. */
  title: string;
  description?: string;
  /** The raw message from the core, under "Details". */
  details?: string;
  /** One action that helps, usually "Try again". */
  action?: React.ReactNode;
  className?: string;
};

/** A failed load: what happened, one action that helps, the raw message on request. */
export function ErrorState({ title, description, details, action, className }: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        "flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-2 overflow-auto px-5 py-8 text-center [overflow-wrap:anywhere]",
        className,
      )}
    >
      <h2 className="text-title-sm">{title}</h2>
      {description && <p className="max-w-sm text-ui text-muted-foreground">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
      {details && (
        <details className="mt-2 w-full max-w-md text-meta text-muted-foreground">
          <summary className="cursor-pointer select-none">Details</summary>
          <pre className="mt-2 rounded-md bg-surface-2 p-2 text-left font-mono text-mono whitespace-pre-wrap">
            {details}
          </pre>
        </details>
      )}
    </div>
  );
}

/** Widths cycle so the placeholder reads as real rows, not a grid. */
const WIDTHS = ["w-3/5", "w-2/5", "w-4/5", "w-1/2", "w-2/3", "w-1/3"];

type ListSkeletonProps = {
  rows?: number;
  /** Adds a 24 px leading tile, as in agent and task rows. */
  withLeading?: boolean;
  className?: string;
};

/** A first-load placeholder in the shape of a list of 32 px rows. */
export function ListSkeleton({ rows = 6, withLeading = true, className }: ListSkeletonProps) {
  return (
    <div role="status" aria-label="Loading" className={cn("flex flex-col gap-1", className)}>
      {WIDTHS.concat(WIDTHS)
        .slice(0, rows)
        .map((width, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static placeholder rows
          <div key={index} className="flex h-8 items-center gap-2.5 px-2">
            {withLeading && <Skeleton className="size-4 rounded-full" />}
            <Skeleton className={cn("h-3", width)} />
          </div>
        ))}
    </div>
  );
}
