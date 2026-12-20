// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
//
// The structure of a flow graph (docs/ARCHITECTURE.md, section 10): what zod cannot check
// on its own, and the ways out of a block.

import type { Block, FlowEdge, FlowGraph, FlowRun, Predicate } from "@shared/contracts";
import { findHiddenChar, type HiddenCharKind, hiddenCharMessage } from "@shared/hidden-chars";
import * as L from "@shared/limits";
import { decisionResult } from "./flow-outputs";

export function graphSignature(graph: FlowGraph): string {
  return JSON.stringify(graph);
}

/** Only the same read-only steps may be used to challenge an earlier answer. */
export function decisionBaseline(source: FlowRun, graph: FlowGraph) {
  const answer = decisionResult(source);
  if (!answer || source.state.whatIf || graphSignature(source.snapshot) !== graphSignature(graph)) {
    return null;
  }
  const readOnly = graph.blocks.every(
    (block) =>
      (block.type === "agent" && block.access === "read") ||
      (block.type === "team" && block.members.every((member) => member.access === "read")),
  );
  return readOnly ? { sourceRunId: source.id, question: source.state.goal, ...answer } : null;
}

/** The labelled ways out of a control block; a port without an edge ends the path there. */
export const PORTS = {
  condition: ["yes", "no"],
  loop: ["again", "done"],
  command: ["ok", "failed"],
} as const;

type ControlType = keyof typeof PORTS | "switch";
const isControl = (block: Block): block is Extract<Block, { type: ControlType }> =>
  block.type in PORTS || block.type === "switch";

export function blockPorts(block: Block): readonly string[] {
  if (block.type === "switch")
    return [...block.cases.map((entry) => labelKey(entry.label)), "default"];
  return block.type in PORTS ? PORTS[block.type as keyof typeof PORTS] : [];
}

/** Blocks that hand on one result and so have at most one way on. */
const SINGLE_EXIT = new Set<Block["type"]>(["team", "race", "debate", "gate", "subflow"]);

export const labelKey = (label: string | undefined): string => (label ?? "").trim().toLowerCase();

export function outgoing(graph: FlowGraph, blockId: string): FlowEdge[] {
  return graph.edges.filter((e) => e.from === blockId);
}

export function blockOf(graph: FlowGraph, blockId: string): Block | undefined {
  return graph.blocks.find((b) => b.id === blockId);
}

/** The edge a choice names: by label first, then by the target block's name. */
export function edgeFor(graph: FlowGraph, from: string, choice: string): FlowEdge | undefined {
  const key = labelKey(choice);
  const edges = outgoing(graph, from);
  return (
    edges.find((e) => labelKey(e.label) === key) ??
    edges.find((e) => labelKey(blockOf(graph, e.to)?.name) === key)
  );
}

/** How the user names a way on: the edge's label, else the target block's name. */
export function choiceName(graph: FlowGraph, edge: FlowEdge): string {
  return edge.label?.trim() || blockOf(graph, edge.to)?.name || edge.to;
}

/** Every agent id a block uses. */
export function blockAgentIds(b: Block): string[] {
  switch (b.type) {
    case "agent":
      return [b.agentId];
    case "team":
      return b.members.map((m) => m.agentId);
    case "race":
      return [
        ...b.contenders.map((c) => c.agentId),
        ...(b.judge === "user" ? [] : [b.judge.agentId]),
      ];
    case "debate":
      return [b.authorAgentId, b.criticAgentId];
    case "subflow":
    case "switch":
    case "gate":
    case "condition":
    case "loop":
    case "command":
      return [];
    default: {
      // A new block type must say here which of its fields name agents.
      const unknown: never = b;
      return unknown;
    }
  }
}

/**
 * The graph with every block's agent reference replaced by `map(id)` (export, import and the
 * setup chat's refs). Exhaustive, like `blockAgentIds`, so no reference is ever left behind.
 */
