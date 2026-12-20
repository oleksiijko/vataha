import type { Task } from "@shared/contracts";
import { Link } from "react-router";
import { useAllTasks, useProjects } from "@/lib/data";
import { StatusGlyph, statusLabel } from "@/ui/status";

export function LinkedProjects({ task }: { task: Task }) {
  const projects = useProjects().data ?? [];
  const all = useAllTasks().data ?? [];
  const ids = new Set([task.id, ...(task.linkedTaskIds ?? [])]);
  const members = all.filter((member) => ids.has(member.id));
  const finished = members.filter((member) => member.status === "done").length;
  const waiting = members.filter((member) => member.status === "needs_you").length;

  return (
    <details
      className="max-h-[30dvh] shrink-0 overflow-auto border-b border-border px-3 py-2 text-ui md:px-4"
      open
    >
      <summary className="w-fit cursor-pointer font-medium">
        Linked projects · {finished}/{ids.size} done
        {waiting > 0 && (
          <span className="text-warning-foreground"> · {waiting} need attention</span>
        )}
      </summary>
      <nav aria-label="Linked projects" className="mt-1 flex flex-wrap gap-1">
        {members.map((member) => {
          const project = projects.find((p) => p.id === member.projectId);
          const checks = member.checks?.status;
          return (
            <Link
              key={member.id}
              to={`/tasks/${member.id}`}
              aria-current={member.id === task.id ? "page" : undefined}
              title={member.branch ?? project?.path}
              className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 rounded-md border border-border px-2 py-1 text-meta hover:bg-accent aria-[current=page]:bg-accent"
            >
              <StatusGlyph status={member.status} attention={member.attention} />
              <span className="min-w-0 truncate font-medium">{project?.name ?? member.title}</span>
              <span>
                {member.archivedAt !== null
                  ? "Archived"
                  : statusLabel(member.status, member.attention)}
              </span>
              {checks && <span>· Checks {checks}</span>}
              {member.pullRequest && (
                <span>
                  · #{member.pullRequest.number} {member.pullRequest.state}
                </span>
              )}
            </Link>
          );
        })}
        {members.length < ids.size && (
          <span className="text-meta text-muted-foreground">
            {ids.size - members.length} removed
          </span>
        )}
      </nav>
    </details>
  );
}
