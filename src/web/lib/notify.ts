import { useSyncExternalStore } from "react";

/**
 * System notifications for things that need the user while the window is not focused.
 * Off until the user turns them on in Settings, which is also the only place permission
 * is asked (docs/ARCHITECTURE.md, section 19). The choice is kept per browser, like the
 * theme, because the browser's permission is per browser too.
 */

const STORAGE_KEY = "vataha.notifications";
const listeners = new Set<() => void>();

/** What this browser allows: "unsupported" when it has no notifications at all. */
export type NotificationPermissionState = NotificationPermission | "unsupported";

export function notificationPermission(): NotificationPermissionState {
  return "Notification" in window ? Notification.permission : "unsupported";
}

type NotificationMode = "off" | "on" | "review";
let mode: NotificationMode | undefined;

function currentMode(): NotificationMode {
  if (mode) return mode;
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    mode = saved === "on" || saved === "review" ? saved : "off";
  } catch {
    return "off";
  }
  return mode;
}

function store(next: NotificationMode): void {
  mode = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Storage can be blocked; the choice then lasts until the page is closed.
  }
  for (const listener of listeners) listener();
}

/**
 * Asks the browser (call from the click that turns them on) and turns notifications on
 * only when it allows them. Resolves to what the browser answered.
 */
export async function turnOnNotifications(): Promise<NotificationPermissionState> {
  if (!("Notification" in window)) return "unsupported";
  let permission = Notification.permission;
  if (permission === "default") permission = await Notification.requestPermission();
  if (permission === "granted") store("on");
  return permission;
}

export function turnOffNotifications(): void {
  store("off");
}

export function setReviewNotifications(enabled: boolean): void {
  if (currentMode() !== "off") store(enabled ? "review" : "on");
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The user's choice and what the browser currently allows. */
export function useNotifications(): {
  enabled: boolean;
  reviews: boolean;
  permission: NotificationPermissionState;
} {
  const selected = useSyncExternalStore(subscribe, currentMode);
  // Read on every render: the user can change it in the browser's site settings.
  return {
    enabled: selected !== "off",
    reviews: selected === "review",
    permission: notificationPermission(),
  };
}

/** Shows a notification when the user turned them on, the browser allows it and the window is in the background. */
export async function notifySystem(
  title: string,
  options: { body?: string; tag?: string; onClick?: () => void } = {},
): Promise<boolean> {
  if (currentMode() === "off" || notificationPermission() !== "granted" || document.hasFocus())
    return false;
  try {
    const notification = new Notification(title, {
      body: options.body,
      tag: options.tag,
      icon: "/vataha-icon.svg",
    });
    notification.onclick = () => {
      window.focus();
      options.onClick?.();
      notification.close();
    };
    return true;
  } catch (error) {
    // Some browsers allow the permission but refuse `new Notification` (service-worker only).
    console.warn("[notify] could not show a notification", error);
    return false;
  }
}
