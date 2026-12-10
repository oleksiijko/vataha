import { describe, expect, test } from "bun:test";
import { type Block, type FlowGraph, newFlowSchema } from "@shared/contracts";
import { FLOW_MAX_BLOCKS, FLOW_MAX_EDGES } from "@shared/limits";
import { agentIdsOf, edgeFor, graphProblems } from "./graph";
import { evaluatePredicate, predicateText } from "./predicate";

const at = { x: 0, y: 0 };
const agent = (id: string, extra: Partial<Block> = {}): Block =>
  ({
    id,
    name: id.toUpperCase(),
    position: at,
    type: "agent",
    agentId: "ag1",
    instructions: "",
    access: "write",
    ...extra,
  }) as Block;
const graph = (
  blocks: Block[],
  edges: FlowGraph["edges"] = [],
  start = blocks[0]?.id ?? "",
): FlowGraph => ({
  blocks,
  edges,
  startBlockId: start,
  maxSteps: 20,
});
const edge = (from: string, to: string, label?: string) => ({
  id: `${from}-${to}-${label ?? ""}`,
  from,
  to,
  ...(label === undefined ? {} : { label }),
});

describe("graphProblems", () => {
  test("a linear graph and an empty draft are fine", () => {
    expect(graphProblems(graph([agent("a"), agent("b")], [edge("a", "b")]))).toEqual([]);
    expect(graphProblems(graph([]))).toEqual([]);
  });

  test("the start block and every edge end must exist", () => {
    expect(graphProblems(graph([agent("a")], [], "x"))).toContain(
      "The start block does not exist.",
    );
    expect(graphProblems(graph([agent("a")], [edge("a", "zz")])).join(" ")).toContain(
      "points at a block that does not exist",
    );
  });

  test("an agent with several ways out needs distinct labels", () => {
    const blocks = [agent("a"), agent("b"), agent("c")];
    expect(graphProblems(graph(blocks, [edge("a", "b"), edge("a", "c")])).join(" ")).toContain(
      "each needs a label",
    );
    expect(
      graphProblems(graph(blocks, [edge("a", "b", "Fix"), edge("a", "c", "fix")])).join(" "),
    ).toContain('labelled "fix"');
    expect(graphProblems(graph(blocks, [edge("a", "b", "fix"), edge("a", "c", "ship")]))).toEqual(
      [],
    );
  });

  test("control blocks use their own labels; team, race, debate and gate have one way out", () => {
    const cond: Block = {
      id: "c",
      name: "C",
      position: at,
      type: "condition",
      when: { field: "outcome", op: "==", value: "ok" },
    };
    const gate: Block = { id: "g", name: "G", position: at, type: "gate", prompt: "" };
    const blocks = [cond, agent("a"), agent("b"), gate];
    expect(
      graphProblems(graph(blocks, [edge("c", "a", "yes"), edge("c", "b", "no")], "c")),
    ).toEqual([]);
    expect(graphProblems(graph(blocks, [edge("c", "a", "maybe")], "c")).join(" ")).toContain(
      '"yes" or "no"',
    );
    expect(graphProblems(graph(blocks, [edge("g", "a"), edge("g", "b")], "g")).join(" ")).toContain(
      "only one way out",
    );
  });

  test("limits of teams, races, debates, loops and commands", () => {
    const team: Block = {
      id: "t",
      name: "T",
      position: at,
      type: "team",
      instructions: "",
      members: [
        { agentId: "a1", role: "x", access: "write" },
        { agentId: "a2", role: "y", access: "write" },
      ],
    };
    const race: Block = {
      id: "r",
      name: "R",
      position: at,
      type: "race",
      instructions: "",
      contenders: [{ agentId: "a1" }],
      judge: "user",
    };
    const debate: Block = {
      id: "d",
      name: "D",
      position: at,
      type: "debate",
      instructions: "",
      authorAgentId: "a1",
      criticAgentId: "a2",
      maxRounds: 4,
    };
    const loop: Block = {
      id: "l",
      name: "L",
      position: at,
      type: "loop",
      until: { field: "outcome", op: "==", value: "x" },
      maxRounds: 0,
    };
    const command: Block = {
      id: "k",
      name: "K",
      position: at,
      type: "command",
      command: "a\nb",
      timeoutMs: 10,
    };
    const text = graphProblems(graph([team, race, debate, loop, command], [], "t")).join(" ");
    expect(text).toContain("only one member who writes");
    expect(text).toContain("2–3 contenders");
    expect(text).toContain("1–3 rounds");
    expect(text).toContain("1–20 rounds");
    expect(text).toContain("one command line");
    expect(text).toContain("time limit");
  });

  test("a graph at the caps validates in under 100 ms; one edge more is refused", () => {
    const agentId = "01J0000000000000000000000A";
    const blocks = Array.from({ length: FLOW_MAX_BLOCKS }, (_, i) =>
      agent(`b${i}`, { agentId } as Partial<Block>),
    );
    // Every edge leaves the same block: the worst case for the duplicate-label check.
    const edges = Array.from({ length: FLOW_MAX_EDGES }, (_, i) =>
      edge("b0", `b${1 + (i % (FLOW_MAX_BLOCKS - 1))}`, `way ${i}`),
    );
    const started = performance.now();
    const parsed = newFlowSchema.safeParse({ name: "Big", graph: graph(blocks, edges) });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(graphProblems(parsed.data.graph)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(100);

    const over = [...edges, edge("b0", "b1", "one more")];
    expect(newFlowSchema.safeParse({ name: "Big", graph: graph(blocks, over) }).success).toBe(
      false,
    );
  });

  test("control and format characters are refused in block names and edge labels", () => {
    const text = graphProblems(
      graph(
        [agent("a", { name: "A\u001b[31m" }), agent("b"), agent("c")],
        [edge("a", "b", "x\u0000"), edge("a", "c", "y\u200b")],
      ),
    ).join(" ");
    expect(text).toContain('The name of block "a" holds a control or format character.');
    expect(text).toContain('The label of edge "a-b-x\u0000" holds a control or format character.');
    expect(text).toContain("holds a control or format character.");
    expect(graphProblems(graph([agent("a", { name: "Plan — 🎉 Ünïcode" })]))).toEqual([]);
  });

  test("a cycle of control blocks only is refused; one through an agent is fine", () => {
    const loop: Block = {
      id: "l",
      name: "L",
      position: at,
      type: "loop",
      until: { field: "outcome", op: "==", value: "x" },
      maxRounds: 3,
    };
    const cond: Block = {
      id: "c",
      name: "C",
      position: at,
      type: "condition",
      when: { field: "outcome", op: "==", value: "x" },
    };
    const onlyControl = graph([loop, cond], [edge("l", "c", "again"), edge("c", "l", "yes")], "l");
    expect(graphProblems(onlyControl).join(" ")).toContain("cycle of control blocks only");
    const throughAgent = graph([agent("a"), loop], [edge("a", "l"), edge("l", "a", "again")], "a");
    expect(graphProblems(throughAgent)).toEqual([]);
  });

  test("agents of every kind of block are listed once", () => {
    const race: Block = {
      id: "r",
      name: "R",
      position: at,
      type: "race",
      instructions: "",
      contenders: [{ agentId: "a1" }, { agentId: "a2" }],
      judge: { agentId: "a3" },
    };
    expect(
      agentIdsOf(graph([agent("a", { agentId: "a1" } as Partial<Block>), race])).sort(),
    ).toEqual(["a1", "a2", "a3"]);
  });

  test("a choice names an edge by label first, then by target name", () => {
    const g = graph(
      [agent("a"), agent("b"), agent("c")],
      [edge("a", "b", "fix"), edge("a", "c", "ship")],
    );
    expect(edgeFor(g, "a", " SHIP ")?.to).toBe("c");
    expect(edgeFor(g, "a", "B")?.to).toBe("b");
    expect(edgeFor(g, "a", "nope")).toBeUndefined();
  });
});

describe("predicates", () => {
  const input = (extra: object) => ({
    blockId: "a",
    taskId: null,
    summary: "",
    outcome: null,
    next: null,
    at: 0,
    ...extra,
  });

  test("compare outcome, data and exit codes", () => {
    const one = [input({ outcome: "passed", data: { score: 7, name: "x" }, exitCode: 0 })];
    expect(evaluatePredicate({ field: "outcome", op: "==", value: "passed" }, one)).toEqual({
      ok: true,
      value: true,
    });
    expect(evaluatePredicate({ field: "data.score", op: ">", value: 5 }, one)).toEqual({
      ok: true,
      value: true,
    });
    expect(evaluatePredicate({ field: "exitCode", op: "!=", value: 0 }, one)).toEqual({
      ok: true,
      value: false,
    });
    expect(evaluatePredicate({ field: "outcome", op: "contains", value: "ass" }, one)).toEqual({
      ok: true,
      value: true,
    });
    expect(
      evaluatePredicate(
        {
          any: [
            { field: "data.name", op: "==", value: "y" },
            { field: "data.score", op: "<", value: 10 },
          ],
        },
        one,
      ),
    ).toEqual({ ok: true, value: true });
  });

  test("never guess: missing fields, wrong types and several results cannot be decided", () => {
    const one = [input({ outcome: "passed", data: { score: "7" } })];
    expect(evaluatePredicate({ field: "data.nope", op: "==", value: 1 }, one).ok).toBe(false);
    expect(evaluatePredicate({ field: "data.score", op: ">", value: 5 }, one).ok).toBe(false);
    expect(evaluatePredicate({ field: "outcome", op: "==", value: 1 }, one).ok).toBe(false);
    expect(
      evaluatePredicate({ field: "outcome", op: "==", value: "passed" }, [...one, ...one]).ok,
    ).toBe(false);
    expect(evaluatePredicate({ field: "outcome", op: "==", value: "passed" }, []).ok).toBe(false);
    // One undecidable part makes the whole predicate undecidable, even when the other would decide it.
    expect(
      evaluatePredicate(
        {
          any: [
            { field: "outcome", op: "==", value: "passed" },
            { field: "data.nope", op: "==", value: 1 },
          ],
        },
        one,
      ).ok,
    ).toBe(false);
  });

  test("read as one line", () => {
    expect(
      predicateText({
        all: [
          { field: "outcome", op: "==", value: "ok" },
          {
            any: [
              { field: "exitCode", op: "==", value: 0 },
              { field: "data.n", op: ">", value: 2 },
            ],
          },
        ],
      }),
    ).toBe('outcome == "ok" and (exitCode == 0 or data.n > 2)');
  });
});
