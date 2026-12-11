import type { Project } from "@shared/contracts";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { setCurrentProjectId } from "@/lib/current-project";
import { useProjects } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { PageHeader } from "@/ui/layout";
import { EmptyState, ErrorState, ListSkeleton } from "@/ui/states";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";
import { NotesSection } from "./NotesSection";
import { ProjectSettings } from "./ProjectSettings";
import { RulesSection } from "./RulesSection";

export function ProjectPage() {
  const { projectId } = useParams();
  const projects = useProjects();
  const project = projects.data?.find((entry) => entry.id === projectId);
  useEffect(() => {
    if (project) setCurrentProjectId(project.id);
  }, [project]);
  if (projects.isPending)
    return (
      <>
        <PageHeader title="Project" />
        <ListSkeleton className="p-6" />
      </>
    );
  if (projects.error)
    return (
      <ErrorState
        title="Could not load the project"
        description={describeFailure(projects.error).message}
        action={
          <Button variant="outline" onClick={() => void projects.refetch()}>
            Try again
          </Button>
        }
      />
    );
  if (!project)
    return (
      <>
        <PageHeader title="Project" />
        <EmptyState
          headline="Project not found"
          actions={[
            <Button key="board" asChild>
              <Link to="/board">Go to the board</Link>
            </Button>,
          ]}
        />
      </>
    );
  return <ProjectView key={project.id} project={project} />;
}

function ProjectView({ project }: { project: Project }) {
  const [params, setParams] = useSearchParams();
  const requestedView = params.get("view");
  const view = requestedView === "settings" || requestedView === "rules" ? requestedView : "notes";
  const [adding, setAdding] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  return (
    <>
      <PageHeader
        title={project.name}
        className="px-4 sm:px-6"
        action={
          view === "notes" ? (
            <Button onClick={() => setAdding(true)}>
              <Plus />
              Add note
            </Button>
          ) : undefined
        }
      />
      <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto">
        <Tabs
          value={view}
          onValueChange={(next) => {
            setParams(next === "notes" ? {} : { view: next });
            scroll.current?.scrollTo(0, 0);
          }}
          className="mx-auto w-full max-w-[768px] p-4 sm:p-6"
        >
          <TabsList aria-label="Project views" className="gap-4">
            <TabsTrigger value="notes">Notes</TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
            <TabsTrigger value="rules">Rules and limits</TabsTrigger>
          </TabsList>
          <TabsContent value="notes">
            <NotesSection projectId={project.id} adding={adding} onAdded={() => setAdding(false)} />
          </TabsContent>
          <TabsContent value="settings">
            <ProjectSettings project={project} />
          </TabsContent>
          <TabsContent value="rules">
            <RulesSection projectId={project.id} />
          </TabsContent>
        </Tabs>
      </div>
    </>
  );
}
