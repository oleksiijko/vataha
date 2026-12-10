import type * as React from "react";
import { cn } from "@/lib/utils";
import { CopyButton } from "@/ui/copy-button";
import { splitCommands } from "./engine-status";

type SectionHeaderProps = {
  title: string;
  description: string;
  /** A `Hint` for the section's one unfamiliar word. */
  help?: React.ReactNode;
  /** The section's one primary action. */
  action?: React.ReactNode;
  id?: string;
};

/** A section's heading, its one-line description and its one action. */
export function SectionHeader({ title, description, help, action, id }: SectionHeaderProps) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="grid min-w-0 gap-0.5">
        <div className="flex items-center gap-1.5">
          <h2 id={id} className="text-title-sm">
            {title}
          </h2>
          {help}
        </div>
        <p className="text-ui text-muted-foreground">{description}</p>
      </div>
      {action}
    </div>
  );
}

type SettingRowProps = {
  label: React.ReactNode;
  /** One line under the label. */
  description?: React.ReactNode;
  /** The control, on the right. */
  children: React.ReactNode;
  /** A line under the row for a problem with this setting. */
  below?: React.ReactNode;
  className?: string;
};

/** A 56 px settings row: name and one-line description on the left, the control on the right. */
export function SettingRow({ label, description, children, below, className }: SettingRowProps) {
  return (
    <div className={cn("border-b border-border py-3 last:border-b-0", className)}>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="grid min-w-48 flex-1 gap-0.5">
          <div className="flex items-center gap-1.5 font-medium text-ui">{label}</div>
          {description && <div className="text-meta text-muted-foreground">{description}</div>}
        </div>
        <div className="flex min-w-0 shrink-0 items-center gap-2">{children}</div>
      </div>
      {below && <div className="mt-2">{below}</div>}
    </div>
  );
}

/** Rows grouped in one bordered block. */
export function SettingGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div className={cn("rounded-lg border border-border bg-surface px-4", className)} {...props} />
  );
}

/** A core hint or notice: prose, with each `command` as code that can be copied. */
export function CommandText({ text, className }: { text: string; className?: string }) {
  return (
    <p className={cn("min-w-0 break-words text-ui leading-6", className)}>
      {splitCommands(text).map((part, index) =>
        part.kind === "text" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed string
          <span key={index}>{part.value}</span>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed string
          <span key={index} className="inline-flex max-w-full items-center align-middle">
            <code
              title={part.value}
              className="truncate rounded-sm border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-mono text-foreground"
            >
              {part.value}
            </code>
            <CopyButton text={part.value} label={`Copy “${part.value}”`} className="size-6" />
          </span>
        ),
      )}
    </p>
  );
}

type CalloutProps = React.ComponentProps<"div"> & { tone: "neutral" | "warning" | "danger" };

/** A tinted box for something the user should know or fix, in the status language of DESIGN.md. */
export function Callout({ tone, children, className, ...props }: CalloutProps) {
  return (
    <div
      className={cn(
        "grid gap-1 rounded-md px-3 py-2 text-ui",
        tone === "neutral" && "bg-surface-2 text-foreground",
        tone === "warning" && "bg-warning-tint text-warning-foreground",
        tone === "danger" && "bg-danger-tint text-danger-foreground",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
