import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Outlet, useMatches } from "react-router";
import { useCurrentProject } from "@/lib/current-project";
import { useAdvisor } from "@/lib/data";
import { useFontShortcuts } from "@/lib/font-size";
import { InsetPanel } from "@/ui/layout";
import { useAttentionAlerts, useDocumentTitleCount } from "./attention";
import { CommandPalette } from "./command-palette";
import { openNewTask } from "./dialog-store";
import { AppDialogs } from "./dialogs";
import { ShortcutsDialog, useGlobalShortcuts } from "./shortcuts";
import { Sidebar } from "./sidebar";

/** Below this width the sidebar starts as the icon rail (DESIGN.md, Shell). */
const NARROW_QUERY = "(max-width: 1199px)";
const RAIL_KEY = "vataha.sidebar.rail";

function subscribeNarrow(listener: () => void) {
  const query = window.matchMedia(NARROW_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}
const isNarrow = () => window.matchMedia(NARROW_QUERY).matches;

function readRailPreference(): boolean {
  try {
    return localStorage.getItem(RAIL_KEY) === "1";
  } catch {
    return false;
  }
}

/** A route whose `handle` has `rail: true` (the flow editor and run view) shows the rail. */
function useRouteWantsRail(): boolean {
  return useMatches().some(
    (match) =>
      typeof match.handle === "object" &&
      match.handle !== null &&
      "rail" in match.handle &&
      match.handle.rail === true,
  );
}

/**
 * Rail or full sidebar. Wide windows follow the user's last choice (remembered). Narrow
 * windows and rail routes start as the rail; the toggle opens the sidebar there until the
 * window widens or the route changes.
 */
function useSidebarRail(): [boolean, () => void] {
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrow);
  const routeWantsRail = useRouteWantsRail();
  const [preferRail, setPreferRail] = useState(readRailPreference);
  const [openedAnyway, setOpenedAnyway] = useState(false);
  const forced = narrow || routeWantsRail;

  // Leaving the narrow/rail situation drops the temporary override.
  useEffect(() => {
    if (!forced) setOpenedAnyway(false);
  }, [forced]);
  // Also on the widening event itself: a window widened and narrowed again before React
  // renders never shows `forced` as false, and the override would outlive the wide moment.
  useEffect(() => {
    const query = window.matchMedia(NARROW_QUERY);
    const onChange = (event: MediaQueryListEvent) => {
      if (!event.matches) setOpenedAnyway(false);
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const rail = forced ? !openedAnyway : preferRail;
  const toggle = useCallback(() => {
    if (forced) {
      setOpenedAnyway((open) => !open);
      return;
    }
    setPreferRail((current) => {
      try {
        localStorage.setItem(RAIL_KEY, current ? "0" : "1");
      } catch {
        // Storage can be blocked; the choice then lasts until the page is closed.
      }
      return !current;
    });
  }, [forced]);
  return [rail, toggle];
}

/** The app frame: sidebar on the window background, the inset content panel, overlays. */
export function Shell() {
  useFontShortcuts();
  const [rail, toggleRail] = useSidebarRail();
  const project = useCurrentProject();
  const advisor = useAdvisor(project?.id, 7);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const togglePalette = useCallback(() => setPaletteOpen((open) => !open), []);
  const showShortcuts = useCallback(() => setShortcutsOpen(true), []);
  useGlobalShortcuts({
    togglePalette,
    toggleSidebar: toggleRail,
    showShortcuts,
    newTask: openNewTask,
  });
  useDocumentTitleCount();
  useAttentionAlerts();

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background md:flex-row">
      <Sidebar
        rail={rail}
        onToggle={toggleRail}
        onSearch={togglePalette}
        onShortcuts={showShortcuts}
        tipCount={advisor.data?.tips.length}
      />
      <div className="flex min-h-0 min-w-0 flex-1 md:py-2 md:pr-2">
        <InsetPanel>
          <Outlet />
        </InsetPanel>
      </div>
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        onShowShortcuts={showShortcuts}
      />
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <AppDialogs />
    </div>
  );
}
