import { expect, test } from "bun:test";
import {
  engineSchema,
  type FlowGraph,
  finishResultSchema,
  outputSchemaSchema,
} from "@shared/contracts";
import { flowBudgetProblem, raiseFlowBudget, reportsFlowUsage } from "@shared/flow-budget";
import { outputProblem } from "@shared/flow-outputs";
import { expandSubflows } from "@shared/subflows";
import { fakeEngine, fakeExecEngine } from "../engines/registry";

const leaf: FlowGraph = {
  blocks: [{ id: "step", name: "Step", position: { x: 0, y: 0 }, type: "gate", prompt: "Approve" }],
  edges: [],
  startBlockId: "step",
  maxSteps: 20,
};
const reference = (flowId: string): FlowGraph => ({
  ...leaf,
  edges: [],
  blocks: [{ id: "ref", name: "Block", position: { x: 0, y: 0 }, type: "subflow", flowId }],
  startBlockId: "ref",
});

test("subflows bound nesting and reject missing and indirect references", () => {
  const graphs = new Map([
    ["a", reference("b")],
    ["b", reference("c")],
    ["c", leaf],
  ]);
  expect(expandSubflows("root", reference("a"), (id) => graphs.get(id)).blocks[0]?.name).toBe(
    "Block › Block › Block › Step",
  );
  graphs.set("c", reference("d"));
  graphs.set("d", leaf);
  expect(() => expandSubflows("root", reference("a"), (id) => graphs.get(id))).toThrow("at most 3");
  expect(() => expandSubflows("root", reference("missing"), () => undefined)).toThrow("missing");
  expect(() => expandSubflows("root", reference("a"), () => reference("root"))).toThrow("itself");
});

test("subflow exits reconnect all terminal control ports", () => {
  const child: FlowGraph = {
    ...leaf,
    blocks: [
      {
        id: "branch",
        name: "Branch",
        position: { x: 0, y: 0 },
        type: "condition",
        when: { field: "outcome", op: "==", value: "passed" },
      },
    ],
    startBlockId: "branch",
  };
  const parent = reference("child");
  parent.blocks.push(...leaf.blocks);
  parent.edges.push({ id: "exit", from: "ref", to: "step" });
  const graph = expandSubflows("root", parent, () => child);
  expect(graph.edges.map((edge) => edge.label)).toEqual(["yes", "no"]);
  expect(new Set(graph.edges.map((edge) => edge.to)).size).toBe(1);
});

test("output fields validate exact scalar types and own properties", () => {
  const schema = outputSchemaSchema.parse([
    { name: "count", type: "number" },
    { name: "empty", type: "null" },
  ]);
  const result = finishResultSchema.parse({
    summary: "done",
    outcome: null,
    next: null,
    verdict: null,
    data: { count: 0, empty: null },
  });
  expect(outputProblem(schema, result)).toBeNull();
  expect(outputProblem(schema, { ...result, data: { count: "0", empty: null } })).toContain(
    "must be number",
  );
  expect(outputProblem([{ name: "toString", type: "string" }], { ...result, data: {} })).toContain(
    "missing",
  );
  expect(
    outputSchemaSchema.safeParse([
      { name: "x", type: "number" },
      { name: "x", type: "string" },
    ]).success,
  ).toBe(false);
});

test("budgets count only reported usage, hold at equality and raise reached limits", () => {
  expect(flowBudgetProblem({ maxTokens: 10 }, { turn: null }, 0)).toContain("cannot be checked");
  expect(flowBudgetProblem({ maxTokens: 10 }, { turn: 9 }, 0)).toBeNull();
  expect(flowBudgetProblem({ maxTokens: 10 }, { turn: 10 }, 0)).toContain("Token budget reached");
  expect(flowBudgetProblem({ maxMinutes: 2 }, {}, 2)).toContain("Time budget reached");
  expect(
    raiseFlowBudget(
      { maxTokens: 10, maxMinutes: 2 },
      { maxTokens: 10, maxMinutes: 2 },
      { turn: 12 },
      3,
    ),
  ).toEqual({ maxTokens: 22, maxMinutes: 5 });
});

test("token budgets accept measured drivers and reject unreported drivers", () => {
  for (const [definition, expected] of [
    [fakeEngine().definition, true],
    [fakeExecEngine("codex").definition, true],
    [fakeExecEngine("gemini").definition, true],
    [fakeExecEngine("cursor").definition, false],
  ] as const) {
    const engine = engineSchema.parse({
      ...definition,
      driver: definition.drivers[0],
      experimental: false,
      status: null,
      models: [],
      modes: [],
      followsRules: false,
      mcp: false,
      capabilities: {},
      modeSupport: {},
    });
    expect(reportsFlowUsage(engine)).toBe(expected);
  }
});
