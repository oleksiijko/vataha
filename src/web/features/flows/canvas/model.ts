// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import type { Agent, Block, FlowGraph } from "@shared/contracts";
import { blockAgentIds } from "@shared/flow-graph";
import { BLOCK_HEIGHT, BLOCK_WIDTH } from "@shared/flow-layout";
import * as L from "@shared/limits";
import type { Edge, Node } from "@xyflow/react";
import { predicateSentence } from "../predicate";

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
  subflow: "Subflow",
  switch: "Switch",
};

export { graphSignature } from "@shared/flow-graph";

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
      control: ["condition", "switch", "loop", "command"].includes(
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
    case "subflow":
      return { ...base, type, flowId: "" };
    case "switch":
      return {
        ...base,
        type,
        cases: [{ label: "passed", when: { field: "outcome", op: "==", value: "passed" } }],
      };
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
    case "subflow":
      return block.flowId ? "Saved flow" : "Choose a saved flow";
    case "switch":
      return `${block.cases.length} ${block.cases.length === 1 ? "case" : "cases"}, then default`;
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
