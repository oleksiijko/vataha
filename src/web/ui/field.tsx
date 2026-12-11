import type * as React from "react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { CopyButton } from "@/ui/copy-button";
import { Input } from "@/ui/input";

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

export const ONE_LINE_COMMAND = "Use one line — join the commands with &&";

/**
 * A line break inside the text: one at either end (a line copied from a terminal) is
 * harmless, and the input drops it as it pastes.
 */
const hasInnerLineBreak = (text: string) => /[\r\n]/.test(text.replace(/^[\r\n]+|[\r\n]+$/g, ""));

type CommandFieldProps = Omit<FieldProps, "children"> & {
  value: string;
  placeholder?: string;
} & (
    | { readOnly: true; onChange?: never }
    | { readOnly?: false; onChange: (value: string) => void }
  );

/**
 * An editable command (setup, check), or read-only instructions with a copy button.
 * It never joins what the user put in: a
 * browser input would silently join pasted lines into one, so a paste or drop with a line
 * break inside it is refused instead, and the field says how to write it on one line.
 */
export function CommandField({
  value,
  onChange,
  placeholder,
  error,
  readOnly,
  ...field
}: CommandFieldProps) {
  const [refused, setRefused] = useState(false);
  const shown = refused ? ONE_LINE_COMMAND : error;
  const refuse = (event: React.SyntheticEvent, text: string) => {
    if (readOnly) return;
    if (!hasInnerLineBreak(text)) return;
    event.preventDefault();
    setRefused(true);
  };
  return (
    <Field {...field} error={shown}>
      <div className="flex min-w-0 items-center gap-1">
        <Input
          {...fieldControlProps(field.id, shown, field.hint)}
          spellCheck={false}
          autoComplete="off"
          placeholder={placeholder}
          className="font-mono text-mono"
          value={value}
          readOnly={readOnly}
          onPaste={(event) => refuse(event, event.clipboardData.getData("text"))}
          onDrop={(event) => refuse(event, event.dataTransfer.getData("text"))}
          onChange={(event) => {
            setRefused(false);
            onChange?.(event.target.value);
          }}
        />
        {readOnly && (
          <CopyButton
            text={value}
            label={`Copy ${typeof field.label === "string" ? field.label.toLowerCase() : "command"}`}
          />
        )}
      </div>
    </Field>
  );
}
