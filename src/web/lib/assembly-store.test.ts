import { expect, test } from "bun:test";
import type { Landing } from "@shared/contracts";
import { mergeLandingPage, mergeLandings } from "./assembly-store";

const entry = (id: number, patch: Partial<Landing> = {}): Landing => ({
  id,
  assemblyId: "tsk000001000",
  kind: "part",
  partId: "tsk000001001",
  partTitle: "API",
  status: "queued",
  counted: false,
  tipBefore: null,
  tipAfter: null,
  partHead: null,
  files: [],
  conflictFiles: [],
  droppedLines: [],
  checkTail: null,
  detail: null,
  createdAt: 100,
  startedAt: null,
  endedAt: null,
  ...patch,
});

test("a stale page or frame cannot regress a started or finished landing", () => {
  const queued = entry(2);
  const running = entry(2, { status: "running", startedAt: 101 });
  const ended = entry(2, {
    status: "held_resolution",
    startedAt: 101,
    endedAt: 102,
    detail: "Review the dropped lines.",
  });
  expect(mergeLandings([running], [queued])).toEqual([running]);
  expect(mergeLandings([ended], [running, queued])).toEqual([ended]);
  expect(mergeLandings([queued], [ended, entry(1)]).map((landing) => landing.status)).toEqual([
    "held_resolution",
    "queued",
  ]);
  expect(mergeLandings([ended], [entry(2, { status: "conflict", endedAt: 101 })])).toEqual([ended]);
});

test("refresh keeps connected older pages, discards gaps, and takes an authoritative end", () => {
  const loaded = { landings: [entry(9), entry(8), entry(7)], hasMore: true };
  expect(
    mergeLandingPage(loaded, { landings: [entry(10), entry(9)], hasMore: true }).landings.map(
      (landing) => landing.id,
    ),
  ).toEqual([10, 9, 8, 7]);
  expect(mergeLandingPage(loaded, { landings: [entry(20)], hasMore: true })).toEqual({
    landings: [entry(20)],
    hasMore: true,
  });
  expect(mergeLandingPage(loaded, { landings: [entry(9)], hasMore: false }).hasMore).toBe(false);
  expect(mergeLandingPage(undefined, { landings: [], hasMore: false })).toEqual({
    landings: [],
    hasMore: false,
  });
});
