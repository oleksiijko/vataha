import {
  Bot,
  GitBranch,
  House,
  Inbox,
  Lightbulb,
  type LucideIcon,
  MessagesSquare,
  Settings,
  SquareKanban,
  Workflow,
} from "lucide-react";

export type NavEntry = {
  to: string;
  label: string;
  icon: LucideIcon;
  /** The second key of the "g then …" shortcut. */
  key: string;
};

/** Main navigation, top of the sidebar. */
export const MAIN_NAV: readonly NavEntry[] = [
  { to: "/", label: "Home", icon: House, key: "h" },
  { to: "/inbox", label: "Inbox", icon: Inbox, key: "i" },
  { to: "/board", label: "Board", icon: SquareKanban, key: "b" },
  { to: "/worktrees", label: "Worktrees", icon: GitBranch, key: "w" },
  { to: "/rooms", label: "Rooms", icon: MessagesSquare, key: "r" },
  { to: "/flows", label: "Flows", icon: Workflow, key: "f" },
];

/** Bottom of the sidebar. */
export const FOOTER_NAV: readonly NavEntry[] = [
  { to: "/agents", label: "Agents", icon: Bot, key: "a" },
  { to: "/advisor", label: "Advisor", icon: Lightbulb, key: "v" },
  { to: "/settings", label: "Settings", icon: Settings, key: "s" },
];

export const ALL_NAV = [...MAIN_NAV, ...FOOTER_NAV];

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
/** The command key as this platform writes it. */
export const MOD = isMac ? "⌘" : "Ctrl ";

/** Shortcut labels shown in tooltips, the palette and the shortcuts dialog. */
export const SHORTCUTS = {
  palette: `${MOD}K`,
  sidebar: `${MOD}\\`,
  help: "?",
  newTask: "N",
  inspector: "D",
  compose: "C",
  stop: `${MOD}.`,
} as const;

export const navShortcut = (entry: NavEntry) => `G ${entry.key.toUpperCase()}`;
