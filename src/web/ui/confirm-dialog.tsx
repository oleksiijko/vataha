import type * as React from "react";
import { useState } from "react";
import { Button } from "@/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";

type ConfirmDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** What happens and what does not, in plain sentences. */
  children: React.ReactNode;
  /** The button's words, e.g. "Remove project". */
  confirmLabel: string;
  /** Why it can't be done right now: shown in the dialog, and the confirm button is off. */
  blockedReason?: string | null;
  /** Does the thing; the dialog closes when it resolves and shows the error when it throws. */
  onConfirm: () => Promise<void>;
};

/** Asks before a destructive action; a refusal is shown inside, not lost in a toast. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  children,
  confirmLabel,
  blockedReason,
  onConfirm,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = (next: boolean) => {
    if (busy) return;
    if (!next) setError(null);
    onOpenChange(next);
  };

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription asChild>
            <div className="grid gap-2">{children}</div>
          </DialogDescription>
        </DialogHeader>
        {blockedReason && (
          <p
            id="confirm-blocked"
            className="rounded-md bg-warning-tint px-3 py-2 text-ui text-warning-foreground"
          >
            {blockedReason}
          </p>
        )}
        {error && (
          <p
            role="alert"
            className="rounded-md bg-danger-tint px-3 py-2 text-ui text-danger-foreground"
          >
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" size="lg" disabled={busy} onClick={() => change(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            size="lg"
            disabled={busy || Boolean(blockedReason)}
            aria-describedby={blockedReason ? "confirm-blocked" : undefined}
            onClick={() => void confirm()}
          >
            {busy ? "Working…" : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
