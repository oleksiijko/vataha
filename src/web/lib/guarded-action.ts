import { useCallback, useRef, useState } from "react";

/**
 * Share one instance across competing actions on an object (save/delete, approve/reject,
 * apply/undo). The ref blocks a second call before React renders the disabled control.
 * `run` keeps the lock through completion and error handling, then permits a retry.
 * Callers must supply an error handler that presents the failure to the user.
 */
export function useGuardedAction() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const isRunning = useCallback(() => running.current, []);
  const run = useCallback(
    async (
      action: () => Promise<unknown>,
      onError: (error: unknown) => void | Promise<void>,
    ): Promise<void> => {
      if (running.current) return;
      running.current = true;
      setBusy(true);
      try {
        await action();
      } catch (error) {
        await onError(error);
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [],
  );
  return { busy, isRunning, run };
}

export type GuardedAction = ReturnType<typeof useGuardedAction>;
