import { describe, expect, test } from "bun:test";
import type { FlowEvent, FlowReplayEntry, FlowRun, Item } from "@shared/contracts";
import { graphProblems } from "@shared/flow-graph";
import { autoLayout } from "@shared/flow-layout";
import { buildCheckApprove, planBuildReview } from "@shared/flow-templates";
import { sampleState } from "@/app/preview/sample-data";
import { historyShortcut, recordGraph, travelHistory } from "./canvas/history";
import {
  blockSummary,
  fromCanvas,
  graphSignature,
  mergeEdges,
  mergeNodes,
  missingAgents,
  newBlock,
  toEdges,
  toNodes,
} from "./canvas/model";
import { predicateSentence, predicateValue, valueKind } from "./predicate";
import { eventSentence, itemsAt, liveState, stateAt } from "./replay";
import { nextFlowName, templateGraph, templateRoles } from "./templates";

const graph = planBuildReview({ planner: "a", builder: "b", reviewer: "c" });
const agents = sampleState(1).agents;
function event(
  id: number,
  at: number,
  data:
    | Omit<Extract<FlowEvent, { kind: "block_started" }>, "id" | "createdAt" | "flowRunId">
    | Omit<
        Extract<
          FlowEvent,
          {
            kind:
              | "gate_waiting"
              | "approved"
              | "blocked"
              | "retried"
              | "skipped"
              | "decided"
              | "picked"
              | "completed"
              | "stopped";
          }
        >,
        "id" | "createdAt" | "flowRunId"
      >,
): FlowReplayEntry {
  return {
    source: "flow",
    at,
    event: { ...data, id, createdAt: at, flowRunId: "run" } as FlowEvent,
  };
}

describe("controlled canvas", () => {
  test("signatures cover edits, labels, positions and limits, independent of object identity", () => {
    expect(graphSignature(structuredClone(graph))).toBe(graphSignature(graph));
    const edited = structuredClone(graph);
    const first = edited.blocks[0];
    if (!first) throw new Error("Missing plan block");
    first.name = "Changed";
    expect(graphSignature(edited)).not.toBe(graphSignature(graph));
    first.position.x += 1;
    expect(graphSignature(edited)).not.toBe(graphSignature(graph));
    expect(graphSignature({ ...graph, maxSteps: 3 })).not.toBe(graphSignature(graph));
    expect(
      graphSignature({ ...graph, edges: graph.edges.map((edge) => ({ ...edge, label: "yes" })) }),
    ).not.toBe(graphSignature(graph));
  });
  test("twenty identical polls preserve every node, measurement, and edge array", () => {
    const nodes = toNodes(graph);
    const first = nodes[0];
    if (!first) throw new Error("Missing plan node");
    first.measured = { width: 240, height: 56 };
    const edges = toEdges(graph);
    for (let n = 0; n < 20; n++) {
      expect(mergeNodes(nodes, structuredClone(graph))).toBe(nodes);
      expect(mergeEdges(edges, structuredClone(graph))).toBe(edges);
    }
    const changed = structuredClone(graph);
    const second = changed.blocks[1];
    if (!second) throw new Error("Missing build block");
    second.name = "Changed";
    const merged = mergeNodes(nodes, changed);
    expect(merged[0]).toBe(nodes[0]);
    expect(merged[1]).not.toBe(nodes[1]);
    expect(merged[0]?.measured).toEqual({ width: 240, height: 56 });
    expect(fromCanvas(nodes, edges, graph.startBlockId, graph.maxSteps)).toEqual(graph);
  });
  test("layout handles cycles, disconnected blocks and measured sizes without overlaps", () => {
    const cycle = buildCheckApprove({ builder: "a" }, { checkCommand: "bun test" });
    const disconnected = newBlock("agent", "extra", cycle, "a");
    const laid = autoLayout(
      {
        ...cycle,
        blocks: [...cycle.blocks, disconnected],
        edges: [...cycle.edges, { id: "broken", from: "missing", to: "extra" }],
      },
      new Map([["build", { width: 400, height: 90 }]]),
    );
    expect(laid.blocks[1]?.position.x).toBeGreaterThanOrEqual(500);
    expect(laid.blocks[3]?.position.y).toBeGreaterThanOrEqual(146);
    expect(laid.blocks.map((block) => block.position)).toEqual([
      { x: 0, y: 0 },
      { x: 500, y: 0 },
      { x: 840, y: 0 },
      { x: 0, y: 146 },
    ]);
    expect(laid.edges).toEqual([...cycle.edges, { id: "broken", from: "missing", to: "extra" }]);
    expect(autoLayout({ blocks: [], edges: [], startBlockId: "", maxSteps: 20 }).blocks).toEqual(
      [],
    );
  });
  test("block factories are valid, uniquely named, and identify missing agents", () => {
    const agent = agents[0];
    if (!agent) throw new Error("Missing fixture agent");
    for (const type of [
      "agent",
      "team",
      "race",
      "debate",
      "gate",
      "condition",
      "loop",
      "command",
    ] as const) {
      const block = newBlock(type, type, graph, agent.id);
      expect(
        graphProblems({ blocks: [block], edges: [], startBlockId: block.id, maxSteps: 20 }),
      ).toEqual([]);
      expect(blockSummary(block, agents)).not.toBe("");
      expect(newBlock(type, "next", { ...graph, blocks: [block] }, "a").name).toBe(
        `${block.name} 2`,
      );
    }
    expect(missingAgents(graph, [])).toHaveLength(3);
    const assigned = graph.blocks.map((block) =>
      block.type === "agent" ? { ...block, agentId: agent.id } : block,
    );
    expect(missingAgents({ ...graph, blocks: assigned }, agents)).toEqual([]);
  });
});

