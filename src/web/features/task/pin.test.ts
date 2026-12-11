import { describe, expect, test } from "bun:test";
import { distanceFromBottom, INITIAL_PIN, NEAR_BOTTOM_PX, pinReducer } from "./pin";

describe("pin to bottom", () => {
  test("follows new content while at the bottom", () => {
    expect(pinReducer(INITIAL_PIN, { type: "appended" })).toBe(INITIAL_PIN);
  });

  test("scrolling up stops following; content arriving then shows the jump", () => {
    const up = pinReducer(INITIAL_PIN, { type: "scrolled", distance: 400 });
    expect(up).toEqual({ stuck: false, unseen: false });
    expect(pinReducer(up, { type: "appended" })).toEqual({ stuck: false, unseen: true });
  });

  test("coming back near the bottom follows again and clears the jump", () => {
    const away = { stuck: false, unseen: true };
    expect(pinReducer(away, { type: "scrolled", distance: NEAR_BOTTOM_PX - 1 })).toEqual(
      INITIAL_PIN,
    );
    expect(pinReducer(away, { type: "scrolled", distance: NEAR_BOTTOM_PX })).toBe(away);
  });

  test("jumping follows again", () => {
    expect(pinReducer({ stuck: false, unseen: true }, { type: "jumped" })).toEqual(INITIAL_PIN);
  });

  test("unchanged states keep their identity so React skips the render", () => {
    expect(pinReducer(INITIAL_PIN, { type: "scrolled", distance: 0 })).toBe(INITIAL_PIN);
    expect(pinReducer(INITIAL_PIN, { type: "jumped" })).toBe(INITIAL_PIN);
  });

  test("distance from the bottom never goes negative (overscroll)", () => {
    expect(distanceFromBottom({ scrollTop: 520, scrollHeight: 1000, clientHeight: 500 })).toBe(0);
    expect(distanceFromBottom({ scrollTop: 100, scrollHeight: 1000, clientHeight: 500 })).toBe(400);
  });
});
