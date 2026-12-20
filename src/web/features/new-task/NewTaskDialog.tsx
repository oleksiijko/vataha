import { CLI_CHAT_FILE_LIMIT, parseCliChat } from "@shared/cli-chat";
import {
  chatImportConflictSchema,
  importedChatSchema,
  MAX_LINKED_PROJECTS,
  newTaskSchema,
} from "@shared/contracts";
import type { IssueImport, TaskType } from "@shared/issue";
import { PROMPT_MAX, SUMMARY_MAX, TITLE_MAX } from "@shared/limits";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, FileInput, FolderPlus, GitBranch, Link2 } from "lucide-react";
import type * as React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { toast } from "sonner";
import {
  getNewTaskDraft,
  openAddProject,
  saveNewTaskDraft,
  type TaskSource,
} from "@/app/dialog-store";
import { AgentPicker } from "@/features/agents/AgentPicker";
import { PromptLibrary } from "@/features/task/PromptLibrary";
import { ApiError, api } from "@/lib/api";
import { useCurrentProject } from "@/lib/current-project";
import { reloadAfterConflict, useStateQuery } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { type FieldErrors, fieldErrorsFromApi, fieldErrorsFromIssues } from "@/lib/field-errors";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { FailureMessage } from "@/ui/failure";
import { Field, fieldControlProps } from "@/ui/field";
import { Input } from "@/ui/input";
import { Kbd } from "@/ui/kbd";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import { Switch } from "@/ui/switch";
import { Textarea } from "@/ui/textarea";
import { createTask, defaultAgent, useTaskWorkspace } from "./launch";

type NewTaskDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Preselected project; the current one otherwise. */
  projectId?: string;
  source?: TaskSource;
};

