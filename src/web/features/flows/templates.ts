import type { FlowGraph } from "@shared/contracts";
import {
  buildCheckApprove,
  FLOW_TEMPLATES,
  planBuildReview,
  raceTwoModels,
  researchInParallel,
} from "@shared/flow-templates";
export type TemplateId = (typeof FLOW_TEMPLATES)[number]["id"];
export function templateGraph(
  id: TemplateId,
  roles: Record<string, string>,
  checkCommand: string,
): FlowGraph {
  switch (id) {
    case "plan-build-review":
      return planBuildReview({
        planner: roles.planner ?? "",
        builder: roles.builder ?? "",
        reviewer: roles.reviewer ?? "",
      });
    case "build-check-approve":
      return buildCheckApprove({ builder: roles.builder ?? "" }, { checkCommand });
    case "race-two-models":
      return raceTwoModels({ first: roles.first ?? "", second: roles.second ?? "" });
    case "research-in-parallel":
      return researchInParallel({
        researchers: [roles.researcher1 ?? "", roles.researcher2 ?? ""],
        writer: roles.writer ?? "",
      });
  }
}
export function templateRoles(id: TemplateId): string[] {
  if (id === "research-in-parallel") return ["researcher1", "researcher2", "writer"];
  return [...(FLOW_TEMPLATES.find((template) => template.id === id)?.roles ?? [])];
}
export function nextFlowName(name: string, existing: readonly string[]): string {
  const names = new Set(existing.map((name) => name.toLowerCase()));
  let next = name;
  for (let n = 2; names.has(next.toLowerCase()); n++) next = `${name} ${n}`;
  return next;
}
