import type { Project } from "@shared/contracts";
import { ProjectFormView } from "@/features/settings/ProjectsSection";
import { useProjectConfig } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import { ErrorState, ListSkeleton } from "@/ui/states";
import { BranchNaming } from "./BranchNaming";
import { ProjectFileSection } from "./ProjectFileSection";

export function ProjectSettings({ project }: { project: Project }) {
  const query = useProjectConfig(project.id);
  const guard = useGuardedAction();
  if (query.isPending) return <ListSkeleton rows={8} withLeading={false} />;
  if (query.error)
    return (
      <ErrorState
        title="Could not load project settings"
        description={describeFailure(query.error).message}
        details={describeFailure(query.error).details ?? undefined}
        action={
          <Button variant="outline" onClick={() => void query.refetch()}>
            Try again
          </Button>
        }
      />
    );
  const config = query.data;
  return (
    <div className="grid gap-6">
      <ProjectFormView
        project={{
          ...project,
          setupCommand: config.effective.setupCommand,
          checkCommand: config.effective.checkCommand,
        }}
        config={config}
        actionGuard={guard}
        onConfigSaved={() => void query.refetch()}
      />
      <BranchNaming config={config} />
      <ProjectFileSection
        actionGuard={guard}
        config={config}
        onRefresh={() => void query.refetch()}
      />
    </div>
  );
}