test("history coalesces identical state, clears redo after a new edit, and caps undo", () => {
  const initial = { past: [], current: "a", future: [] };
  expect(recordGraph(initial, "a")).toBe(initial);
  const edited = recordGraph(initial, "b");
  const back = travelHistory(edited, "undo");
  expect(back.current).toBe("a");
  expect(travelHistory(back, "redo").current).toBe("b");
  expect(recordGraph(back, "c").future).toEqual([]);
  expect(travelHistory(initial, "undo")).toBe(initial);
  let history = initial as ReturnType<typeof recordGraph>;
  for (let n = 0; n < 150; n++) history = recordGraph(history, String(n));
  expect(history.past).toHaveLength(100);
  const key = { key: "z", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false };
  expect(historyShortcut(key)).toBe("undo");
  expect(historyShortcut({ ...key, shiftKey: true })).toBe("redo");
  expect(historyShortcut({ ...key, altKey: true })).toBeNull();
  expect(historyShortcut({ ...key, key: "y", metaKey: false, ctrlKey: true })).toBe("redo");
});

test("predicate builder preserves scalar types and never invents invalid numbers", () => {
  expect(predicateValue("number", "")).toBeUndefined();
  expect(predicateValue("number", "Infinity")).toBeUndefined();
  expect(predicateValue("number", "0")).toBe(0);
  expect(predicateValue("boolean", "false")).toBe(false);
  expect(predicateValue("boolean", "no")).toBeUndefined();
  expect(predicateValue("empty", "")).toBeNull();
  expect(predicateValue("text", "0")).toBe("0");
  for (const value of ["ok", 0, false, null])
    expect(predicateValue(valueKind(value), String(value))).toBe(value);
  expect(predicateSentence({ field: "exitCode", op: "==", value: 0 })).toBe("tests passed");
  expect(
    predicateSentence({
      all: [
        { field: "outcome", op: "==", value: "approved" },
        { field: "data.score", op: ">", value: 2 },
      ],
    }),
  ).toBe("approved and score is greater than 2");
});

