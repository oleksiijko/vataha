import type { PublicConnection } from "@shared/contracts";
import { useState } from "react";
import { ApiError, api } from "@/lib/api";
import { useEngines } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { sortErrors } from "@/lib/form-errors";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { Field, fieldControlProps } from "@/ui/field";
import { Hint } from "@/ui/help";
import { Input } from "@/ui/input";
import { Segmented } from "@/ui/segmented";
import { Textarea } from "@/ui/textarea";
import {
  type ConnectionErrors,
  type ConnectionForm,
  connectionFieldOf,
  emptyConnectionForm,
  formFromConnection,
  hasErrors,
  type Transport,
  toConnectionPatch,
  toNewConnection,
  validateConnectionForm,
} from "./connection-form";
import { connectionAudience } from "./engine-status";
import { SecretsEditor } from "./SecretsEditor";

export const TRANSPORT_LABEL: Record<Transport, string> = {
  stdio: "Command",
  http: "Web address",
};

/** "https://mcp.example.com/…" → "https://mcp.example.com". */
export function originOf(url: string): string {
  return URL.canParse(url) ? new URL(url).origin : url;
}

type ConnectionDialogProps = {
  /** The connection being edited; null adds a new one. */
  connection: PublicConnection | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (connection: PublicConnection) => void;
  /** The connection being edited is gone (404): the dialog closes and the list is read again. */
  onRemovedElsewhere: () => void;
};

