import type * as React from "react";
import { cn } from "@/lib/utils";

type PageHeaderProps = {
  title: React.ReactNode;
  /** The page's one primary action. Everything else belongs in a menu. */
  action?: React.ReactNode;
  className?: string;
};

/** Top of the content panel: the title on the left, one primary action on the right. */
export function PageHeader({ title, action, className }: PageHeaderProps) {
  return (
    <header
      className={cn(
        "flex h-14 shrink-0 items-center justify-between gap-4 border-b border-border px-6",
        className,
      )}
    >
      <h1 className="min-w-0 truncate text-title">{title}</h1>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </header>
  );
}

/** The rounded content panel the sidebar sits beside: surface, radius 12, a 1 px border. */
export function InsetPanel({ className, ...props }: React.ComponentProps<"main">) {
  return (
    <main
      className={cn(
        "flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface",
        className,
      )}
      {...props}
    />
  );
}

type PropertyRowProps = {
  label: React.ReactNode;
  children: React.ReactNode;
  className?: string;
};

/** A 32 px inspector row: a muted label on the left, the value on the right. */
export function PropertyRow({ label, children, className }: PropertyRowProps) {
  return (
    <div className={cn("flex min-h-8 items-center gap-3 text-ui", className)}>
      <div className="w-28 shrink-0 text-muted-foreground">{label}</div>
      <div className="flex min-w-0 flex-1 items-center gap-1.5 truncate">{children}</div>
    </div>
  );
}