test("templates bind every role and names do not collide", () => {
  for (const id of [
    "plan-build-review",
    "build-check-approve",
    "race-two-models",
    "research-in-parallel",
    "decision-room",
  ] as const) {
    const roles = Object.fromEntries(templateRoles(id).map((role) => [role, "a"]));
    expect(graphProblems(templateGraph(id, roles, "bun test"))).toEqual([]);
  }
  expect(nextFlowName("New flow", ["new flow", "New flow 2"])).toBe("New flow 3");
});

test("Decision room compares two read-only views and hands both to a moderator", () => {
  const roles = { advocate: "a", skeptic: "b", moderator: "c" };
  expect(templateRoles("decision-room")).toEqual(Object.keys(roles));
  const draft = templateGraph("decision-room", roles, "never run this");
  expect(draft.blocks).toMatchObject([
    {
      type: "team",
      members: [
        { agentId: "a", access: "read" },
        { agentId: "b", access: "read" },
      ],
    },
    {
      type: "agent",
      agentId: "c",
      access: "read",
      outputSchema: [
        { name: "decision", type: "string" },
        { name: "acceptanceTest", type: "string" },
      ],
    },
  ]);
  expect(draft.edges).toMatchObject([{ from: draft.startBlockId, to: draft.blocks[1]?.id }]);
});

test("replay rewinds gates, retries, cycles, branch decisions and task identity", () => {
  const entries = [
    event(1, 10, { kind: "block_started", data: { blockId: "plan", taskIds: ["old"] } }),
    event(2, 20, { kind: "blocked", data: { blockId: "plan", reason: "Failed" } }),
    event(3, 30, { kind: "retried", data: { blockId: "plan" } }),
    event(4, 30, { kind: "block_started", data: { blockId: "plan", taskIds: ["new"] } }),
    event(5, 40, { kind: "gate_waiting", data: { blockId: "build" } }),
    event(6, 50, { kind: "approved", data: { blockId: "build", note: null } }),
    event(7, 50, { kind: "block_started", data: { blockId: "review", taskIds: ["reviewer"] } }),
  ];
  expect(stateAt(graph, entries, 9).blocks).toEqual({});
  expect(stateAt(graph, entries, 20).blocks.plan).toBe("failed");
  expect(stateAt(graph, entries, 30).tasks.plan).toEqual(["new"]);
  expect(stateAt(graph, entries, 40).blocks.build).toBe("blocked");
  expect(stateAt(graph, entries, 50).blocks.build).toBe("done");
  expect(Object.keys(stateAt(graph, entries, 50).edges)).toHaveLength(2);
  const stopped = [...entries, event(8, 60, { kind: "stopped", data: { reason: null } })];
  expect(stateAt(graph, stopped, 60).blocks.review).toBe("stopped");
  const run: FlowRun = {
    revision: 1,
    id: "run",
    flowId: "flow",
    taskId: "task",
    snapshot: graph,
    createdAt: 1,
    updatedAt: 60,
    status: "blocked",
    state: {
      goal: "Work",
      projectId: "project",
      steps: 1,
      active: [{ blockId: "plan", taskIds: ["live"], startedAt: 2 }],
      handoffs: [],
      waiting: null,
      blocked: { blockId: "plan", taskId: "live", reason: "Failed", since: 2 },
    },
  };
  expect(liveState(run, []).blocks.plan).toBe("failed");
  expect(liveState(run, []).tasks.plan).toEqual(["live"]);
  // The runner retains active entries after stopping; replay may be unavailable.
  expect(liveState({ ...run, status: "stopped" }, []).blocks.plan).toBe("stopped");
  expect(liveState({ ...run, status: "completed" }, []).blocks.plan).toBe("done");
  const skipped: FlowRun = {
    ...run,
    state: {
      ...run.state,
      active: [],
      blocked: null,
      handoffs: [
        {
          blockId: "plan",
          taskId: "old",
          summary: "First visit",
          outcome: null,
          next: null,
          at: 10,
        },
      ],
    },
  };
  expect(
    liveState(skipped, [
      { id: 8, flowRunId: "run", createdAt: 60, kind: "skipped", data: { blockId: "plan" } },
    ]).blocks.plan,
  ).toBe("skipped");
  expect(
    eventSentence(
      { id: 1, flowRunId: "run", createdAt: 1, kind: "gate_waiting", data: { blockId: "build" } },
      graph,
    ),
  ).toBe("Build waits for approval");
});

