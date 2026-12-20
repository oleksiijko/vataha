import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/ui/dialog";
import { Hint } from "@/ui/help";
import { Kbd } from "@/ui/kbd";
import { ALL_NAV, MOD, navShortcut, SHORTCUTS } from "./nav";

/** True while the user is typing, so single-key shortcuts stay out of the way. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}

/** The key was pressed inside a dialog, menu or popover: that layer owns the keyboard. */
export const insideLayer = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest(
    '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]',
  ) !== null;

type GlobalShortcutHandlers = {
  togglePalette: () => void;
  toggleSidebar: () => void;
  showShortcuts: () => void;
  newTask: () => void;
};

/**
 * ⌘K palette, ⌘\ sidebar, ? shortcut list, and "G then a letter" to go to a screen.
 * Escape is left to the layers themselves (Radix closes the topmost and returns focus).
 */
export function useGlobalShortcuts({
  togglePalette,
  toggleSidebar,
  showShortcuts,
  newTask,
}: GlobalShortcutHandlers): void {
  const navigate = useNavigate();
  const pendingG = useRef<number | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        togglePalette();
        return;
      }
      if (mod && event.key === "\\") {
        event.preventDefault();
        toggleSidebar();
        return;
      }
      if (mod || event.altKey || isTyping(event.target) || insideLayer(event.target)) return;

      if (pendingG.current !== null) {
        window.clearTimeout(pendingG.current);
        pendingG.current = null;
        const entry = ALL_NAV.find((nav) => nav.key === event.key.toLowerCase());
        if (entry) {
          event.preventDefault();
          navigate(entry.to);
        }
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        showShortcuts();
      } else if (event.key.toLowerCase() === "n" && !event.shiftKey) {
        event.preventDefault();
        newTask();
      } else if (event.key.toLowerCase() === "g") {
        pendingG.current = window.setTimeout(() => {
          pendingG.current = null;
        }, 1000);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate, togglePalette, toggleSidebar, showShortcuts, newTask]);
}

const GENERAL: readonly [string, string][] = [
  ["Command palette", SHORTCUTS.palette],
  ["New task", SHORTCUTS.newTask],
  ["Collapse or expand the sidebar", SHORTCUTS.sidebar],
  ["Keyboard shortcuts", SHORTCUTS.help],
  ["Find in the board or task", `${MOD}F`],
  ["Close the topmost layer", "Esc"],
];

/** On a focused board card. */
const BOARD: readonly [string, string][] = [
  ["Open the task", "Enter"],
  ["Card actions", "Shift F10 or ."],
  ["Move between cards", "Arrows"],
  ["Delete the task", "Del"],
];

/** The list `?` opens. */
export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-sm"
        // Nothing here to act on first: focus the dialog itself, not the Hint button.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            Keyboard shortcuts
            <Hint label="About shortcuts">
              Single-key shortcuts pause while you type or use a dialog. Task shortcuts apply in a
              task; numbered options apply to its current request.
            </Hint>
          </DialogTitle>
          <DialogDescription className="sr-only">
            General, navigation, board and task shortcuts.
          </DialogDescription>
        </DialogHeader>
        <ShortcutList title="General" rows={GENERAL} />
        <ShortcutList title="Board" rows={BOARD} />
        <ShortcutList
          title="Task"
          rows={[
            ["Show or hide task details", SHORTCUTS.inspector],
            ["Write a message", SHORTCUTS.compose],
            ["Stop the agent", SHORTCUTS.stop],
            ["Send a message or answer", "Enter"],
            ["New line in a message", "Shift Enter"],
            ["Choose a request option (outside fields)", "1–9"],
          ]}
        />
        <ShortcutList
          title="Go to"
          rows={ALL_NAV.map((entry) => [entry.label, navShortcut(entry)] as [string, string])}
        />
      </DialogContent>
    </Dialog>
  );
}

function ShortcutList({ title, rows }: { title: string; rows: readonly [string, string][] }) {
  return (
    <section className="flex flex-col">
      <h3 className="pb-1 text-label text-muted-foreground">{title}</h3>
      <dl>
        {rows.map(([label, keys]) => (
          <div key={label} className="flex min-h-8 items-center justify-between gap-4 py-1 text-ui">
            <dt>{label}</dt>
            <dd className="shrink-0">
              <Kbd>{keys}</Kbd>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
