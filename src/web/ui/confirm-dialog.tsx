import type * as React from "react";
import { useState } from "react";
import { describeFailure, type Failure } from "@/lib/failure";
import { type GuardedAction, useGuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { FailureMessage } from "@/ui/failure";

type ConfirmDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  /** What happens and what does not, in plain sentences. */
  children: React.ReactNode;
  /** The button's words, e.g. "Remove project". */
  confirmLabel: string;
  /** Does the thing; the dialog closes when it resolves and shows the error when it throws. */
  onConfirm: () => Promise<void>;
  /** A known refusal or preview refresh can disable confirmation while it stays visible. */
  disabled?: boolean;
  /**
   * For a dialog whose action removed the row that opened it: `useKeepFocus`'s restore,
   * which puts focus back in the list. True when it moved focus.
   */
  onFocusLost?: () => boolean;
  /** Share with other actions that write the same object. */
  actionGuard?: GuardedAction;
};

/** Asks before a destructive action; the core's refusal is shown under the button, not in a toast. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  children,
  confirmLabel,
  onConfirm,
  disabled = false,
  onFocusLost,
  actionGuard,
}: ConfirmDialogProps) {
  const localGuard = useGuardedAction();
  const guard = actionGuard ?? localGuard;
  const { busy } = guard;
  const [error, setError] = useState<Failure | null>(null);

  const change = (next: boolean) => {
    if (guard.isRunning()) return;
    if (!next) setError(null);
    onOpenChange(next);
  };

  const confirm = () => {
    if (disabled) return;
    return guard.run(
      async () => {
        setError(null);
        await onConfirm();
        onOpenChange(false);
      },
      (failure) => {
        setError(describeFailure(failure));
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent
        role="alertdialog"
        onCloseAutoFocus={(event) => {
          if (onFocusLost?.()) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription asChild>
            <div className="grid gap-2">{children}</div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" size="lg" disabled={busy} onClick={() => change(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            size="lg"
            disabled={busy || disabled}
            onClick={() => void confirm()}
          >
            {busy ? "Working…" : confirmLabel}
          </Button>
        </DialogFooter>
        {/* The core's refusal, under the button that asked. */}
        {error && (
          <div
            role="alert"
            className="rounded-md bg-danger-tint px-3 py-2 text-ui text-danger-foreground"
          >
            <FailureMessage failure={error} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
