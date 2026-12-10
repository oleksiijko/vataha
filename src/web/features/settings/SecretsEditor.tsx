import { PlusIcon, Trash2Icon } from "lucide-react";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { IconButton } from "@/ui/icon-button";
import { Input } from "@/ui/input";
import { Truncated } from "@/ui/layout";
import { newSecretRow, type SecretErrors, type SecretRow } from "./connection-form";

type SecretsEditorProps = {
  /** "Environment variables" or "Headers". */
  label: string;
  /** "variable" or "header", for button and field names. */
  noun: string;
  rows: SecretRow[];
  onChange: (rows: SecretRow[]) => void;
  errors?: SecretErrors | undefined;
  /** A message about the whole list, from the core. */
  error?: string | undefined;
};

/**
 * Write-only secrets: a saved value is never shown, only that it is set. It can be kept,
 * replaced with a new value or removed; new rows take a name and a value.
 */
export function SecretsEditor({ label, noun, rows, onChange, errors, error }: SecretsEditorProps) {
  const update = (rowId: string, patch: Partial<SecretRow>) =>
    onChange(rows.map((row) => (row.rowId === rowId ? { ...row, ...patch } : row)));
  const groupId = `secrets-${noun}`;

  return (
    <fieldset className="grid gap-2" aria-describedby={`${groupId}-description`}>
      <legend className="mb-1.5 font-medium text-ui">{label}</legend>
      <p id={`${groupId}-description`} className="-mt-1 text-meta text-muted-foreground">
        Values are stored on this computer and never shown again. Optional.
      </p>
      {rows.length > 0 && (
        <ul className="grid gap-2">
          {rows.map((row, index) => {
            const rowErrors = errors?.[row.rowId];
            const nameId = `${groupId}-${index}-name`;
            const valueId = `${groupId}-${index}-value`;
            const errorId = `${groupId}-${index}-error`;
            const describedBy = rowErrors ? errorId : undefined;
            return (
              <li key={row.rowId} className="grid gap-1" data-testid="secret-row">
                <div className="flex items-center gap-2">
                  {row.stored ? (
                    <code className="min-w-0 flex-1 font-mono text-mono">
                      <Truncated>{row.name}</Truncated>
                    </code>
                  ) : (
                    <Input
                      id={nameId}
                      aria-label={`${noun} name`}
                      aria-invalid={rowErrors?.name ? true : undefined}
                      aria-describedby={describedBy}
                      placeholder="Name"
                      value={row.name}
                      onChange={(event) => update(row.rowId, { name: event.target.value })}
                      className="min-w-0 flex-1 font-mono text-mono"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  )}
                  {row.stored && row.action === "keep" && (
                    <>
                      <Badge variant="success">Set</Badge>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => update(row.rowId, { action: "replace", value: "" })}
                      >
                        Replace
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => update(row.rowId, { action: "remove" })}
                      >
                        Remove
                      </Button>
                    </>
                  )}
                  {row.stored && row.action === "remove" && (
                    <>
                      <span className="text-meta text-muted-foreground">Removed when you save</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => update(row.rowId, { action: "keep" })}
                      >
                        Undo
                      </Button>
                    </>
                  )}
                  {row.action === "replace" && (
                    <Input
                      id={valueId}
                      type="password"
                      aria-label={`${row.stored ? "New value" : "Value"} for ${row.name || `the ${noun}`}`}
                      aria-invalid={rowErrors?.value ? true : undefined}
                      aria-describedby={describedBy}
                      placeholder={row.stored ? "New value" : "Value"}
                      value={row.value}
                      onChange={(event) => update(row.rowId, { value: event.target.value })}
                      className="min-w-0 flex-1"
                      autoComplete="new-password"
                    />
                  )}
                  {row.stored && row.action === "replace" ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => update(row.rowId, { action: "keep", value: "" })}
                    >
                      Keep saved
                    </Button>
                  ) : (
                    !row.stored && (
                      <IconButton
                        label={`Remove this ${noun}`}
                        size="icon-sm"
                        onClick={() => onChange(rows.filter((r) => r.rowId !== row.rowId))}
                      >
                        <Trash2Icon />
                      </IconButton>
                    )
                  )}
                </div>
                {(rowErrors?.name || rowErrors?.value) && (
                  <p id={errorId} role="alert" className="text-meta text-danger-foreground">
                    {[rowErrors.name, rowErrors.value].filter(Boolean).join(" ")}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {error && (
        <p role="alert" className="text-meta text-danger-foreground">
          {error}
        </p>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="justify-self-start"
        onClick={() => onChange([...rows, newSecretRow()])}
      >
        <PlusIcon />
        Add {noun}
      </Button>
    </fieldset>
  );
}
