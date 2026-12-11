// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import type { Block } from "./contracts";

/** The labelled ways out of a control block; a port without an edge ends the path there. */
export const PORTS = {
  condition: ["yes", "no"],
  loop: ["again", "done"],
  command: ["ok", "failed"],
} as const;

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
