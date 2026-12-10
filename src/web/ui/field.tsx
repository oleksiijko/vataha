import type * as React from "react";
import { cn } from "@/lib/utils";

type FieldProps = {
  /** The control's id; the label points at it. */
  id: string;
  label: React.ReactNode;
  /** Shown after the label in muted text, e.g. for optional fields. */
  labelNote?: string;
  /** One line under the control. Replaced by `error` while there is one. */
  hint?: React.ReactNode;
  error?: string;
  children: React.ReactNode;
  className?: string;
};

/**
 * A form row: label, control, then one line — the error when there is one, otherwise the
 * hint. Spread `fieldControlProps(id, error, hint)` onto the control so it is described.
 */
export function Field({ id, label, labelNote, hint, error, children, className }: FieldProps) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={id} className="w-fit font-medium text-ui">
        {label}
        {labelNote && <span className="font-normal text-muted-foreground"> · {labelNote}</span>}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-meta text-danger-foreground">
          {error}
        </p>
      ) : (
        hint && (
          <p id={`${id}-hint`} className="text-meta text-muted-foreground">
            {hint}
          </p>
        )
      )}
    </div>
  );
}

/** The accessible wiring of a control inside `Field`. */
export function fieldControlProps(id: string, error?: string, hint?: React.ReactNode) {
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return { id, "aria-invalid": error ? true : undefined, "aria-describedby": describedBy };
}
