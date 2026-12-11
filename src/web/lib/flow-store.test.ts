import { expect, test } from "bun:test";
import type { FlowRun, FlowRunView } from "@shared/contracts";
import { mergeFlowRunView, upsertNewer } from "./store";

const run: FlowRun = {
  id: "run",
  flowId: "flow",
  taskId: "task",
  createdAt: 1,
  updatedAt: 10,
  status: "running",
  snapshot: { blocks: [], edges: [], startBlockId: "", maxSteps: 20 },
  state: {
    goal: "Work",
    projectId: "project",
    steps: 0,
    active: [],
    handoffs: [],
    waiting: null,
    blocked: null,
  },
};
test("late reads add missing events without rewinding newer frames or action answers", () => {
  const current: FlowRunView = { run: { ...run, updatedAt: 30, status: "completed" }, events: [] };
  const incoming: FlowRunView = {
    run,
    events: [{ id: 1, createdAt: 1, flowRunId: run.id, kind: "started", data: { goal: "Work" } }],
  };
  const merged = mergeFlowRunView(current, incoming);
  expect(merged.run.status).toBe("completed");
  expect(merged.events).toEqual(incoming.events);
  expect(mergeFlowRunView(merged, incoming).events).toHaveLength(1);
  expect(mergeFlowRunView(undefined, incoming)).toBe(incoming);
  const list = [current.run];
  expect(upsertNewer(list, run)).toBe(list);
  expect(upsertNewer([], run)).toEqual([run]);
});
