import type * as React from "react";
import { useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

/**
 * One line of text, cut with an ellipsis when it does not fit. Only when it is cut does
 * hovering it show the whole text in a tooltip.
 */
export function Truncated({ className, children, ...props }: React.ComponentProps<"span">) {
  const ref = useRef<HTMLSpanElement>(null);
  const [full, setFull] = useState<string | null>(null);
  return (
    <Tooltip
      open={full !== null}
      onOpenChange={(open) => {
        const el = ref.current;
        setFull(
          open && el && (el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight)
            ? el.textContent
            : null,
        );
      }}
    >
      <TooltipTrigger asChild>
        <span ref={ref} className={cn("block truncate", className)} {...props}>
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent>{full}</TooltipContent>
    </Tooltip>
  );
}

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
        "flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-2 md:gap-4 md:px-6",
        className,
      )}
    >
      <h1 className="min-w-0 text-title">
        <Truncated>{title}</Truncated>
      </h1>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </header>
  );
}

/** The rounded content panel the sidebar sits beside: surface, radius 12, a 1 px border. */
export function InsetPanel({ className, ...props }: React.ComponentProps<"main">) {
  return (
    <main
      className={cn(
        "flex min-w-0 flex-1 flex-col overflow-hidden border-t border-border bg-surface md:rounded-xl md:border",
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
  /** Keep complete values readable in review and confirmation surfaces. */
  wrap?: boolean;
};

/** A 32 px inspector row: a muted label on the left, the value on the right. */
export function PropertyRow({ label, children, className, wrap = false }: PropertyRowProps) {
  return (
    <div className={cn("flex min-h-8 items-center gap-3 text-ui", className)}>
      <div className="w-28 shrink-0 text-muted-foreground">{label}</div>
      <div
        className={cn(
          "min-w-0 flex-1",
          wrap
            ? "whitespace-normal [overflow-wrap:anywhere]"
            : "flex items-center gap-1.5 truncate",
        )}
      >
        {children}
      </div>
    </div>
  );
}
