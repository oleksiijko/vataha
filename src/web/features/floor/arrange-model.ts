import type { Block, FlowGraph } from "@shared/contracts";
import { blockAgentIds } from "@shared/flow-graph";
import { RACE_MAX_CONTENDERS, TEAM_MAX_MEMBERS } from "@shared/limits";

export function assignmentProblem(block: Block, agentId: string): string | null {
  if (["gate", "condition", "loop", "command"].includes(block.type))
    return "This block does not use an agent.";
  if (blockAgentIds(block).includes(agentId)) return "This agent is already in the block.";
  if (block.type === "team" && block.members.length >= TEAM_MAX_MEMBERS)
    return `A team can have at most ${TEAM_MAX_MEMBERS} agents.`;
  if (block.type === "race" && block.contenders.length >= RACE_MAX_CONTENDERS)
    return `A race can have at most ${RACE_MAX_CONTENDERS} contenders.`;
  return null;
}

export function assignAgent(
  graph: FlowGraph,
  blockId: string,
  agentId: string,
  role: "author" | "critic" = "author",
): FlowGraph {
  const block = graph.blocks.find((block) => block.id === blockId);
  if (!block) throw new Error("This block was removed. Reload the flow.");
  const problem = assignmentProblem(block, agentId);
  if (problem) throw new Error(problem);
  let next: Block = block;
  switch (block.type) {
    case "agent":
      next = { ...block, agentId };
      break;
    case "team":
      next = { ...block, members: [...block.members, { agentId, role: "", access: "read" }] };
      break;
    case "race":
      next = { ...block, contenders: [...block.contenders, { agentId }] };
      break;
    case "debate":
      next =
        role === "author"
          ? { ...block, authorAgentId: agentId }
          : { ...block, criticAgentId: agentId };
      break;
  }
  return { ...graph, blocks: graph.blocks.map((entry) => (entry.id === blockId ? next : entry)) };
}
