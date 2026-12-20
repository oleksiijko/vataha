import { useRef } from "react";

/**
 * Class strings shared by the floating layers, so every popover, menu and dialog looks and
 * moves the same (DESIGN.md: Elevation, Radii, Density, Motion).
 */

/** Level 1: popover, menu, hover card, select. Radius 12, border, small shadow, 120 ms. */
export const floatingSurface =
  "z-50 rounded-xl border border-border bg-popover text-ui text-popover-foreground shadow-popover outline-none duration-120 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-98 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-98";

/** Level 2: dialog and palette, over the backdrop. Fade and scale from 0.98 in 200 ms. */
export const dialogSurface =
  "fixed z-50 rounded-xl border border-border bg-popover text-ui text-popover-foreground shadow-dialog outline-none duration-200 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-98 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-98";

export const backdrop =
  "fixed inset-0 z-50 bg-backdrop duration-200 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0";

/** A 28 px menu row. Icons are muted 16 px; `data-variant=destructive` turns it danger. */
export const menuItem =
  "relative flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-ui outline-none select-none data-highlighted:bg-accent data-disabled:pointer-events-none data-disabled:opacity-50 data-[variant=destructive]:text-danger-foreground [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.5] [&_svg:not([class*='text-'])]:text-muted-foreground";

export const menuLabel = "px-2 pt-1.5 pb-1 text-label text-muted-foreground";
export const menuSeparator = "-mx-1 my-1 h-px bg-border";
export const menuShortcut = "ml-auto pl-4 text-meta text-muted-foreground";

/**
 * Focus return for dialogs opened without a Radix trigger (a shortcut, a menu item): Radix
 * only refocuses its own trigger, so note what had focus as the layer opens and go back
 * there on close. Spread the result onto the Radix Content.
 */
export function useReturnFocus(
  handlers: {
    onOpenAutoFocus?: (event: Event) => void;
    onCloseAutoFocus?: (event: Event) => void;
  } = {},
): { onOpenAutoFocus: (event: Event) => void; onCloseAutoFocus: (event: Event) => void } {
  const returnTo = useRef<HTMLElement | null>(null);
  return {
    // Runs before Radix moves focus in, so the active element is still the opener.
    onOpenAutoFocus: (event) => {
      const active = document.activeElement;
      // A dropdown item disappears after its exit animation. Radix labels the
      // menu with its trigger's id; return there after the dialog closes.
      const triggerId = active
        ?.closest('[data-slot="dropdown-menu-content"]')
        ?.getAttribute("aria-labelledby");
      const target = triggerId ? document.getElementById(triggerId) : active;
      returnTo.current = target instanceof HTMLElement && target !== document.body ? target : null;
      handlers.onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event) => {
      handlers.onCloseAutoFocus?.(event);
      const target = returnTo.current;
      returnTo.current = null;
      if (event.defaultPrevented || !target?.isConnected) return;
      event.preventDefault();
      // Radix defers this callback. Keep focus if the user has already moved
      // to another control after the closing layer was removed.
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        active !== document.body &&
        active.isConnected &&
        event.target instanceof HTMLElement &&
        !event.target.contains(active)
      )
        return;
      target.focus();
    },
  };
}
