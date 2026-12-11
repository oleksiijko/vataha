// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import { type RefObject, useEffect } from "react";

/** The closest screen owns Find; a menu or another dialog keeps its native keyboard. */
export function useFindShortcut(scope: RefObject<HTMLElement | null>, find: () => void) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mac = /Mac|iPhone|iPad/.test(navigator.platform);
      const modifier = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (event.defaultPrevented || !modifier || event.altKey || event.key.toLowerCase() !== "f")
        return;
      const screen = scope.current;
      if (!screen) return;
      const layers = document.querySelectorAll(
        '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
      );
      if (
        [...layers].some(
          (layer) => layer.getAttribute("data-state") !== "closed" && !layer.contains(screen),
        )
      )
        return;
      event.preventDefault();
      find();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [scope, find]);
}
