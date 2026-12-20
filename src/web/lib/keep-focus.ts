import { type RefObject, useCallback, useEffect, useRef } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

const rowsIn = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>("[data-focus-row]")];

/** The row itself when it takes focus, else its first control. */
function focusTarget(row: HTMLElement): HTMLElement | null {
  return row.matches(FOCUSABLE) ? row : row.querySelector<HTMLElement>(FOCUSABLE);
}

const shown = (element: Element | null): element is HTMLElement =>
  element instanceof HTMLElement && element.isConnected && element.getClientRects().length > 0;

/**
 * Where focus goes when no row is left: the heading of the section the row was in, else
 * that section, else the page heading, else the list's container. Never the page body.
 */
function placeWithoutRows(root: HTMLElement, section: HTMLElement | null): HTMLElement {
  const heading = section?.querySelector("h2, h3") ?? null;
  if (shown(heading)) return heading;
  if (shown(section)) return section;
  const page = root.querySelector("h1") ?? document.querySelector("main h1");
  return shown(page) ? page : root;
}

/** Focuses `target`, making a row or heading focusable from script first. */
function land(target: HTMLElement): true {
  if (!target.matches(FOCUSABLE) && !target.hasAttribute("tabindex")) target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "nearest" });
  return true;
}

/**
 * Keeps a keyboard user's place in a list whose rows leave (answered, archived, deleted) or
 * move (marked done). Rows carry `data-focus-row="<key>"`. When the focused control is gone
 * and focus fell to the page, it lands on its row if the row stayed (its buttons went), on
 * the same row if it only moved, else on the row now in its place, else the one before it,
 * else the heading of the section it was in (`placeWithoutRows`). `container` must stay
 * mounted while the list comes and goes. For a portal that mounts later, pass its
 * element from a state callback ref so the observer follows each mount.
 *
 * Returns `restore`, for a dialog closing after its row went: there is nothing to return to.
 * It answers whether it moved focus.
 */
export function useKeepFocus(
  container: RefObject<HTMLElement | null> | HTMLElement | null,
): () => boolean {
  const last = useRef<{
    key: string;
    index: number;
    row: HTMLElement;
    focused: HTMLElement;
    section: HTMLElement | null;
  } | null>(null);

  const restore = useCallback(() => {
    const root = container && ("current" in container ? container.current : container);
    const place = last.current;
    // Still there: focus left it on purpose (a click elsewhere), nothing to restore.
    if (!root || !place || place.focused.isConnected) return false;
    if (place.row.isConnected) return land(place.row);
    last.current = null;
    const rows = rowsIn(root);
    const row =
      rows.find((candidate) => candidate.dataset.focusRow === place.key) ??
      rows[place.index] ??
      rows[place.index - 1];
    const target = row ? focusTarget(row) : placeWithoutRows(root, place.section);
    return target ? land(target) : false;
  }, [container]);

  useEffect(() => {
    const root = container && ("current" in container ? container.current : container);
    if (!root) return;
    const remember = (event: FocusEvent) => {
      const row =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("[data-focus-row]")
          : null;
      const key = row?.dataset.focusRow;
      if (row && key && event.target instanceof HTMLElement) {
        last.current = {
          key,
          index: rowsIn(root).indexOf(row),
          row,
          focused: event.target,
          section: row.closest<HTMLElement>("section"),
        };
      }
    };
    // Any change inside the list may have removed the focused control, dropping focus to the
    // page; rows re-render on their own (live items), so a render of the page is not enough.
    const changed = new MutationObserver(() => {
      const active = document.activeElement;
      if (active === null || active === document.body) restore();
    });
    root.addEventListener("focusin", remember);
    changed.observe(root, { childList: true, subtree: true });
    return () => {
      root.removeEventListener("focusin", remember);
      changed.disconnect();
    };
  }, [container, restore]);

  return restore;
}
