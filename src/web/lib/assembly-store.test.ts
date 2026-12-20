import { expect, test } from "bun:test";
import type { Landing } from "@shared/contracts";
import { mergeLandingPage, mergeLandings } from "./assembly-store";

const entry = (id: number, patch: Partial<Landing> = {}): Landing => ({
  id,
  revision: 1,
  refusalReason: null,
  droppedLinesTruncated: false,
  droppedLinesOmitted: 0,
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
  const running = entry(2, { revision: 2, status: "running", startedAt: 101 });
  const ended = entry(2, {
    revision: 3,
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

test("first-page refresh resets paging, preserving newer versions of matching entries", () => {
  const corrected = entry(201, { revision: 5, detail: "Latest correction." });
  const loaded = {
    landings: [corrected, ...Array.from({ length: 100 }, (_, i) => entry(100 - i))],
    hasMore: false,
  };
  const page = { landings: Array.from({ length: 30 }, (_, i) => entry(201 - i)), hasMore: true };
  const refreshed = mergeLandingPage(loaded, page);
  expect(refreshed.landings).toHaveLength(30);
  expect(refreshed.landings[0]).toEqual(corrected);
  expect(refreshed.landings.at(-1)?.id).toBe(172);
  expect(refreshed.hasMore).toBe(true);
  expect(mergeLandingPage(undefined, { landings: [], hasMore: false })).toEqual({
    landings: [],
    hasMore: false,
  });
});

test("revision, not lifecycle timestamps, orders corrections", () => {
  const old = entry(1, { revision: 2, endedAt: 900, detail: "Old" });
  const latest = entry(1, { revision: 3, endedAt: 100, detail: "Corrected" });
  expect(mergeLandings([latest], [old])).toEqual([latest]);
  expect(mergeLandings([old], [latest])).toEqual([latest]);
});