export function mapAgentIds(graph: FlowGraph, map: (agentId: string) => string): FlowGraph {
  return {
    ...graph,
    blocks: graph.blocks.map((block): Block => {
      switch (block.type) {
        case "agent":
          return { ...block, agentId: map(block.agentId) };
        case "team":
          return {
            ...block,
            members: block.members.map((m) => ({ ...m, agentId: map(m.agentId) })),
          };
        case "race":
          return {
            ...block,
            contenders: block.contenders.map((c) => ({ ...c, agentId: map(c.agentId) })),
            judge: block.judge === "user" ? "user" : { agentId: map(block.judge.agentId) },
          };
        case "debate":
          return {
            ...block,
            authorAgentId: map(block.authorAgentId),
            criticAgentId: map(block.criticAgentId),
          };
        case "subflow":
        case "switch":
        case "gate":
        case "condition":
        case "loop":
        case "command":
          return block;
        default: {
          const unknown: never = block;
          return unknown;
        }
      }
    }),
  };
}

/** Rework must always return to the same gate, without replaying commands or routing. */
export function reworkTarget(run: FlowRun): Block | undefined {
  const { waiting, inputsFrom, handoffs, steps } = run.state;
  if (
    run.status !== "waiting" ||
    !waiting ||
    (waiting.kind ?? "gate") !== "gate" ||
    !inputsFrom ||
    inputsFrom.step !== steps - 1
  )
    return;
  const previous = blockOf(run.snapshot, inputsFrom.blockId);
  if (
    previous?.type !== "agent" ||
    !handoffs.some(
      (h) => h.step === inputsFrom.step && h.blockId === previous.id && h.source === "agent",
    )
  )
    return;
  const edges = outgoing(run.snapshot, previous.id);
  if (edges.length === 1 && edges[0]?.to === waiting.blockId) return previous;
}

/** Every agent id a graph uses, for the check before a run. */
export function agentIdsOf(graph: FlowGraph): string[] {
  return [...new Set(graph.blocks.flatMap(blockAgentIds))];
}

/** A cycle made only of control blocks would run forever without an agent doing anything. */
function controlCycle(graph: FlowGraph): Block | null {
  const control = new Map(graph.blocks.filter(isControl).map((b) => [b.id, b]));
  const color = new Map<string, "grey" | "black">();
  for (const start of control.keys()) {
    if (color.has(start)) continue;
    // Iterative depth-first search: a stack of (node, edges still to visit).
    const stack: Array<{ id: string; next: string[] }> = [
      { id: start, next: outgoing(graph, start).map((e) => e.to) },
    ];
    color.set(start, "grey");
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (!top) break;
      const to = top.next.pop();
      if (to === undefined) {
        color.set(top.id, "black");
        stack.pop();
        continue;
      }
      if (!control.has(to)) continue;
      const seen = color.get(to);
      if (seen === "grey") return control.get(to) ?? null;
      if (seen === "black") continue;
      color.set(to, "grey");
      stack.push({ id: to, next: outgoing(graph, to).map((e) => e.to) });
    }
  }
  return null;
}

/** `what`: "<field> holds …" as a sentence for the user, or null when `text` is clean. */
function hiddenProblem(what: string, text: string, kind: HiddenCharKind): string | null {
  const hit = findHiddenChar(text, kind);
  return hit ? `${what}: ${hiddenCharMessage(hit)}` : null;
}

/** A predicate's field names and text values, which the run compares and the UI shows. */
function predicateTexts(p: Predicate): [string, string, HiddenCharKind][] {
  if ("all" in p) return p.all.flatMap(predicateTexts);
  if ("any" in p) return p.any.flatMap(predicateTexts);
  return [
    ["field", p.field, "command"],
    ...(typeof p.value === "string"
      ? [["value", p.value, "line"] as [string, string, HiddenCharKind]]
      : []),
  ];
}

/**
 * Every text of a block that reaches an agent, a shell, the run's comparisons or the user,
 * with its kind (shared/hidden-chars.ts). Exhaustive, so a new block type says what it holds.
 */
