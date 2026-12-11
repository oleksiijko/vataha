import { type Engine, newEngineAccountSchema } from "@shared/contracts";
import { REVISION_CONFLICT } from "@shared/revision";
import { useId, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { applyLocally } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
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
import { FailureMessage } from "@/ui/failure";
import { CommandField, Field, fieldControlProps } from "@/ui/field";
import { Hint } from "@/ui/help";
import { Input } from "@/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";

export function AccountDialog({
  engines,
  engine,
  onClose,
  onSaved,
}: {
  engines: Engine[];
  engine?: Engine;
  onClose: () => void;
  onSaved: (engine: Engine) => void;
}) {
  const id = useId();
  const action = useGuardedAction();
  const [engineId, setEngineId] = useState(
    engine?.account?.engineId ?? engines.find((entry) => !entry.account)?.id ?? "",
  );
  const [name, setName] = useState(engine?.account?.name ?? "");
  const [command, setCommand] = useState(engine?.account?.command ?? "");
  const [revision, setRevision] = useState(engine?.revision ?? 1);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [conflict, setConflict] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [latest, setLatest] = useState<Engine | null>(null);
  const base = engines.find((entry) => entry.id === engineId);
  const failed = (error: unknown) => {
    setFailure(describeFailure(error));
    setConflict(
      error instanceof ApiError && error.status === 409 && error.message === REVISION_CONFLICT,
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !action.isRunning()) onClose();
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{engine ? "Edit account" : "Add account"}</DialogTitle>
          <DialogDescription>
            {engine ? engine.label : "A separate sign-in for an engine you use."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const input = newEngineAccountSchema.safeParse({
              engineId,
              name,
              command: command.trim() || null,
            });
            if (!input.success) {
              setFailure({
                message: input.error.issues[0]?.message ?? "Check the account details.",
                details: null,
              });
              return;
            }
            void action.run(async () => {
              setFailure(null);
              const saved = engine
                ? await api.engines.updateAccount(engine.id, {
                    name: input.data.name,
                    command: input.data.command,
                    expectedRevision: revision,
                  })
                : await api.engines.addAccount(input.data);
              applyLocally({ t: "engine.updated", engine: saved });
              onSaved(saved);
            }, failed);
          }}
        >
          <fieldset disabled={action.busy} className="grid gap-4">
            {!engine && (
              <Field id={`${id}-engine`} label="Engine">
                <Select value={engineId} onValueChange={setEngineId}>
                  <SelectTrigger id={`${id}-engine`} className="w-full">
                    <SelectValue placeholder="Choose engine" />
                  </SelectTrigger>
                  <SelectContent>
                    {engines
                      .filter((entry) => !entry.account)
                      .map((entry) => (
                        <SelectItem key={entry.id} value={entry.id}>
                          {entry.label}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </Field>
            )}
            <Field id={`${id}-name`} label="Account name">
              <Input
                {...fieldControlProps(`${id}-name`)}
                autoFocus
                autoComplete="off"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Work"
                maxLength={80}
              />
            </Field>
            <div className="flex items-center gap-1.5 text-ui">
              <span>Separate configuration folder</span>
              <Hint label="About account isolation">
                Vataha creates a private folder for this account and gives you its sign-in command.
                It does not copy your existing credentials. Engines still share your computer's
                permissions, and may read project or managed settings.
              </Hint>
            </div>
            <details className="text-ui">
              <summary className="w-fit cursor-pointer text-muted-foreground">
                Installation options
              </summary>
              <div className="mt-3">
                <CommandField
                  id={`${id}-command`}
                  label="Executable"
                  labelNote="optional"
                  value={command}
                  onChange={setCommand}
                  placeholder={base?.requires ?? "Full path to the engine"}
                  hint="Leave empty to use the installed engine. Enter a path without arguments."
                />
              </div>
            </details>
          </fieldset>
          {failure && (
            <div role="alert" className="grid gap-2 text-ui text-danger-foreground">
              <FailureMessage failure={failure} />
              {conflict && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={action.busy}
                  onClick={() =>
                    void action.run(async () => {
                      const list = await api.engines.list();
                      const current = list.find((entry) => entry.id === engine?.id);
                      if (!current)
                        throw new Error(
                          "This account was removed. Close this dialog and reload Engines.",
                        );
                      applyLocally({ t: "engine.updated", engine: current });
                      setRevision(current.revision);
                      setLatest(current);
                      setConflict(false);
                      setFailure(null);
                    }, failed)
                  }
                >
                  Reload latest · keep my draft
                </Button>
              )}
            </div>
          )}
          {latest && (
            <div role="status" className="text-meta text-muted-foreground">
              Latest saved: {latest.account?.name} · {latest.account?.command ?? "Installed engine"}
              . Your draft is still here; review it before saving.
            </div>
          )}
          <DialogFooter>
            {engine && (
              <Button
                type="button"
                variant="ghost"
                className="mr-auto text-danger-foreground"
                disabled={action.busy}
                onClick={() => setConfirming(true)}
              >
                Remove account…
              </Button>
            )}
            <Button type="button" variant="outline" disabled={action.busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={action.busy || conflict || !engineId}>
              {action.busy ? "Saving…" : engine ? "Save changes" : "Add account"}
            </Button>
          </DialogFooter>
        </form>
        {engine && (
          <ConfirmDialog
            open={confirming}
            onOpenChange={setConfirming}
            actionGuard={action}
            title={`Remove ${engine.account?.name}?`}
            confirmLabel="Remove account"
            onConfirm={async () => {
              await api.engines.removeAccount(engine.id, revision);
              applyLocally({ t: "engine.removed", engineId: engine.id });
              onClose();
            }}
          >
            <p>
              Accounts used by an Agent or a saved Session cannot be removed. Its configuration
              folder stays on disk.
            </p>
          </ConfirmDialog>
        )}
      </DialogContent>
    </Dialog>
  );
}
