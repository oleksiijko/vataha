// The chat follows new content only while the user is at the bottom (docs/DESIGN.md, Task).

/** Closer than this to the bottom counts as "at the bottom". */
export const NEAR_BOTTOM_PX = 80;

type ScrollBox = { scrollTop: number; scrollHeight: number; clientHeight: number };

export const distanceFromBottom = (box: ScrollBox) =>
  Math.max(0, box.scrollHeight - box.scrollTop - box.clientHeight);

/** `stuck`: follow new content. `unseen`: something arrived below while the user read above. */
export type PinState = { stuck: boolean; unseen: boolean };

export type PinEvent =
  /** The user (or the browser) scrolled; `distance` is how far the view is from the bottom. */
  | { type: "scrolled"; distance: number }
  /** New content arrived at the bottom of the conversation. */
  | { type: "appended" }
  /** The user asked for the newest content ("Jump to latest", sending a message). */
  | { type: "jumped" };

export const INITIAL_PIN: PinState = { stuck: true, unseen: false };

export function pinReducer(state: PinState, event: PinEvent): PinState {
  switch (event.type) {
    case "scrolled": {
      const stuck = event.distance < NEAR_BOTTOM_PX;
      const unseen = stuck ? false : state.unseen;
      return stuck === state.stuck && unseen === state.unseen ? state : { stuck, unseen };
    }
    case "appended":
      return state.stuck || state.unseen ? state : { stuck: false, unseen: true };
    case "jumped":
      return state.stuck && !state.unseen ? state : INITIAL_PIN;
  }
}
