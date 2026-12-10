import { useSyncExternalStore } from "react";

/** "auto" follows the system. assets/theme.js applies the stored choice before first paint. */
export type ThemePreference = "auto" | "dark" | "light";
export type ResolvedTheme = "dark" | "light";

export const THEME_PREFERENCES: readonly ThemePreference[] = ["auto", "dark", "light"];
export const THEME_LABELS: Record<ThemePreference, string> = {
  auto: "Auto",
  dark: "Dark",
  light: "Light",
};

const STORAGE_KEY = "vataha.theme";
const listeners = new Set<() => void>();
let systemDark: MediaQueryList | null = null;

function isPreference(value: unknown): value is ThemePreference {
  return value === "auto" || value === "dark" || value === "light";
}

function readPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isPreference(stored) ? stored : "auto";
  } catch {
    return "auto";
  }
}

let preference: ThemePreference = "auto";

function resolve(pref: ThemePreference): ResolvedTheme {
  if (pref !== "auto") return pref;
  return systemDark?.matches ? "dark" : "light";
}

function apply(): void {
  document.documentElement.classList.toggle("dark", resolve(preference) === "dark");
  for (const listener of listeners) listener();
}

/** Reads the stored choice and follows system changes while the choice is "auto". */
export function initTheme(): void {
  preference = readPreference();
  systemDark = window.matchMedia("(prefers-color-scheme: dark)");
  systemDark.addEventListener("change", () => {
    if (preference === "auto") apply();
  });
  apply();
}

export function setThemePreference(next: ThemePreference): void {
  preference = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Storage can be blocked; the choice then lasts until the page is closed.
  }
  apply();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The current choice and what it resolves to; re-renders when either changes. */
export function useTheme(): {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setPreference: (next: ThemePreference) => void;
} {
  const pref = useSyncExternalStore(subscribe, () => preference);
  const resolved = useSyncExternalStore(subscribe, () => resolve(preference));
  return { preference: pref, resolved, setPreference: setThemePreference };
}
