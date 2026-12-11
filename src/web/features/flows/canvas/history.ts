// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
export interface GraphHistory {
  past: string[];
  current: string;
  future: string[];
}
export const HISTORY_SETTLE_MS = 350;
const HISTORY_LIMIT = 100;
export function recordGraph(history: GraphHistory, current: string): GraphHistory {
  if (history.current === current) return history;
  return { past: [...history.past, history.current].slice(-HISTORY_LIMIT), current, future: [] };
}
export function travelHistory(history: GraphHistory, direction: "undo" | "redo"): GraphHistory {
  if (direction === "undo") {
    const current = history.past.at(-1);
    return current === undefined
      ? history
      : { past: history.past.slice(0, -1), current, future: [history.current, ...history.future] };
  }
  const current = history.future[0];
  return current === undefined
    ? history
    : { past: [...history.past, history.current], current, future: history.future.slice(1) };
}
export function historyShortcut(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
): "undo" | "redo" | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return null;
  if (event.key.toLowerCase() === "z") return event.shiftKey ? "redo" : "undo";
  if (event.key.toLowerCase() === "y" && event.ctrlKey && !event.shiftKey) return "redo";
  return null;
}
