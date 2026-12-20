import { expect, test } from "bun:test";
import { providerLimit } from "./provider-limit";

test("only provider limits trigger recovery; reset times are never guessed", () => {
  for (const message of [
    "Network timeout",
    "context limit",
    "401 authentication failed",
    "insufficient credits",
    "monthly billing failed",
  ])
    expect(providerLimit(message)).toBeNull();
  for (const message of [
    "HTTP 429",
    "usage_limit_reached",
    "quota exceeded",
    "rate limit resets at 5pm",
    "usage limit resets tomorrow",
  ])
    expect(providerLimit(message)).toEqual({ resetAt: null });
  expect(providerLimit("429 retry-after: 20 seconds", undefined, 1000)).toEqual({ resetAt: 21000 });
  expect(providerLimit("Usage limit. Try again in 2 minutes", undefined, 1000)).toEqual({
    resetAt: 121000,
  });
  expect(providerLimit("rate limit resets at 2026-12-12T09:00:00Z")).toEqual({
    resetAt: Date.parse("2026-12-12T09:00:00Z"),
  });
  expect(providerLimit("429", { resetAt: "2026-12-12T09:00:00-05:00" })).toEqual({
    resetAt: Date.parse("2026-12-12T14:00:00Z"),
  });
  expect(providerLimit("429", { retryAfter: 5 }, 1000)).toEqual({ resetAt: 6000 });
  expect(providerLimit("429", { resetAt: "0001-01-01T00:00:00Z" })).toEqual({ resetAt: null });
  expect(providerLimit("429 resets at 0001-01-01T00:00:00Z")).toEqual({ resetAt: null });
  expect(providerLimit("429 resets at 2026-99-99T09:00:00Z")).toEqual({ resetAt: null });
});
