import type { ProposalItem, SetupOperation, SetupResult } from "@shared/contracts";

export const OP_LABEL: Record<SetupOperation["op"], string> = {
  add_project: "Project",
  create_agent: "Agent",
  create_task: "Task",
  create_flow: "Flow",
  create_room: "Room",
  set_project_commands: "Commands",
  add_connection: "Connection",
};

export function proposalItemName(op: SetupOperation): string {
  switch (op.op) {
    case "add_project":
      return op.name ?? op.path;
    case "create_agent":
    case "create_flow":
    case "create_room":
    case "add_connection":
      return op.name;
    case "create_task":
      return op.title ?? op.prompt.split("\n")[0] ?? "";
    case "set_project_commands":
      return "Update project commands";
  }
}

export function proposalHref(result: SetupResult): string | null {
  if (!result.id || !result.target) return null;
  const id = encodeURIComponent(result.id);
  switch (result.target) {
    case "project":
      return `/projects/${id}`;
    case "agent":
      return `/agents?agent=${id}`;
    case "task":
      return `/tasks/${id}`;
    case "flow":
      return `/flows/${id}`;
    case "room":
      return `/rooms/${id}`;
    case "connection":
      return "/settings?section=connections";
  }
}

/** Filter the displayed plan, preserving its order and exact operations. */
export function selectedItems(item: ProposalItem, checked: ReadonlySet<string>): SetupOperation[] {
  return item.items.filter((operation) => checked.has(operation.ref));
}

export const PROPOSAL_STATUS: Record<Exclude<ProposalItem["status"], "pending">, string> = {
  applying: "Creating…",
  applied: "Created",
  failed: "Stopped at the item that failed; the ones before it exist.",
  dismissed: "Not now · Nothing created",
  cancelled: "This plan was replaced or the chat was reset.",
  interrupted: "Interrupted when Vataha stopped; the items marked Created exist.",
};

/** Effective access, including roles whose access is fixed by the runner. */
export function flowAssignments(
  block: import("@shared/contracts").Block,
): { role: string; agentId: string; access: "read" | "write" }[] {
  switch (block.type) {
    case "agent":
      return [{ role: "", agentId: block.agentId, access: block.access }];
    case "team":
      return block.members;
    case "race":
      return [
        ...block.contenders.map((contender, index) => ({
          role: `Contender ${index + 1}`,
          agentId: contender.agentId,
          access: "write" as const,
        })),
        ...(block.judge === "user"
          ? []
          : [{ role: "Judge", agentId: block.judge.agentId, access: "read" as const }]),
      ];
    case "debate":
      return [
        { role: "Author", agentId: block.authorAgentId, access: "write" },
        { role: "Critic", agentId: block.criticAgentId, access: "read" },
      ];
    case "switch":
    case "subflow":
    case "gate":
    case "condition":
    case "loop":
    case "command":
      return [];
  }
}

export function predicateDescription(predicate: import("@shared/contracts").Predicate): string {
  if ("all" in predicate) return `(${predicate.all.map(predicateDescription).join(" and ")})`;
  if ("any" in predicate) return `(${predicate.any.map(predicateDescription).join(" or ")})`;
  return `${predicate.field} ${predicate.op} ${JSON.stringify(predicate.value)}`;
}