function blockTexts(block: Block): [string, string, HiddenCharKind][] {
  switch (block.type) {
    case "agent":
    case "race":
    case "debate":
      return [["instructions", block.instructions, "text"]];
    case "team":
      return [
        ["instructions", block.instructions, "text"],
        ...block.members.map((m): [string, string, HiddenCharKind] => ["a role", m.role, "line"]),
      ];
    case "subflow":
      return [["flow reference", block.flowId, "command"]];
    case "switch":
      return block.cases.flatMap((entry) => [
        ["case label", entry.label, "line"] as [string, string, HiddenCharKind],
        ...predicateTexts(entry.when),
      ]);
    case "gate":
      return [["prompt", block.prompt, "text"]];
    case "command":
      return [["command", block.command, "command"]];
    case "condition":
      return predicateTexts(block.when).map(([what, text, kind]) => [
        `condition ${what}`,
        text,
        kind,
      ]);
    case "loop":
      return predicateTexts(block.until).map(([what, text, kind]) => [
        `condition ${what}`,
        text,
        kind,
      ]);
    default: {
      const unknown: never = block;
      return unknown;
    }
  }
}

function blockProblems(block: Block, out: FlowEdge[]): string[] {
  const name = `"${block.name}"`;
  const problems: string[] = [];
  const hidden =
    hiddenProblem(`The id of ${name}`, block.id, "command") ??
    blockTexts(block)
      .map(([what, text, kind]) => hiddenProblem(`The ${what} of ${name}`, text, kind))
      .find((problem) => problem !== null);
  if (hidden) problems.push(hidden);
  const instructions = "instructions" in block ? block.instructions : "";
  if (instructions.length > L.INSTRUCTIONS_MAX) {
    problems.push(`The instructions of ${name} are longer than ${L.INSTRUCTIONS_MAX} characters.`);
  }
  if (block.type === "switch") {
    const labels = block.cases.map((entry) => labelKey(entry.label));
    if (labels.includes("default") || new Set(labels).size !== labels.length)
      problems.push(`Switch ${name} needs unique case labels other than "default".`);
  }
  if (block.type === "subflow" && !block.flowId) problems.push(`Choose a saved flow for ${name}.`);
  switch (block.type) {
    case "team": {
      const size = block.members.length;
      if (size < L.TEAM_MIN_MEMBERS || size > L.TEAM_MAX_MEMBERS) {
        problems.push(`Team ${name} needs ${L.TEAM_MIN_MEMBERS}–${L.TEAM_MAX_MEMBERS} members.`);
      }
      if (block.members.filter((m) => m.access === "write").length > 1) {
        problems.push(`Team ${name} can have only one member who writes.`);
      }
      break;
    }
    case "race": {
      const size = block.contenders.length;
      if (size < L.RACE_MIN_CONTENDERS || size > L.RACE_MAX_CONTENDERS) {
        problems.push(
          `Race ${name} needs ${L.RACE_MIN_CONTENDERS}–${L.RACE_MAX_CONTENDERS} contenders.`,
        );
      }
      break;
    }
    case "debate":
      if (block.maxRounds < L.DEBATE_MIN_ROUNDS || block.maxRounds > L.DEBATE_MAX_ROUNDS) {
        problems.push(`Debate ${name} needs ${L.DEBATE_MIN_ROUNDS}–${L.DEBATE_MAX_ROUNDS} rounds.`);
      }
      break;
    case "loop":
      if (block.maxRounds < 1 || block.maxRounds > L.LOOP_MAX_ROUNDS_LIMIT) {
        problems.push(`Loop ${name} needs 1–${L.LOOP_MAX_ROUNDS_LIMIT} rounds.`);
      }
      break;
    case "command": {
      const command = block.command.trim();
      if (
        command === "" ||
        command.length > L.COMMAND_MAX ||
        /[\r\n\u0085\u2028\u2029]/.test(command)
      ) {
        problems.push(
          `Command ${name} needs one command line of at most ${L.COMMAND_MAX} characters.`,
        );
      }
      if (
        block.timeoutMs < L.FLOW_COMMAND_MIN_TIMEOUT_MS ||
        block.timeoutMs > L.FLOW_COMMAND_MAX_TIMEOUT_MS
      ) {
        problems.push(
          `Command ${name} needs a time limit of ${L.FLOW_COMMAND_MIN_TIMEOUT_MS / 1000} s to ${L.FLOW_COMMAND_MAX_TIMEOUT_MS / 60_000} min.`,
        );
      }
      break;
    }
    case "gate":
      if (block.prompt.length > L.SUMMARY_MAX) {
        problems.push(`The prompt of gate ${name} is longer than ${L.SUMMARY_MAX} characters.`);
      }
      break;
    default:
      break;
  }

  // The ways out.
  const labels = out.map((e) => labelKey(e.label));
  const seen = new Set<string>();
  let duplicate: string | undefined;
  for (const label of labels) {
    if (label !== "" && seen.has(label)) {
      duplicate = label;
      break;
    }
    seen.add(label);
  }
  if (isControl(block)) {
    const ports = blockPorts(block);
    const wrong = out.find((e) => !ports.includes(labelKey(e.label)));
    if (wrong) {
      problems.push(
        `Every way out of ${name} needs the label ${ports.map((p) => `"${p}"`).join(" or ")}.`,
      );
    } else if (duplicate) {
      problems.push(`${name} has two ways out labelled "${duplicate}".`);
    }
  } else if (SINGLE_EXIT.has(block.type)) {
    if (out.length > 1) problems.push(`${name} can have only one way out.`);
  } else if (out.length > 1) {
    if (labels.some((l) => l === "")) {
      problems.push(`${name} has several ways out, so each needs a label the agent can choose.`);
    } else if (duplicate) {
      problems.push(`${name} has two ways out labelled "${duplicate}".`);
    }
  }
  return problems;
}

