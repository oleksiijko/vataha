import type { BusEventFrame, SetupView } from "@shared/contracts";
import { foldItemFrame, mergeNewestPage } from "./items";

export const SETUP_KEY = ["setup"] as const;

/** Session identity prevents late frames from a reset chat entering the new one. */
export function foldSetupFrame(view: SetupView, frame: BusEventFrame): SetupView {
  const sessionId = view.session?.id;
  if (!sessionId) return view;
  if (frame.t === "turn.updated" && frame.turn.sessionId === sessionId) {
    return { ...view, turn: frame.turn };
  }
  const incomingSession =
    frame.t === "item.upsert"
      ? frame.item.sessionId
      : frame.t === "item.delta"
        ? frame.sessionId
        : null;
  if (incomingSession !== sessionId) return view;
  return { ...view, ...foldItemFrame(view, frame) };
}

/** Preserve live text and decisions received while the HTTP snapshot was travelling. */
export function mergeSetupView(current: SetupView | undefined, incoming: SetupView): SetupView {
  if (current?.session?.id !== incoming.session?.id || !current) return incoming;
  const cached = new Map(current.items.map((item) => [item.id, item]));
  const items = incoming.items.map((item) => {
    const previous = cached.get(item.id);
    if (!previous) return item;
    if (previous.kind === "proposal" && item.kind === "proposal") {
      if (previous.revision !== item.revision)
        return previous.revision > item.revision ? previous : item;
      if (previous.status !== "pending" && item.status === "pending") return previous;
      if (
        previous.status !== "applying" &&
        previous.status !== "pending" &&
        item.status === "applying"
      )
        return previous;
      if ((previous.results?.length ?? 0) > (item.results?.length ?? 0)) return previous;
    }
    if (previous.updatedAt > item.updatedAt) return previous;
    if (
      previous.kind === "user_message" &&
      item.kind === "user_message" &&
      !previous.queued &&
      item.queued
    )
      return previous;
    return item;
  });
  let turn = incoming.turn;
  if (current.turn && !turn) turn = current.turn;
  if (
    current.turn &&
    turn &&
    (current.turn.startedAt > turn.startedAt ||
      (current.turn.id === turn.id &&
        current.turn.status !== "running" &&
        turn.status === "running"))
  ) {
    turn = current.turn;
  }
  return { ...incoming, turn, ...mergeNewestPage(current, { ...incoming, items }) };
}
