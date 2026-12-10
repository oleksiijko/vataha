import { describe, expect, test } from "bun:test";
import { changedFields } from "./changed-fields";

describe("changedFields", () => {
  test("keeps only what differs from the values the editor started from", () => {
    const base = { name: "Acme", check: "bun test", setup: null as string | null };
    expect(changedFields({ ...base }, base)).toEqual({});
    expect(changedFields({ ...base, name: "Acme 2", setup: "bun i" }, base)).toEqual({
      name: "Acme 2",
      setup: "bun i",
    });
  });
});
