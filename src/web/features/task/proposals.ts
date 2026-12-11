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
