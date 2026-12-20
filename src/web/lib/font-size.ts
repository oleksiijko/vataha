import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";

const STORAGE_KEY = "vataha.font-size";
export const FONT_SIZES = [80, 90, 100, 110, 120, 130, 140, 150] as const;
const listeners = new Set<() => void>();
let size = 100;

export function parseFontSize(value: string | null): number {
  const parsed = Number(value);
  return FONT_SIZES.some((value) => value === parsed) ? parsed : 100;
}

export function fontShortcut(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">,
  current: number,
): number | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  if (event.key === "0") return 100;
  if (event.key === "+" || event.key === "=") return Math.min(150, current + 10);
  if (event.key === "-") return Math.max(80, current - 10);
  return null;
}

function apply(next: number): void {
  size = next;
  document.documentElement.style.setProperty("--font-scale", String(size / 100));
  for (const listener of listeners) listener();
}

export function initFontSize(): void {
  try {
    apply(parseFontSize(localStorage.getItem(STORAGE_KEY)));
  } catch {
    apply(100);
  }
}

export function setFontSize(next: number): void {
  const value = parseFontSize(String(next));
  try {
    localStorage.setItem(STORAGE_KEY, String(value));
  } catch {
    toast.error("Font size changed for this visit. Allow browser storage to save it.");
  }
  apply(value);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useFontSize() {
  return useSyncExternalStore(subscribe, () => size);
}

export function useFontShortcuts(): void {
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const next = fontShortcut(event, size);
      if (next === null) return;
      event.preventDefault();
      setFontSize(next);
    };
    const storage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY || event.key === null) initFontSize();
    };
    window.addEventListener("keydown", keydown);
    window.addEventListener("storage", storage);
    return () => {
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("storage", storage);
    };
  }, []);
}