/** Mount with a `key` per connection so the form starts from what is saved. */
export function ConnectionDialog({
  connection,
  open,
  onOpenChange,
  onSaved,
  onRemovedElsewhere,
}: ConnectionDialogProps) {
  const editing = connection !== null;
  const audience = connectionAudience(useEngines().data ?? []);
  const [base] = useState<ConnectionForm>(() =>
    connection ? formFromConnection(connection) : emptyConnectionForm(),
  );
  const [form, setForm] = useState(base);
  const [discarding, setDiscarding] = useState(false);
  const dirty = JSON.stringify(form) !== JSON.stringify(base);
  const [errors, setErrors] = useState<ConnectionErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = <K extends keyof ConnectionForm>(field: K, value: ConnectionForm[K]) => {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  };

  const close = (next: boolean) => {
    if (busy) return;
    if (!next && dirty) {
      setDiscarding(true);
      return;
    }
    if (!next) {
      setErrors({});
      setFormError(null);
    }
    onOpenChange(next);
  };

  const submit = async () => {
    const found = validateConnectionForm(form, editing);
    setErrors(found);
    setFormError(null);
    if (hasErrors(found)) return;
    setBusy(true);
    try {
      let saved: PublicConnection | null = null;
      if (!connection) {
        saved = await api.connections.create(toNewConnection(form));
      } else {
        const patch = toConnectionPatch(form, connection);
        saved = patch ? await api.connections.update(connection.id, patch) : connection;
      }
      onSaved(saved);
      setBusy(false);
      // Reopening starts from what was saved, with no secret value left in the form.
      setForm(connection ? formFromConnection(saved) : emptyConnectionForm());
      onOpenChange(false);
    } catch (error) {
      setBusy(false);
      if (error instanceof ApiError && error.status === 409) {
        setErrors({ name: "A connection with this name already exists. Pick another name." });
        return;
      }
      if (connection && error instanceof ApiError && error.status === 404) {
        onOpenChange(false);
        onRemovedElsewhere();
        return;
      }
      const sorted = sortErrors(describeFailure(error).message, connectionFieldOf);
      setErrors(sorted.fields);
      setFormError(sorted.form);
    }
  };

  const stdio = form.transport === "stdio";
  const savedUrl = connection?.transport === "http" ? originOf(connection.config.url) : null;

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit ${connection.name}` : "Add connection"}</DialogTitle>
          <DialogDescription>
            A connection gives your agents extra tools from an MCP server.
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <fieldset disabled={busy} className="grid max-h-[60vh] gap-4 overflow-y-auto px-px">
            <Field id="connection-name" label="Name" error={errors.name}>
              <Input
                {...fieldControlProps("connection-name", errors.name)}
                value={form.name}
                onChange={(event) => set("name", event.target.value)}
                placeholder="For example, GitHub"
                autoComplete="off"
              />
            </Field>

            <div className="grid gap-1.5">
              <div className="flex items-center gap-1.5">
                <span id="connection-transport" className="font-medium text-ui">
                  How Vataha reaches it
                </span>
                <Hint label="About how a connection is reached">
                  A command starts the server on this computer, like npx or a script. A web address
                  points at a server that is already running.
                </Hint>
              </div>
              {editing ? (
                <p className="text-ui">
                  {TRANSPORT_LABEL[form.transport]}
                  <span className="text-muted-foreground">
                    {" "}
                    — to change this, remove the connection and add it again.
                  </span>
                </p>
              ) : (
                <Segmented
                  label="How Vataha reaches it"
                  className="justify-self-start"
                  options={[
                    { value: "stdio", label: TRANSPORT_LABEL.stdio },
                    { value: "http", label: TRANSPORT_LABEL.http },
                  ]}
                  value={form.transport}
                  onValueChange={(transport) => {
                    setForm((current) => ({ ...current, transport, secrets: [] }));
                    setErrors({});
                  }}
                />
              )}
            </div>

            {stdio ? (
              <>
                <Field
                  id="connection-command"
                  label="Command"
                  hint="The program that starts the server, as you'd type it in a terminal."
                  error={errors.command}
                >
                  <Input
                    {...fieldControlProps("connection-command", errors.command, true)}
                    value={form.command}
                    onChange={(event) => set("command", event.target.value)}
                    placeholder="npx"
                    className="font-mono text-mono"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </Field>
                <Field
                  id="connection-args"
                  label="Arguments"
                  labelNote="Optional"
                  hint="One per line. Don't put secrets here; use environment variables."
                  error={errors.args}
                >
                  <Textarea
                    {...fieldControlProps("connection-args", errors.args, true)}
                    value={form.args}
                    onChange={(event) => set("args", event.target.value)}
                    className="font-mono text-mono"
                    spellCheck={false}
                  />
                </Field>
              </>
            ) : (
              <Field
                id="connection-url"
                label="Address"
                hint={
                  savedUrl
                    ? `Saved: ${savedUrl}. Leave empty to keep it; the full address is never shown.`
                    : "The server's address, starting with https://."
                }
                error={errors.url}
              >
                <Input
                  {...fieldControlProps("connection-url", errors.url, true)}
                  type="url"
                  value={form.url}
                  onChange={(event) => set("url", event.target.value)}
                  placeholder={savedUrl ? "New address" : "https://"}
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
            )}

            <SecretsEditor
              label={stdio ? "Environment variables" : "Headers"}
              noun={stdio ? "variable" : "header"}
              rows={form.secrets}
              onChange={(secrets) => set("secrets", secrets)}
              errors={errors.rows}
              error={errors.secrets}
            />

            <div className="grid gap-1">
              <div className="flex items-center gap-1.5 font-medium text-ui">
                Agents
                <Hint label="About which agents get a connection">
                  Every agent whose engine can use connections gets every connection that is on.
                  This version can't limit a connection to some agents.
                </Hint>
              </div>
              <p className="text-ui text-muted-foreground">{audience}</p>
            </div>
          </fieldset>
          {formError && (
            <p role="alert" className="text-ui text-danger-foreground">
              Not saved: {formError}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={busy}
              onClick={() => close(false)}
            >
              Cancel
            </Button>
            <Button type="submit" size="lg" disabled={busy}>
              {busy ? "Saving…" : editing ? "Save" : "Add connection"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        title="Discard connection changes?"
        confirmLabel="Discard changes"
        onConfirm={async () => {
          setForm(base);
          setErrors({});
          setFormError(null);
          setDiscarding(false);
          onOpenChange(false);
        }}
      >
        <p>Your unsaved connection settings will be lost.</p>
      </ConfirmDialog>
    </Dialog>
  );
}
