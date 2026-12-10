import type { LucideIcon } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";

/** An action of the screen on show, listed in the palette under the screen's heading. */
export type PageCommand = {
  id: string;
  label: string;
  /** The palette group, e.g. "This task". */
  group: string;
  icon?: LucideIcon;
  /** Shown next to the label; the screen handles the key itself. */
  shortcut?: string;
  run: () => void;
};

let registered: readonly PageCommand[] = [];
const listeners = new Set<() => void>();

function publish(next: readonly PageCommand[]) {
  registered = next;
  for (const listener of listeners) listener();
}

/** Lists `commands` in the palette while the calling screen is mounted. */
export function usePageCommands(commands: readonly PageCommand[]): void {
  useEffect(() => {
    publish([...registered, ...commands]);
    return () => publish(registered.filter((command) => !commands.includes(command)));
  }, [commands]);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The commands every mounted screen registered, for the palette. */
export function useRegisteredPageCommands(): readonly PageCommand[] {
  return useSyncExternalStore(
    subscribe,
    () => registered,
    () => registered,
  );
}
