import { expect, test } from "bun:test";
import type { Item } from "@shared/contracts";
import { PAGE_DEFAULT } from "@shared/limits";
import { blockPages, buildBlocks } from "./transcript";

const idle = { status: "review", attention: null } as const;
const message = (seq: number): Item => ({
  id: `message-${seq}`,
  sessionId: "session00001",
  turnId: "turn00000001",
  seq,
  kind: "agent_message",
  text: `Message ${seq}`,
  createdAt: seq,
  updatedAt: seq,
});

test("layout pages keep each block once, in order, including an empty chat", () => {
  expect([...blockPages([])]).toEqual([]);
  const blocks = buildBlocks(
    Array.from({ length: PAGE_DEFAULT * 3 + 1 }, (_, i) => message(i + 1)),
    idle,
    null,
  );
  const pages = blockPages(blocks);
  expect([...pages.keys()]).toEqual([0, 1, 2, 3]);
  expect([...pages.values()].map((page) => page.length)).toEqual([100, 100, 100, 1]);
  expect([...pages.values()].flat()).toEqual(blocks);
});

test("prepending, appending and changing sessions keep existing block parents", () => {
  const middle = Array.from({ length: PAGE_DEFAULT }, (_, i) => message(i + 51));
  const before = blockPages(buildBlocks(middle, idle, null));
  const after = blockPages(
    buildBlocks(
      [message(1), ...middle, { ...message(151), sessionId: "session00002" }, message(201)],
      idle,
      null,
    ),
  );
  for (const [key, blocks] of before) {
    for (const block of blocks) {
      expect(after.get(key)?.some((entry) => entry.key === block.key)).toBe(true);
    }
  }
  expect([...after.keys()]).toEqual([0, 1, 2]);
});

test("a work group spanning a page boundary stays intact when it grows", () => {
  const thought = (seq: number): Item => ({
    ...message(seq),
    kind: "agent_thought",
    text: "Looking",
  });
  const before = blockPages(buildBlocks([thought(99), thought(100)], idle, null));
  const after = blockPages(buildBlocks([thought(99), thought(100), thought(101)], idle, null));
  expect([...before.keys()]).toEqual([0]);
  expect([...after.keys()]).toEqual([0]);
  expect(after.get(0)).toHaveLength(1);
  expect(after.get(0)?.[0]).toMatchObject({ kind: "work", key: before.get(0)?.[0]?.key });
  const block = after.get(0)?.[0];
  expect(block?.kind === "work" && block.entries.map((entry) => entry.item.seq)).toEqual([
    99, 100, 101,
  ]);
});
