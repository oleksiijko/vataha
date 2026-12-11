import type { FlowGraph } from "@shared/contracts";
import { InlineCode } from "@/ui/inline-code";
import { flowAssignments, predicateDescription } from "./proposals";

/** The saved graph, including template expansion, is the consent surface. */
export function FlowProposalDetails({
  graph,
  names,
}: {
  graph: FlowGraph;
  names: ReadonlyMap<string, string>;
}) {
  const blockName = (id: string) => graph.blocks.find((block) => block.id === id)?.name ?? id;
  return (
    <>
      <p>
        Starts at {blockName(graph.startBlockId)} · At most {graph.maxSteps} steps
      </p>
      <ol className="list-inside list-decimal space-y-3">
        {graph.blocks.map((block) => (
          <li key={block.id}>
            <span className="font-medium">{block.name}</span>
            {flowAssignments(block).map((assignment) => (
              <p key={`${assignment.role}-${assignment.agentId}`}>
                {assignment.role && <span>{assignment.role}: </span>}
                <span>
                  {names.get(assignment.agentId) ?? "Unavailable agent"} ·{" "}
                  {assignment.access === "write" ? "Write access" : "Read access"}
                </span>
              </p>
            ))}
            {"instructions" in block && <p>{block.instructions}</p>}
            {block.type === "gate" && <p>Approval: {block.prompt}</p>}
            {block.type === "race" && (
              <p>
                {block.contenders.length} contenders in separate worktrees;{" "}
                {block.judge === "user" ? "you choose the result" : "the judge chooses the result"}.
              </p>
            )}
            {block.type === "debate" && <p>At most {block.maxRounds} rounds</p>}
            {block.type === "condition" && <p>If {predicateDescription(block.when)}</p>}
            {block.type === "loop" && (
              <p>
                Until {predicateDescription(block.until)} · At most {block.maxRounds} rounds
              </p>
            )}
            {block.type === "command" && (
              <>
                <InlineCode literal copy text={block.command} />
                <p>Timeout: {block.timeoutMs / 1000} seconds · Write access</p>
              </>
            )}
          </li>
        ))}
      </ol>
      <ul aria-label="Flow connections" className="space-y-1">
        {graph.edges.map((edge) => (
          <li key={edge.id}>
            {blockName(edge.from)} → {blockName(edge.to)}
            {edge.label ? ` · ${edge.label}` : ""}
          </li>
        ))}
      </ul>
    </>
  );
}
