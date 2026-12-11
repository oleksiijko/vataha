import { expect, test } from "bun:test";
import type { AssemblyPart, PartState } from "@shared/contracts";
import { landedCount, PART_STATE, readyToFinish } from "./model";

const part = (state: PartState): AssemblyPart => ({
  taskId: "tsk000000001",
  state,
  dependsOn: [],
  waitingFor: [],
  removedDependencies: [],
  landedSha: null,
  lastSyncedTip: null,
  pendingCommits: 0,
  attempts: 0,
  excluded: state === "excluded",
  checkOutputs: [],
  lastLanding: null,
});

test("only landed or excluded parts are ready to finish; an empty family can reach the preview", () => {
  expect(readyToFinish({ parts: [] })).toBe(true);
  for (const state of Object.keys(PART_STATE) as PartState[]) {
    expect(readyToFinish({ parts: [part("landed"), part(state)] })).toBe(
      state === "landed" || state === "excluded",
    );
  }
});

test("the board count does not call working, pending or excluded work landed", () => {
  expect(landedCount([])).toBe("0 of 0 landed");
  expect(landedCount([part("landed"), part("working"), part("excluded"), part("unlanded")])).toBe(
    "1 of 4 landed",
  );
});