test("chat replay does not leak messages or revisions from the future", () => {
  const item: Item = {
    id: "item",
    sessionId: "session",
    turnId: null,
    seq: 1,
    kind: "agent_message",
    text: "Future text",
    createdAt: 10,
    updatedAt: 30,
  };
  expect(itemsAt([item], 20)).toEqual([]);
  expect(itemsAt([item], 30)).toEqual([item]);
});

test("replay includes a late critic and distinguishes a blocked debate from a failed task", () => {
  const entries: FlowReplayEntry[] = [
    event(1, 10, { kind: "block_started", data: { blockId: "plan", taskIds: ["author"] } }),
    {
      source: "task",
      at: 20,
      event: {
        id: 1,
        createdAt: 20,
        taskId: "critic",
        kind: "status",
        data: { from: null, to: "todo", attention: null },
      },
    },
    event(2, 30, {
      kind: "blocked",
      data: { blockId: "plan", reason: "Review objections", kind: "debate" },
    }),
  ];
  const tasks = [{ id: "critic", flowBlockId: "plan" }];
  expect(stateAt(graph, entries, 19, tasks).tasks.plan).toEqual(["author"]);
  expect(stateAt(graph, entries, 20, tasks).tasks.plan).toEqual(["author", "critic"]);
  expect(stateAt(graph, entries, 30, tasks).blocks.plan).toBe("blocked");
});

test("replay follows the recorded port when multiple labels reach one target", () => {
  const parallel = {
    ...graph,
    edges: [
      { id: "failed-first", from: "plan", to: "build", label: "failed" },
      { id: "ok-second", from: "plan", to: "build", label: "ok" },
    ],
  };
  const entries = [
    event(1, 10, { kind: "decided", data: { blockId: "plan", label: "ok", detail: "exit 0" } }),
    event(2, 11, { kind: "gate_waiting", data: { blockId: "build" } }),
  ];
  expect(Object.keys(stateAt(parallel, entries, 11).edges)).toEqual(["ok-second"]);
  const picked = [
    event(1, 10, { kind: "picked", data: { blockId: "plan", choice: "ok", by: "user" } }),
    entries[1] as FlowReplayEntry,
  ];
  expect(Object.keys(stateAt(parallel, picked, 11).edges)).toEqual(["ok-second"]);
});

test("live permission and question attention block the run until the child can continue", () => {
  const task = sampleState(1).tasks[0];
  if (!task) throw new Error("Missing sample task");
  const run: FlowRun = {
    revision: 1,
    id: "run",
    flowId: "flow",
    taskId: "parent",
    snapshot: graph,
    createdAt: 1,
    updatedAt: 2,
    status: "running",
    state: {
      goal: "Work",
      projectId: "project",
      steps: 1,
      active: [{ blockId: "plan", taskIds: [task.id], startedAt: 2 }],
      handoffs: [],
      waiting: null,
      blocked: null,
    },
  };
  for (const kind of ["permission", "question"] as const) {
    const child = {
      ...task,
      status: "needs_you" as const,
      attention: { kind, detail: "Answer first" },
    };
    expect(liveState(run, [], [child]).blocks.plan).toBe("blocked");
    expect(liveState(run, [], [child]).attention.plan).toEqual(child.attention);
    expect(liveState({ ...run, status: "stopped" }, [], [child]).blocks.plan).toBe("stopped");
  }
  expect(liveState(run, [], [{ ...task, status: "working", attention: null }]).blocks.plan).toBe(
    "active",
  );
});

test("budget holds use the warning state in replay", () => {
  const held = event(1, 10, {
    kind: "blocked",
    data: { blockId: graph.startBlockId, kind: "budget", reason: "Token budget reached" },
  });
  expect(stateAt(graph, [held], 10).blocks[graph.startBlockId]).toBe("blocked");
});