/**
 * Everything wrong with a graph's structure, as sentences for the user; empty when it can
 * run. An empty graph is a valid draft (it just cannot run).
 */
export function graphProblems(graph: FlowGraph): string[] {
  const problems: string[] = [];
  if (graph.blocks.length > L.FLOW_MAX_BLOCKS) {
    problems.push(`A flow has at most ${L.FLOW_MAX_BLOCKS} blocks.`);
  }
  if (graph.edges.length > L.FLOW_MAX_EDGES) {
    problems.push(`A flow has at most ${L.FLOW_MAX_EDGES} edges.`);
  }
  if (graph.maxSteps < 1 || graph.maxSteps > L.FLOW_MAX_STEPS_LIMIT) {
    problems.push(`maxSteps must be 1–${L.FLOW_MAX_STEPS_LIMIT}.`);
  }
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const block of graph.blocks) {
    if (ids.has(block.id)) problems.push(`Two blocks have the id "${block.id}".`);
    ids.add(block.id);
    const key = labelKey(block.name);
    const hiddenName = hiddenProblem(`The name of block "${block.id}"`, block.name, "line");
    if (key === "" || block.name.length > L.NAME_MAX) {
      problems.push(`Block "${block.id}" needs a name of at most ${L.NAME_MAX} characters.`);
    } else if (hiddenName) {
      problems.push(hiddenName);
    } else if (names.has(key)) {
      problems.push(`Two blocks are named "${block.name.trim()}".`);
    }
    names.add(key);
  }
  if (graph.blocks.length === 0) {
    if (graph.startBlockId !== "") problems.push("The start block does not exist.");
  } else if (!ids.has(graph.startBlockId)) {
    problems.push("The start block does not exist.");
  }
  const edgeIds = new Set<string>();
  for (const edge of graph.edges) {
    if (edgeIds.has(edge.id)) problems.push(`Two edges have the id "${edge.id}".`);
    edgeIds.add(edge.id);
    if (!ids.has(edge.from) || !ids.has(edge.to)) {
      problems.push(`Edge "${edge.id}" points at a block that does not exist.`);
    }
    if ((edge.label ?? "").trim().length > L.EDGE_LABEL_MAX) {
      problems.push(`Edge "${edge.id}" has a label longer than ${L.EDGE_LABEL_MAX} characters.`);
    }
    const edgeHidden =
      hiddenProblem(`The id of edge "${edge.id}"`, edge.id, "command") ??
      hiddenProblem(`The label of edge "${edge.id}"`, edge.label ?? "", "line");
    if (edgeHidden) problems.push(edgeHidden);
  }
  for (const block of graph.blocks)
    problems.push(...blockProblems(block, outgoing(graph, block.id)));
  const cycle = controlCycle(graph);
  if (cycle) {
    problems.push(
      `"${cycle.name}" is on a cycle of control blocks only; put an agent block on the cycle.`,
    );
  }
  return problems;
}