/** "New task": the prompt, the agent, the project, whether to isolate it, start now. */
export function NewTaskDialog({ open, onOpenChange, projectId, source }: NewTaskDialogProps) {
  // The new task's card, when it is on the board being looked at: focus goes there on close.
  const newCard = useRef<string | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-xl scroll-pb-28 sm:scroll-pb-20"
        data-testid="new-task-dialog"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document.getElementById("task-prompt")?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          const id = newCard.current;
          newCard.current = null;
          const card = id ? document.querySelector<HTMLElement>(`[data-task-card="${id}"]`) : null;
          if (!card) return;
          event.preventDefault();
          card.focus();
          card.scrollIntoView({ block: "nearest" });
        }}
      >
        <DialogHeader>
          <DialogTitle>New task</DialogTitle>
          <DialogDescription className="sr-only">
            Describe the work and choose who does it and where.
          </DialogDescription>
        </DialogHeader>
        {/* Unmounted on close; what was typed waits in the dialog store until the task exists. */}
        {open && (
          <NewTaskForm
            projectId={projectId}
            source={source}
            onCreated={(taskId) => {
              newCard.current = taskId;
            }}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

const FIELDS = [
  "prompt",
  "title",
  "projectId",
  "agentId",
  "isolation",
  "baseRef",
  "existingBranch",
  "issueNumber",
] as const;
type TaskField = (typeof FIELDS)[number];

const REWRITE: Partial<Record<TaskField, string>> = {
  prompt: "Write what the agent should do.",
  projectId: "Choose a project.",
  agentId: "Choose an agent.",
};

/** Plain-sentence refusals of the core, by what they are about. */
function placeRefusal(message: string): TaskField | null {
  if (/agent/i.test(message)) return "agentId";
  if (/isolation|worktree|base ref/i.test(message)) return "isolation";
  if (/project|folder|repository/i.test(message)) return "projectId";
  if (/prompt/i.test(message)) return "prompt";
  return null;
}

const CONTROL_ID: Record<TaskField, string> = {
  title: "task-title",
  prompt: "task-prompt",
  projectId: "task-project",
  agentId: "task-agent",
  isolation: "task-isolate",
  baseRef: "task-base",
  existingBranch: "task-existing",
  issueNumber: "task-issue",
};

const ISOLATE_ON =
  "The agent works on its own branch in a separate copy, so your files stay as they are.";
const ISOLATE_OFF = "The agent works directly in the project folder.";
const NOT_A_REPO = "This folder is not a git repository, so the agent works in it directly.";

function NewTaskForm({
  projectId: preselected,
  source,
  onCreated,
  onClose,
}: {
  projectId?: string;
  source?: TaskSource;
  /** The new task's id when its card is on the board being looked at, else null. */
  onCreated: (taskId: string | null) => void;
  onClose: () => void;
}) {
  const state = useStateQuery().data;
  const client = useQueryClient();
  const projects = state?.projects ?? [];
  const agents = state?.agents ?? [];
  const current = useCurrentProject();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const [restoredDraft] = useState(() => {
    try {
      return { draft: getNewTaskDraft(source?.id), failed: false };
    } catch {
      return { draft: null, failed: true };
    }
  });
  const draft = restoredDraft.draft;
  const storageWarningShown = useRef(false);
  const warnDraftStorage = useCallback(() => {
    if (storageWarningShown.current) return;
    storageWarningShown.current = true;
    toast.error("The draft cannot be kept across reloads", {
      description: "Keep this tab open or copy your prompt before reloading.",
    });
  }, []);
  const [issueUrl, setIssueUrl] = useState(draft?.issueUrl ?? "");
  const [imported, setImported] = useState<Pick<IssueImport, "id" | "projectId"> | null>(
    draft?.issueImport ?? null,
  );
  const [importing, setImporting] = useState(false);
  const [issueError, setIssueError] = useState<unknown>(null);
  const [title, setTitle] = useState(draft?.title ?? source?.title ?? "");
  const [taskType, setTaskType] = useState<TaskType>(draft?.taskType ?? "task");
  const importGeneration = useRef(0);
  const [prompt, setPrompt] = useState(draft?.prompt ?? source?.prompt ?? "");
  const [projectId, setProjectId] = useState(preselected ?? draft?.projectId ?? current?.id ?? "");
  const [agentId, setAgentId] = useState(() => draft?.agentId || defaultAgent(state));
  const [isolate, setIsolate] = useState(draft?.isolate ?? true);
  const [baseRef, setBaseRef] = useState(draft?.baseRef ?? "");
  const [existingBranch, setExistingBranch] = useState(draft?.existingBranch ?? "");
  const [issueNumber, setIssueNumber] = useState(draft?.issueNumber ?? "");
  const [reuseBranch, setReuseBranch] = useState(
    draft?.reuseBranch ?? Boolean(draft?.existingBranch),
  );
  const [startNow, setStartNow] = useState(draft?.startNow ?? !source);
  const [errors, setErrors] = useState<FieldErrors<TaskField>>({});
  const [saving, setSaving] = useState(false);
  // Opening the dialog again must never re-approve sharing an excerpt or additional projects.
  const [chat, setChat] = useState<ReturnType<typeof parseCliChat> | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [existingTaskId, setExistingTaskId] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const chatFile = useRef<HTMLInputElement>(null);
  const [linked, setLinked] = useState<string[]>([]);
  const hasLinks = linked.length > 0;
  const excerpt = chat && importedChatSchema.shape.context.safeParse(chat.chat.context);
  const invalidExcerpt = excerpt && !excerpt.success ? excerpt.error.issues[0]?.message : undefined;

  async function previewChat(file: File) {
    setReading(true);
    setChatError(null);
    try {
      if (file.size > CLI_CHAT_FILE_LIMIT) throw new Error("Choose a JSONL file up to 16 MB.");
      setChat(parseCliChat(await file.text()));
    } catch (error) {
      setChatError(
        error instanceof Error ? error.message : "Could not open the chat. Choose another file.",
      );
    } finally {
      setReading(false);
    }
  }

  // Closing by any means keeps the draft; creating the task drops it.
  useEffect(() => {
    if (restoredDraft.failed) warnDraftStorage();
    try {
      saveNewTaskDraft(
        {
          prompt,
          projectId,
          agentId,
          isolate,
          startNow,
          baseRef,
          existingBranch,
          reuseBranch,
          issueNumber,
          issueImport: imported,
          issueUrl,
          title,
          taskType,
        },
        source?.id,
      );
    } catch {
      warnDraftStorage();
    }
  }, [
    prompt,
    projectId,
    agentId,
    isolate,
    startNow,
    baseRef,
    existingBranch,
    reuseBranch,
    issueNumber,
    imported,
    issueUrl,
    title,
    taskType,
    source?.id,
    restoredDraft.failed,
    warnDraftStorage,
  ]);
  useEffect(
    () => () => {
      importGeneration.current++;
    },
    [],
  );
  useEffect(() => {
    if (imported && imported.projectId !== projectId) {
      setImported(null);
      importGeneration.current++;
    }
  }, [projectId, imported]);
  // A project added from here (stacked "Add project") comes back preselected.
  useEffect(() => {
    if (preselected) setProjectId(preselected);
  }, [preselected]);
  // The state may arrive after the dialog opened.
  useEffect(() => {
    if (!projectId && current) setProjectId(current.id);
  }, [projectId, current]);
  useEffect(() => {
    if (!agentId && state) setAgentId(defaultAgent(state));
  }, [agentId, state]);

  const projectConfig = useQuery({
    queryKey: ["project-config", projectId],
    queryFn: ({ signal }) => api.config.get(projectId, signal),
    enabled: !!projectId,
  });
  const { branches, isRepo } = useTaskWorkspace(projectId);
  const isolated = isRepo !== false && isolate;
  const isolationHint = isRepo === false ? NOT_A_REPO : isolated ? ISOLATE_ON : ISOLATE_OFF;

  const clear = (field: TaskField) =>
    setErrors((current) => ({ ...current, [field]: undefined, form: undefined }));

  const showErrors = (next: FieldErrors<TaskField>) => {
    setErrors(next);
    const first = FIELDS.find((field) => next[field] !== undefined);
    if (first) {
      const control = document.getElementById(CONTROL_ID[first]);
      const details = control?.closest("details");
      if (details) details.open = true;
      control?.focus();
    }
  };

  const blocked = invalidExcerpt
    ? "Review the imported chat first"
    : hasLinks && (!isolated || linked.some((id) => !projects.some((p) => p.id === id)))
      ? "Choose available Git projects or clear the linked projects"
      : projects.length === 0
        ? "Add a project first"
        : agents.length === 0
          ? "Create an agent first"
          : issueUrl.trim() && (!imported || imported.projectId !== projectId)
            ? "Import the issue first"
            : undefined;

  /** `start` false creates the task without starting it, whatever the switch says. */
  const create = async (start: boolean) => {
    if (saving || importing || reading || blocked) return;
    const parsed = newTaskSchema.safeParse({
      prompt,
      ...(hasLinks ? { additionalProjectIds: linked } : {}),
      ...(chat ? { importedChat: chat.chat } : {}),
      title: title || undefined,
      taskType,
      issueImportId: imported?.projectId === projectId ? imported.id : undefined,
      projectId,
      agentId: agentId || undefined,
      baseRef: isolated && !reuseBranch && baseRef ? baseRef : undefined,
      existingBranch: isolated && reuseBranch ? existingBranch : undefined,
      issueNumber: issueNumber.trim() ? Number(issueNumber) : undefined,
      // Unknown repository: let the core choose, unless the user turned isolation off.
      isolation: isRepo === null ? (isolate ? undefined : "none") : isolated ? "worktree" : "none",
    });
    if (!parsed.success) {
      showErrors(fieldErrorsFromIssues(parsed.error.issues, FIELDS, REWRITE));
      return;
    }
    setSaving(true);
    try {
      const { task, started } = await createTask(parsed.data, start);
      try {
        saveNewTaskDraft(null, source?.id);
      } catch {
        toast.error(
          "The task was created, but its saved draft could not be cleared. Clear it before creating another task.",
        );
      }
      const onBoard = pathname === "/board" && task.projectId === current?.id;
      onCreated(onBoard ? task.id : null);
      onClose();
      if (task.linkedTaskIds?.length) {
        navigate(`/tasks/${task.id}`);
      } else if (!onBoard && (started || !start)) {
        toast(started ? "Task started" : "Task created", {
          description: task.title,
          action: { label: "Open", onClick: () => navigate(`/tasks/${task.id}`) },
        });
      }
    } catch (error) {
      const duplicate =
        chat && error instanceof ApiError && error.status === 409
          ? chatImportConflictSchema.safeParse(error.body).data
          : undefined;
      setExistingTaskId(duplicate?.existingTaskId ?? null);
      showErrors(fieldErrorsFromApi(error, FIELDS, duplicate ? undefined : placeRefusal));
      await reloadAfterConflict(error, client, { queryKey: ["project-config", projectId] });
    } finally {
      setSaving(false);
    }
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void create(startNow);
  };

  const onPromptKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter creates as the switch says, ⌘/Ctrl+Enter creates without starting, and
    // Shift+Enter makes a new line.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void create(event.metaKey || event.ctrlKey ? false : startNow);
  };

  return (
    <form className="grid gap-4" onSubmit={submit} noValidate>
      <Field id="task-prompt" label="What should the agent do?" error={errors.prompt}>
        <Textarea
          {...fieldControlProps("task-prompt", errors.prompt)}
          rows={4}
          disabled={importing}
          maxLength={PROMPT_MAX}
          className="max-h-60 min-h-24"
          placeholder="Add pagination to the audit log"
          value={prompt}
          onChange={(event) => {
            setPrompt(event.target.value);
            clear("prompt");
          }}
          onKeyDown={onPromptKeyDown}
        />
      </Field>

      <div className="-mt-3 flex min-w-0 flex-wrap items-center gap-1">
        <PromptLibrary
          text={prompt}
          onInsert={(value) => {
            setPrompt(prompt ? `${prompt}\n\n${value}` : value);
            document.getElementById("task-prompt")?.focus();
          }}
        />
        {!source && !hasLinks && !issueUrl && (
          <div className="grid min-w-0 gap-2">
            <input
              hidden
              type="file"
              aria-label="CLI transcript file"
              accept=".jsonl"
              ref={chatFile}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void previewChat(file);
              }}
            />
            {chat ? (
              <Field
                id="task-chat-context"
                label={chat.chat.source === "codex" ? "Codex context" : "Claude Code context"}
                error={invalidExcerpt}
                hint={
                  chat.truncated
                    ? `Showing the last ${SUMMARY_MAX} characters. Only this text goes with your first message.`
                    : "Review this excerpt before it goes with your first message."
                }
              >
                <Textarea
                  {...fieldControlProps("task-chat-context", invalidExcerpt, true)}
                  className="max-h-36"
                  value={chat.chat.context}
                  disabled={saving}
                  onChange={(event) =>
                    setChat({ ...chat, chat: { ...chat.chat, context: event.target.value } })
                  }
                />
                <Button
                  size="sm"
                  variant="ghost"
                  className="self-start"
                  disabled={saving}
                  onClick={() => {
                    setChat(null);
                    setExistingTaskId(null);
                    clear("prompt");
                  }}
                >
                  Remove chat
                </Button>
              </Field>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                className="h-auto min-h-8 max-w-full justify-self-start whitespace-normal text-muted-foreground hover:text-foreground"
                disabled={saving || reading}
                onClick={() => chatFile.current?.click()}
              >
                <FileInput aria-hidden />
                {reading ? "Reading chat…" : "Import Claude or Codex chat (.jsonl)"}
              </Button>
            )}
            {chatError && (
              <p role="alert" className="text-meta text-danger-foreground">
                {chatError}
              </p>
            )}
          </div>
        )}
      </div>
      {!source && !hasLinks && !chat && (
        <details className="group/issue min-w-0 text-ui" open={!!draft?.issueUrl}>
          <summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-md text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRight
              aria-hidden
              className="size-3.5 transition-transform group-open/issue:rotate-90"
            />
            <Link2 aria-hidden className="size-4" /> Import from an issue
          </summary>
          <div className="mt-2">
            <Field id="task-issue-url" label="Issue URL" labelNote="optional">
              <div className="flex gap-2">
                <Input
                  id="task-issue-url"
                  disabled={hasLinks || !!chat || reading}
                  value={issueUrl}
                  placeholder="https://github.com/owner/repo/issues/1"
                  onChange={(event) => {
                    setIssueUrl(event.target.value);
                    setImported(null);
                    setTitle("");
                    setTaskType("task");
                    importGeneration.current++;
                  }}
                />
                <Button
                  variant="outline"
                  disabled={importing || !projectId || !issueUrl.trim() || !projectConfig.data}
                  onClick={async () => {
                    const project = projects.find((entry) => entry.id === projectId);
                    if (!project || !projectConfig.data) return;
                    const generation = ++importGeneration.current;
                    setImporting(true);
                    setIssueError(null);
                    try {
                      const result = await api.tasks.importIssue(
                        projectId,
                        issueUrl,
                        projectConfig.data.revision,
                      );
                      if (generation !== importGeneration.current) return;
                      setImported({ id: result.id, projectId: result.projectId });
                      setTitle(result.title);
                      setPrompt(result.prompt);
                      setTaskType(result.taskType);
                    } catch (error) {
                      if (generation !== importGeneration.current) return;
                      setIssueError(error);
                      await reloadAfterConflict(error, client, {
                        queryKey: ["project-config", projectId],
                      });
                    } finally {
                      setImporting(false);
                    }
                  }}
                >
                  {importing ? "Importing…" : "Import"}
                </Button>
              </div>
              {issueError || (issueUrl.trim() && projectConfig.isError) ? (
                <div role="alert" className="text-meta text-danger-foreground">
                  <FailureMessage failure={describeFailure(issueError ?? projectConfig.error)} />
                  {projectConfig.isError && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void projectConfig.refetch()}
                    >
                      Reload project
                    </Button>
                  )}
                </div>
              ) : null}
            </Field>
          </div>
        </details>
      )}
      {(source || imported) && (
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
          <Field id="task-title" label="Title" error={errors.title}>
            <Input
              {...fieldControlProps("task-title", errors.title)}
              value={title}
              maxLength={TITLE_MAX}
              onChange={(event) => {
                setTitle(event.target.value);
                clear("title");
              }}
            />
          </Field>
          <Field id="task-type" label="Type">
            <Select value={taskType} onValueChange={(value) => setTaskType(value as TaskType)}>
              <SelectTrigger id="task-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="task">Task</SelectItem>
                <SelectItem value="bug">Bug</SelectItem>
                <SelectItem value="spike">Spike</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        </div>
      )}
      <div className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2">
        <Field id="task-project" label="Project" error={errors.projectId}>
          {projects.length === 0 ? (
            <div className="flex h-8 items-center justify-between gap-2 text-ui">
              <span className="text-muted-foreground">No project yet</span>
              <Button variant="outline" size="sm" onClick={openAddProject}>
                Add project
              </Button>
            </div>
          ) : (
            <Select
              value={projectId}
              onValueChange={(value) => {
                setProjectId(value);
                setLinked([]);
                setBaseRef("");
                setExistingBranch("");
                setImported(null);
                importGeneration.current++;
                clear("projectId");
              }}
            >
              <SelectTrigger
                {...fieldControlProps("task-project", errors.projectId)}
                className="w-full"
              >
                <SelectValue placeholder="Choose a project" />
              </SelectTrigger>
              <SelectContent>
                {projects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
        <AgentPicker
          id="task-agent"
          label="Agent"
          agents={agents}
          value={agentId}
          error={errors.agentId}
          projectId={projectId}
          onChange={(value) => {
            setAgentId(value);
            clear("agentId");
          }}
        />
      </div>

      {(hasLinks ||
        (projects.length > 1 &&
          projectId &&
          isolated &&
          !issueUrl &&
          !chat &&
          !reading &&
          !baseRef &&
          !reuseBranch &&
          !issueNumber)) && (
        <details className="group/linked min-w-0 text-ui">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-md py-1 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRight
              aria-hidden
              className="size-3.5 transition-transform group-open/linked:rotate-90"
            />
            <FolderPlus aria-hidden className="size-4" /> Link other projects
            {hasLinks ? ` · ${linked.length} selected` : ""}
          </summary>
          <p className="mt-1 text-meta text-muted-foreground">
            Each project gets this prompt and agent in a separate Git worktree.
          </p>
          <div className="mt-2 grid max-h-40 gap-1 overflow-y-auto p-1">
            {projects
              .filter((p) => p.id !== projectId)
              .map((p) => (
                <label
                  key={p.id}
                  htmlFor={`link-${p.id}`}
                  className="flex min-w-0 cursor-pointer items-center gap-2 rounded-sm py-1 hover:bg-accent"
                >
                  <Checkbox
                    id={`link-${p.id}`}
                    aria-label={`Link ${p.name}`}
                    checked={linked.includes(p.id)}
                    disabled={
                      saving || (!linked.includes(p.id) && linked.length >= MAX_LINKED_PROJECTS - 1)
                    }
                    onCheckedChange={(on) =>
                      setLinked((ids) =>
                        on === true ? [...ids, p.id] : ids.filter((id) => id !== p.id),
                      )
                    }
                  />
                  <span className="min-w-0 break-all">
                    {p.name} <span className="text-meta text-muted-foreground">{p.path}</span>
                  </span>
                </label>
              ))}
          </div>
          {hasLinks && (
            <Button variant="ghost" size="sm" disabled={saving} onClick={() => setLinked([])}>
              Clear linked projects
            </Button>
          )}
        </details>
      )}

      <div className="flex items-start gap-3">
        <Switch
          id="task-isolate"
          aria-labelledby="task-isolate-label"
          aria-describedby={errors.isolation ? "task-isolate-error" : "task-isolate-hint"}
          aria-invalid={errors.isolation ? true : undefined}
          className="mt-0.5"
          checked={isolated}
          disabled={isRepo === false || hasLinks}
          onCheckedChange={(checked) => {
            setIsolate(checked);
            clear("isolation");
          }}
        />
        <div className="flex min-w-0 flex-col gap-0.5">
          <label
            id="task-isolate-label"
            htmlFor="task-isolate"
            className="w-fit font-medium text-ui"
          >
            Work in a separate copy
          </label>
          {errors.isolation ? (
            <p id="task-isolate-error" className="text-meta text-danger-foreground">
              {errors.isolation}
            </p>
          ) : (
            <p id="task-isolate-hint" className="text-meta text-muted-foreground">
              {isolationHint}
            </p>
          )}
        </div>
      </div>

      {!hasLinks && (
        <details
          className="group/branch min-w-0 text-ui"
          open={
            !!(draft?.issueNumber || draft?.baseRef || draft?.reuseBranch || draft?.existingBranch)
          }
        >
          <summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-md py-1 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRight
              aria-hidden
              className="size-3.5 transition-transform group-open/branch:rotate-90"
            />
            <GitBranch aria-hidden className="size-4" />
            {isolated ? "Branch and issue" : "Link an issue"}
          </summary>
          <div className="mt-2 grid gap-3 rounded-lg border border-border bg-surface-2 p-3">
            {isolated && (
              <div className="grid gap-3">
                <div className="flex items-center gap-2">
                  <Switch
                    id="task-reuse"
                    checked={reuseBranch}
                    onCheckedChange={(value) => {
                      setReuseBranch(value);
                      setExistingBranch("");
                    }}
                  />
                  <label htmlFor="task-reuse" className="text-ui">
                    Reuse an existing branch
                  </label>
                </div>
                <Field
                  id={reuseBranch ? "task-existing" : "task-base"}
                  label={reuseBranch ? "Existing branch" : "Branch to start from"}
                  error={reuseBranch ? errors.existingBranch : errors.baseRef}
                >
                  <Select
                    value={(reuseBranch ? existingBranch : baseRef) || ":current"}
                    onValueChange={(value) => {
                      const branch = value === ":current" ? "" : value;
                      if (reuseBranch) setExistingBranch(branch);
                      else setBaseRef(branch);
                    }}
                    disabled={branches.isPending || branches.isError}
                  >
                    <SelectTrigger
                      id={reuseBranch ? "task-existing" : "task-base"}
                      className="w-full"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value=":current" disabled={reuseBranch}>
                        {branches.isPending
                          ? "Loading branches…"
                          : reuseBranch
                            ? "Choose a local branch"
                            : "Current branch"}
                      </SelectItem>
                      {(branches.data?.branches ?? []).map((branch) => (
                        <SelectItem key={branch} value={branch}>
                          {branch}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                {branches.isError && (
                  <div role="alert" className="text-ui text-danger-foreground">
                    Could not load branches.{" "}
                    <Button variant="ghost" onClick={() => void branches.refetch()}>
                      Try again
                    </Button>
                  </div>
                )}
              </div>
            )}
            <Field
              id="task-issue"
              label="Issue number"
              labelNote="optional"
              error={errors.issueNumber}
            >
              <Input
                id="task-issue"
                disabled={hasLinks}
                inputMode="numeric"
                placeholder="Issue number in this repository"
                value={issueNumber}
                onChange={(event) => {
                  setIssueNumber(event.target.value);
                  clear("issueNumber");
                }}
              />
            </Field>
          </div>
        </details>
      )}

      {errors.form && (
        <div role="alert" className="text-ui text-danger-foreground">
          <FailureMessage failure={{ message: errors.form, details: errors.details ?? null }} />
          {existingTaskId && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                onClose();
                navigate(`/tasks/${existingTaskId}`);
              }}
            >
              Open existing task
            </Button>
          )}
        </div>
      )}

      <DialogFooter className="sticky -bottom-5 z-10 -mx-5 -mb-5 items-center justify-between border-t border-border bg-popover px-5 py-4">
        <div className="flex items-center gap-2">
          <Switch id="task-start-now" checked={startNow} onCheckedChange={setStartNow} />
          <label htmlFor="task-start-now" className="cursor-pointer text-ui">
            Start now
          </label>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="lg" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            size="lg"
            disabled={saving || importing || reading}
            disabledReason={blocked}
          >
            {saving
              ? startNow
                ? "Starting…"
                : "Creating…"
              : hasLinks
                ? `${startNow ? "Start" : "Create"} in ${linked.length + 1} projects`
                : startNow
                  ? "Start task"
                  : "Create task"}
            {!saving && !blocked && (
              <Kbd className="hidden border-primary-foreground/20 bg-transparent text-primary-foreground/70 sm:inline-flex">
                ↵
              </Kbd>
            )}
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}
