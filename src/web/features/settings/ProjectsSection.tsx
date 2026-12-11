import { type ProjectConfigView, projectConfigInputSchema } from "@shared/config";
import type { Project } from "@shared/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  FolderIcon,
  MoreHorizontalIcon,
  PlusIcon,
} from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { AddProjectDialog } from "@/features/projects/AddProjectDialog";
import {
  formFromProject,
  type ProjectForm,
  type ProjectFormErrors,
  projectFieldOf,
  toProjectPatch,
  validateProjectForm,
} from "@/features/projects/project-form";
import { api } from "@/lib/api";
import { applyLocally, useProjectConfig, useProjects } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { sortErrors } from "@/lib/form-errors";
import { type GuardedAction, useGuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { CopyButton } from "@/ui/copy-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { CommandField, Field, fieldControlProps } from "@/ui/field";
import { Hint, Term } from "@/ui/help";
import { IconButton } from "@/ui/icon-button";
import { Input } from "@/ui/input";
import { Truncated } from "@/ui/layout";
import { Skeleton } from "@/ui/skeleton";
import { EmptyState, ErrorState, ListSkeleton } from "@/ui/states";
import { Textarea } from "@/ui/textarea";
import { Callout, SectionHeader } from "./parts";
import { SETTINGS_SECTIONS, settingsHref } from "./sections";

const SECTION = SETTINGS_SECTIONS[3];

export function ProjectsSection({ projectId }: { projectId: string | null }) {
  const projects = useProjects();
  const [adding, setAdding] = useState(false);
  const navigate = useNavigate();

  if (projectId) {
    if (projects.isPending) return <ListSkeleton rows={4} withLeading={false} />;
    const project = projects.data?.find((p) => p.id === projectId);
    if (!project) {
      return (
        <section aria-labelledby="settings-projects">
          <BackLink />
          <Callout tone="warning" className="mt-4">
            <p id="settings-projects">
              This project no longer exists. It may have been removed in another window.
            </p>
          </Callout>
        </section>
      );
    }
    return <ProjectDetail key={project.id} project={project} />;
  }

  const addButton = (
    <Button variant="outline" onClick={() => setAdding(true)}>
      <PlusIcon />
      Add project
    </Button>
  );

  return (
    <section aria-labelledby="settings-projects">
      <SectionHeader
        id="settings-projects"
        title={SECTION.label}
        description={SECTION.description}
        action={projects.data && projects.data.length > 0 ? addButton : undefined}
      />
      {projects.isPending ? (
        <ListSkeleton rows={3} withLeading={false} />
      ) : projects.isError ? (
        <ErrorState
          title="Couldn't load projects"
          details={projects.error.message}
          action={
            <Button variant="outline" onClick={() => void projects.refetch()}>
              Try again
            </Button>
          }
        />
      ) : projects.data.length === 0 ? (
        <EmptyState
          className="rounded-lg border border-dashed border-border py-10"
          headline="No projects yet"
          description="Add the folder of a codebase so agents can work in it."
          actions={[addButton]}
        />
      ) : (
        <ul className="rounded-lg border border-border bg-surface" aria-label="Projects">
          {projects.data.map((project) => (
            <li key={project.id} className="border-b border-border last:border-b-0">
              <Link
                to={settingsHref("projects", project.id)}
                className="flex min-h-14 items-center gap-3 px-4 py-2 outline-none transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <FolderIcon className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <Truncated className="font-medium text-ui">{project.name}</Truncated>
                  <Truncated className="font-mono text-mono text-muted-foreground">
                    {project.path}
                  </Truncated>
                </span>
                <ChevronRightIcon className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <AddProjectDialog
        open={adding}
        onOpenChange={setAdding}
        onCreated={(project) => void navigate(settingsHref("projects", project.id))}
      />
    </section>
  );
}

function BackLink() {
  return (
    <Link
      to={settingsHref("projects")}
      className="inline-flex items-center gap-1 rounded-sm text-ui text-muted-foreground hover:text-foreground"
    >
      <ChevronLeftIcon className="size-4 stroke-[1.5]" />
      All projects
    </Link>
  );
}

function ProjectDetail({ project }: { project: Project }) {
  const configuration = useProjectConfig(project.id);
  const navigate = useNavigate();
  const [removing, setRemoving] = useState(false);

  return (
    <section aria-labelledby="settings-project" className="grid gap-6">
      <div className="grid gap-3">
        <BackLink />
        <div className="flex items-center justify-between gap-3">
          <h2 id="settings-project" className="min-w-0 text-title-sm">
            <Truncated>{project.name}</Truncated>
          </h2>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label={`More for ${project.name}`} size="icon-sm">
                <MoreHorizontalIcon />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(true)}>
                Remove project…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="flex min-w-0 items-center gap-1">
          <code className="min-w-0 font-mono text-mono text-muted-foreground">
            <Truncated>{project.path}</Truncated>
          </code>
          <CopyButton text={project.path} label="Copy the folder's path" />
        </div>
      </div>

      <Button variant="outline" className="justify-self-start" asChild>
        <Link to={`/projects/${project.id}?view=settings`}>Project file, notes and rules</Link>
      </Button>
      {configuration.isPending ? (
        <ListSkeleton rows={4} />
      ) : configuration.error ? (
        <ErrorState
          title="Could not load project settings"
          description={describeFailure(configuration.error).message}
          action={
            <Button variant="outline" onClick={() => void configuration.refetch()}>
              Try again
            </Button>
          }
        />
      ) : (
        <ProjectFormView
          project={{
            ...project,
            setupCommand: configuration.data.effective.setupCommand,
            checkCommand: configuration.data.effective.checkCommand,
          }}
          config={configuration.data}
          onConfigSaved={() => void configuration.refetch()}
        />
      )}
      <Isolation project={project} />

      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={`Remove ${project.name}?`}
        confirmLabel="Remove project"
        onConfirm={async () => {
          await api.projects.remove(project.id);
          applyLocally({ t: "project.removed", projectId: project.id });
          void navigate(settingsHref("projects"));
        }}
      >
        <p>
          Vataha stops listing this project. The folder {project.path} and everything in it stay on
          your computer.
        </p>
        <p>A project with tasks, archived ones included, can't be removed.</p>
      </ConfirmDialog>
    </section>
  );
}

const SETUP_DESCRIPTION =
  "Runs once in each new task's own copy of the folder, before the agent starts. For example bun install.";
const CHECK_DESCRIPTION =
  "Runs when an agent finishes, before the task goes to review. If it fails, the agent gets the output and tries again, up to twice.";

export function ProjectFormView({
  project,
  config,
  onConfigSaved,
  actionGuard,
}: {
  project: Project;
  config: ProjectConfigView;
  onConfigSaved?: () => void;
  actionGuard?: GuardedAction;
}) {
  const localGuard = useGuardedAction();
  const guard = actionGuard ?? localGuard;
  // The project as the form was filled from it; `project` is the live one.
  const [base, setBase] = useState(project);
  const [baseConfig, setBaseConfig] = useState(config);
  const [form, setForm] = useState<ProjectForm>(() => formFromProject(project));
  // `form` holds a refusal that names no field.
  const [errors, setErrors] = useState<ProjectFormErrors & { form?: string }>({});
  const [saved, setSaved] = useState(false);
  const [copyFiles, setCopyFiles] = useState(config.effective.copyFiles.join("\n"));
  const [baseCopyFiles, setBaseCopyFiles] = useState(copyFiles);
  const [copyError, setCopyError] = useState<string>();
  const copyChanged = copyFiles !== baseCopyFiles;
  const copyChangedElsewhere = config.effective.copyFiles.join("\n") !== baseCopyFiles;
  const saveError = (error: unknown) => {
    const message = describeFailure(error).message;
    if (message.startsWith("copyFiles")) setCopyError(message);
    const sorted = sortErrors(message, projectFieldOf);
    const { path: _path, ...fields } = sorted.fields;
    setErrors({ ...fields, form: sorted.form ?? undefined });
  };
  const save = useMutation({
    mutationFn: async (patch: NonNullable<ReturnType<typeof toProjectPatch>>) => {
      const changesConfig =
        patch.setupCommand !== undefined || patch.checkCommand !== undefined || copyChanged;
      const next = changesConfig
        ? await api.config.update(baseConfig, {
            ...(patch.setupCommand !== undefined
              ? { setupCommand: patch.setupCommand ?? undefined }
              : {}),
            ...(patch.checkCommand !== undefined
              ? { checkCommand: patch.checkCommand ?? undefined }
              : {}),
            ...(copyChanged
              ? {
                  copyFiles: copyFiles
                    .split("\n")
                    .map((line) => line.trim())
                    .filter(Boolean),
                }
              : {}),
          })
        : config;
      // These are separate routes. Keep the saved configuration visible if renaming fails.
      if (changesConfig) {
        setBaseConfig(next);
        onConfigSaved?.();
      }
      let renamed = project;
      if (patch.name !== undefined) {
        try {
          renamed = await api.projects.update(project.id, { name: patch.name });
        } catch (error) {
          if (!changesConfig) throw error;
          throw new Error(
            `Commands and copy files were saved, but the name was not: ${describeFailure(error).message}`,
          );
        }
      }
      if (patch.name !== undefined) applyLocally({ t: "project.updated", project: renamed });
      return {
        ...renamed,
        setupCommand: next.effective.setupCommand,
        checkCommand: next.effective.checkCommand,
      };
    },
    onSettled: onConfigSaved,
    onMutate: () => setSaved(false),
    onSuccess: (next) => {
      setBase(next);
      setForm(formFromProject(next));
      setBaseCopyFiles(copyFiles);
      setSaved(true);
    },
  });

  const patch = toProjectPatch(form, base);
  const changedElsewhere =
    toProjectPatch(formFromProject(project), base) !== null ||
    copyChangedElsewhere ||
    config.revision !== baseConfig.revision;
  const reload = () => {
    setBaseConfig(config);
    setCopyFiles(config.effective.copyFiles.join("\n"));
    setBaseCopyFiles(config.effective.copyFiles.join("\n"));
    setCopyError(undefined);
    setBase(project);
    setForm(formFromProject(project));
    setErrors({});
    save.reset();
  };
  // Nothing edited here: follow the other window's change (state set during render).
  if (changedElsewhere && !patch && !copyChanged && !guard.busy) {
    setBaseConfig(config);
    setCopyFiles(config.effective.copyFiles.join("\n"));
    setBaseCopyFiles(config.effective.copyFiles.join("\n"));
    setBase(project);
    setForm(formFromProject(project));
  }

  const set = (field: keyof ProjectForm, value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
    setSaved(false);
  };
  const submit = () => {
    const found = validateProjectForm(form);
    setErrors(found);
    const parsed = projectConfigInputSchema.safeParse({
      copyFiles: copyFiles
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    });
    setCopyError(parsed.success ? undefined : parsed.error.issues[0]?.message);
    if (!parsed.success) return;
    if (Object.values(found).some(Boolean) || (!patch && !copyChanged)) return;
    void guard.run(() => save.mutateAsync(patch ?? {}), saveError);
  };

  return (
    <form
      noValidate
      aria-label="Project settings"
      className="grid gap-4 rounded-lg border border-border bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <fieldset disabled={guard.busy} className="grid gap-4">
        <Field id="project-detail-name" label="Name" error={errors.name}>
          <Input
            {...fieldControlProps("project-detail-name", errors.name)}
            value={form.name}
            onChange={(event) => set("name", event.target.value)}
            autoComplete="off"
          />
        </Field>
        <div className="flex items-center gap-2 font-medium text-ui">
          Commands
          <Hint label="About project commands">
            {SETUP_DESCRIPTION} {CHECK_DESCRIPTION}
          </Hint>
        </div>
        <CommandField
          id="project-setup"
          label="Setup command"
          labelNote="Optional"
          error={errors.setupCommand}
          value={form.setupCommand}
          onChange={(value) => set("setupCommand", value)}
        />
        <CommandField
          id="project-check"
          label="Check command"
          labelNote="Optional"
          error={errors.checkCommand}
          value={form.checkCommand}
          onChange={(value) => set("checkCommand", value)}
        />
        <Field
          id="project-copy-files"
          label="Copy files"
          labelNote="One pattern per line"
          error={copyError}
        >
          <Textarea
            {...fieldControlProps("project-copy-files", copyError)}
            rows={3}
            className="font-mono text-mono"
            value={copyFiles}
            onChange={(event) => {
              setCopyFiles(event.target.value);
              setCopyError(undefined);
              setSaved(false);
            }}
          />
        </Field>
      </fieldset>
      {changedElsewhere && (patch || copyChanged) && (
        <Callout tone="warning" className="flex flex-wrap items-center justify-between gap-2">
          <p>This project was changed in another window.</p>
          <Button type="button" variant="outline" size="sm" onClick={reload}>
            Reload
          </Button>
        </Callout>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3">
        <p aria-live="polite" className="mr-auto text-meta">
          {errors.form ? (
            <span role="alert" className="text-danger-foreground">
              Not saved: {errors.form}
            </span>
          ) : save.isError ? (
            <span role="alert" className="text-danger-foreground">
              Not saved. Fix the fields above.
            </span>
          ) : saved ? (
            <span className="text-muted-foreground">Saved.</span>
          ) : !patch && !copyChanged ? (
            <span className="text-muted-foreground">No changes to save.</span>
          ) : null}
        </p>
        {(patch || copyChanged) && (
          <Button type="button" variant="ghost" onClick={reload}>
            Discard changes
          </Button>
        )}
        <Button type="submit" disabled={(!patch && !copyChanged) || guard.busy}>
          {guard.busy ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}

function Isolation({ project }: { project: Project }) {
  const branches = useQuery({
    queryKey: ["project-branches", project.id],
    queryFn: ({ signal }) => api.projects.branches(project.id, signal),
  });
  const worktree = (
    <Term definition="A separate copy of the repository on its own branch, so tasks don't change each other's files.">
      worktree
    </Term>
  );

  return (
    <div className="grid gap-1 rounded-lg border border-border bg-surface p-4">
      <div className="flex items-center gap-1.5 font-medium text-ui">
        Where tasks work
        <Hint label="About where tasks work">
          Vataha decides this from the folder: a git repository gets a worktree per task, any other
          folder is shared by its tasks. This version can't change it per project.
        </Hint>
      </div>
      {branches.isPending ? (
        <Skeleton className="h-4 w-80" />
      ) : branches.isError ? (
        <p role="alert" className="text-ui text-danger-foreground">
          Couldn't read the folder: {describeFailure(branches.error).message}{" "}
          <Button variant="link" className="h-auto p-0" onClick={() => void branches.refetch()}>
            Try again
          </Button>
        </p>
      ) : branches.data.branches.length === 0 && branches.data.current !== null ? (
        // A repository whose HEAD names a branch that has no commit yet.
        <p className="text-ui text-muted-foreground">
          This repository has no commits yet, so Vataha can't create a task in it. Commit once
          before the first task.
        </p>
      ) : branches.data.current !== null || branches.data.branches.length > 0 ? (
        <p className="text-ui text-muted-foreground">
          Each task gets its own {worktree}, so tasks never change each other's files.
        </p>
      ) : (
        <p className="text-ui text-muted-foreground">
          This folder isn't a git repository, so tasks work in it directly and see each other's
          changes. The setup command doesn't run here.
        </p>
      )}
    </div>
  );
}
