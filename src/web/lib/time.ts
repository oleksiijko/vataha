import { useEffect, useState } from "react";

const messageTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
export function clock(at: number): string {
  return messageTime.format(at);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** DESIGN.md: "quiet for 1m (then 2m, 5m…)". */
const QUIET_STEPS_MIN = [1, 2, 5, 10, 15, 30];

/** "quiet for 5m" once `since` is at least a minute old, otherwise null. */
export function quietLabel(since: number, now: number): string | null {
  const elapsed = now - since;
  if (elapsed < MINUTE) return null;
  if (elapsed >= HOUR) return `quiet for ${Math.floor(elapsed / HOUR)}h`;
  const minutes = elapsed / MINUTE;
  const step = QUIET_STEPS_MIN.filter((s) => s <= minutes).at(-1) ?? 1;
  return `quiet for ${step}m`;
}

/** "now", "3m", "2h", "4d", then a short date. */
export function relativeTime(at: number, now: number): string {
  const elapsed = Math.max(0, now - at);
  if (elapsed < MINUTE) return "now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`;
  if (elapsed < 24 * HOUR) return `${Math.floor(elapsed / HOUR)}h`;
  if (elapsed < 7 * 24 * HOUR) return `${Math.floor(elapsed / (24 * HOUR))}d`;
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** The current time, refreshed every `intervalMs`; null freezes completed durations. */
export function useNow(intervalMs: number | null = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (intervalMs === null) return;
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
