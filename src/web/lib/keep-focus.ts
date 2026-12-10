import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

const rowsIn = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>("[data-focus-row]")];

/** The row itself when it takes focus, else its first control. */
function focusTarget(row: HTMLElement): HTMLElement | null {
  return row.matches(FOCUSABLE) ? row : row.querySelector<HTMLElement>(FOCUSABLE);
}

/**
 * Keeps a keyboard user's place in a list whose rows leave (answered, archived, deleted) or
 * move (marked done). Rows carry `data-focus-row="<key>"`. When the row that held focus is
 * gone and focus fell to the page, it lands on the same row if it only moved, else on the
 * row now in its place, else the one before it, else the page heading. `container` must
 * stay mounted while the list comes and goes, and the hook must sit in a component that
 * renders on every change of the list.
 *
 * Returns `restore`, for a dialog closing after its row went: there is nothing to return to.
 * It answers whether it moved focus.
 */
export function useKeepFocus(container: RefObject<HTMLElement | null>): () => boolean {
  const last = useRef<{ key: string; index: number; row: HTMLElement } | null>(null);

  useEffect(() => {
    const root = container.current;
    if (!root) return;
    const remember = (event: FocusEvent) => {
      const row =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("[data-focus-row]")
          : null;
      const key = row?.dataset.focusRow;
      if (row && key) last.current = { key, index: rowsIn(root).indexOf(row), row };
    };
    root.addEventListener("focusin", remember);
    return () => root.removeEventListener("focusin", remember);
  }, [container]);

  const restore = useCallback(() => {
    const root = container.current;
    const place = last.current;
    if (!root || !place || place.row.isConnected) return false;
    last.current = null;
    const rows = rowsIn(root);
    const row =
      rows.find((candidate) => candidate.dataset.focusRow === place.key) ??
      rows[place.index] ??
      rows[place.index - 1];
    const target = row ? focusTarget(row) : root.querySelector<HTMLElement>("h1");
    if (!target) return false;
    if (target.tagName === "H1") target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest" });
    return true;
  }, [container]);

  // After every render: the focused row may have just left, dropping focus to the page.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) restore();
  });

  return restore;
}
