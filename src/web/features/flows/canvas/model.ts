// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import type { Agent, Block, FlowGraph } from "@shared/contracts";
import { blockAgentIds } from "@shared/flow-graph";
import * as L from "@shared/limits";
import type { Edge, Node } from "@xyflow/react";
import { predicateSentence } from "../predicate";

export const BLOCK_WIDTH = 240;
export const BLOCK_HEIGHT = 56;
export type BlockNode = Node<{ block: Block }, "block">;
export type BlockEdge = Edge<{ label: string; control: boolean }, "block">;
export const BLOCK_NAMES: Record<Block["type"], string> = {
  agent: "Agent",
  team: "Team",
  race: "Race",
  debate: "Debate",
  gate: "Approval",
  condition: "Condition",
  loop: "Loop",
  command: "Command",
};

export function graphSignature(graph: FlowGraph): string {
  return JSON.stringify(graph);
}

export function toNodes(graph: FlowGraph): BlockNode[] {
  return graph.blocks.map((block) => ({
    id: block.id,
    type: "block",
    position: block.position,
    data: { block },
    width: BLOCK_WIDTH,
    height: BLOCK_HEIGHT,
  }));
}

export function toEdges(graph: FlowGraph): BlockEdge[] {
  return graph.edges.map((edge) => ({
    id: edge.id,
    source: edge.from,
    target: edge.to,
    type: "block",
    data: {
      label: edge.label ?? "",
      control: ["condition", "loop", "command"].includes(
        graph.blocks.find((block) => block.id === edge.from)?.type ?? "",
      ),
    },
  }));
}

/** Keep React Flow's measurements and identity unless graph content actually changed. */
export function mergeNodes(current: BlockNode[], graph: FlowGraph): BlockNode[] {
  const next = toNodes(graph).map((node) => {
    const old = current.find((entry) => entry.id === node.id);
    if (
      old &&
      JSON.stringify(old.data.block) === JSON.stringify(node.data.block) &&
      old.position.x === node.position.x &&
      old.position.y === node.position.y
    )
      return old;
    return old ? { ...old, data: node.data, position: node.position } : node;
  });
  return next.length === current.length && next.every((node, i) => node === current[i])
    ? current
    : next;
}

export function mergeEdges(current: BlockEdge[], graph: FlowGraph): BlockEdge[] {
  const next = toEdges(graph).map((edge) => {
    const old = current.find((entry) => entry.id === edge.id);
    return old &&
      old.source === edge.source &&
      old.target === edge.target &&
      old.data?.label === edge.data?.label &&
      old.data?.control === edge.data?.control
      ? old
      : edge;
  });
  return next.length === current.length && next.every((edge, i) => edge === current[i])
    ? current
    : next;
}

export function fromCanvas(
  nodes: BlockNode[],
  edges: BlockEdge[],
  startBlockId: string,
  maxSteps: number,
): FlowGraph {
  return {
    blocks: nodes.map((node) => ({ ...node.data.block, position: node.position })),
    edges: edges.map((edge) => ({
      id: edge.id,
      from: edge.source,
      to: edge.target,
      ...(edge.data?.label ? { label: edge.data.label } : {}),
    })),
    startBlockId,
    maxSteps,
  };
}

/** Layer a spanning forest; revisiting a cycle never adds another rank. */
export function autoLayout(
  graph: FlowGraph,
  measured?: ReadonlyMap<string, { width: number; height: number }>,
): FlowGraph {
  const ranks = new Map<string, number>();
  const ids = new Set(graph.blocks.map((block) => block.id));
  for (const root of [graph.startBlockId, ...ids]) {
    if (!ids.has(root) || ranks.has(root)) continue;
    const queue = [root];
    ranks.set(root, 0);
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i];
      if (!id) continue;
      for (const edge of graph.edges.filter((edge) => edge.from === id)) {
        if (!ids.has(edge.to) || ranks.has(edge.to)) continue;
        ranks.set(edge.to, (ranks.get(id) ?? 0) + 1);
        queue.push(edge.to);
      }
    }
  }
  const widths = new Map<number, number>();
  for (const block of graph.blocks) {
    const rank = ranks.get(block.id) ?? 0;
    widths.set(
      rank,
      Math.max(widths.get(rank) ?? BLOCK_WIDTH, measured?.get(block.id)?.width ?? BLOCK_WIDTH),
    );
  }
  const heights = new Map<number, number>();
  return {
    ...graph,
    blocks: graph.blocks.map((block) => {
      const rank = ranks.get(block.id) ?? 0;
      let x = 0;
      for (let i = 0; i < rank; i++) x += (widths.get(i) ?? BLOCK_WIDTH) + 100;
      const y = heights.get(rank) ?? 0;
      heights.set(
        rank,
        y + Math.max(BLOCK_HEIGHT, measured?.get(block.id)?.height ?? BLOCK_HEIGHT) + 56,
      );
      return { ...block, position: { x, y } };
    }),
  };
}

export function newBlock(
  type: Block["type"],
  id: string,
  graph: FlowGraph,
  agentId: string,
): Block {
  const names = new Set(graph.blocks.map((block) => block.name));
  let name = BLOCK_NAMES[type];
  for (let n = 2; names.has(name); n++) name = `${BLOCK_NAMES[type]} ${n}`;
  const base = {
    id,
    name,
    position: { x: Math.max(-340, ...graph.blocks.map((b) => b.position.x)) + 340, y: 0 },
  };
  switch (type) {
    case "agent":
      return { ...base, type, agentId, instructions: "", access: "write" };
    case "team":
      return {
        ...base,
        type,
        instructions: "",
        members: [
          { agentId, role: "Author", access: "write" },
          { agentId, role: "Reviewer", access: "read" },
        ],
      };
    case "race":
      return {
        ...base,
        type,
        instructions: "",
        contenders: [{ agentId }, { agentId }],
        judge: "user",
      };
    case "debate":
      return {
        ...base,
        type,
        instructions: "",
        authorAgentId: agentId,
        criticAgentId: agentId,
        maxRounds: L.DEBATE_DEFAULT_ROUNDS,
      };
    case "gate":
      return { ...base, type, prompt: "Review the work, then approve to continue." };
    case "condition":
      return { ...base, type, when: { field: "exitCode", op: "==", value: 0 } };
    case "loop":
      return {
        ...base,
        type,
        until: { field: "outcome", op: "==", value: "approved" },
        maxRounds: 3,
      };
    case "command":
      return { ...base, type, command: "bun test", timeoutMs: L.FLOW_COMMAND_DEFAULT_TIMEOUT_MS };
  }
}

export function blockSummary(block: Block, agents: readonly Agent[]): string {
  switch (block.type) {
    case "agent":
      return agents.find((a) => a.id === block.agentId)?.name ?? "Choose an agent";
    case "team":
      return `${block.members.length} agents`;
    case "race":
      return `${block.contenders.length} agents, one wins`;
    case "debate":
      return "Author and critic";
    case "gate":
      return "Approval";
    case "condition":
      return `If ${predicateSentence(block.when)}`;
    case "loop":
      return `Until ${predicateSentence(block.until)}, at most ${block.maxRounds} times`;
    case "command":
      return `Run ${block.command || "a command"}`;
  }
}

export function missingAgents(graph: FlowGraph, agents: readonly Agent[]): string[] {
  return graph.blocks
    .filter((block) => blockAgentIds(block).some((id) => !agents.some((agent) => agent.id === id)))
    .map((block) => `Choose an agent for “${block.name}”.`);
}
