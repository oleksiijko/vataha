import { type Agent, newTaskSchema, type State } from "@shared/contracts";
import { PROMPT_MAX } from "@shared/limits";
import { useQuery } from "@tanstack/react-query";
import type * as React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { toast } from "sonner";
import { getNewTaskDraft, openAddProject, saveNewTaskDraft } from "@/app/dialog-store";
import { api } from "@/lib/api";
import { useCurrentProject } from "@/lib/current-project";
import { applyLocally, useStateQuery } from "@/lib/data";
import { type FieldErrors, fieldErrorsFromApi, fieldErrorsFromIssues } from "@/lib/field-errors";
import { Button } from "@/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { FailureMessage, toastFailure } from "@/ui/failure";
import { Field, fieldControlProps } from "@/ui/field";
import { AgentAvatar } from "@/ui/identity";
import { Kbd } from "@/ui/kbd";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import { Switch } from "@/ui/switch";
import { Textarea } from "@/ui/textarea";

type NewTaskDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Preselected project; the current one otherwise. */
  projectId?: string;
};

/** "New task": the prompt, the agent, the project, whether to isolate it, start now. */
export function NewTaskDialog({ open, onOpenChange, projectId }: NewTaskDialogProps) {
  // The new task's card, when it is on the board being looked at: focus goes there on close.
  const newCard = useRef<string | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-lg"
        data-testid="new-task-dialog"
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

const FIELDS = ["prompt", "projectId", "agentId", "isolation"] as const;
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
  prompt: "task-prompt",
  projectId: "task-project",
  agentId: "task-agent",
  isolation: "task-isolate",
};

/** The agent the core would pick too: the last one used, else the only or first one. */
function defaultAgent(state: State | undefined): string {
  if (!state) return "";
  const exists = new Set(state.agents.map((agent) => agent.id));
  const last = [...state.tasks]
    .sort((a, b) => b.createdAt - a.createdAt)
    .find((task) => task.agentId !== null && exists.has(task.agentId));
  return last?.agentId ?? state.agents[0]?.id ?? "";
}

const ISOLATE_ON =
  "The agent works on its own branch in a separate copy, so your files stay as they are.";
const ISOLATE_OFF = "The agent works directly in the project folder.";
const NOT_A_REPO = "This folder is not a git repository, so the agent works in it directly.";

function NewTaskForm({
  projectId: preselected,
  onCreated,
  onClose,
}: {
  projectId?: string;
  /** The new task's id when its card is on the board being looked at, else null. */
  onCreated: (taskId: string | null) => void;
  onClose: () => void;
}) {
  const state = useStateQuery().data;
  const projects = state?.projects ?? [];
  const agents = state?.agents ?? [];
  const current = useCurrentProject();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const [restoredDraft] = useState(() => {
    try {
      return { draft: getNewTaskDraft(), failed: false };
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
  const [prompt, setPrompt] = useState(draft?.prompt ?? "");
  const [projectId, setProjectId] = useState(preselected ?? draft?.projectId ?? current?.id ?? "");
  const [agentId, setAgentId] = useState(() => draft?.agentId || defaultAgent(state));
  const [isolate, setIsolate] = useState(draft?.isolate ?? true);
  const [startNow, setStartNow] = useState(draft?.startNow ?? true);
  const [errors, setErrors] = useState<FieldErrors<TaskField>>({});
  const [saving, setSaving] = useState(false);

  // Closing by any means keeps the draft; creating the task drops it.
  useEffect(() => {
    if (restoredDraft.failed) warnDraftStorage();
    try {
      saveNewTaskDraft({ prompt, projectId, agentId, isolate, startNow });
    } catch {
      warnDraftStorage();
    }
  }, [prompt, projectId, agentId, isolate, startNow, restoredDraft.failed, warnDraftStorage]);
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

  const branches = useQuery({
    queryKey: ["project-branches", projectId],
    queryFn: ({ signal }) => api.projects.branches(projectId, signal),
    enabled: projectId !== "",
    staleTime: 30_000,
  });
  // A folder without commits cannot have a worktree either; unknown leaves it to the core.
  const isRepo = branches.data
    ? branches.data.current !== null || branches.data.branches.length > 0
    : null;
  const isolated = isRepo !== false && isolate;
  const isolationHint = isRepo === false ? NOT_A_REPO : isolated ? ISOLATE_ON : ISOLATE_OFF;

  const clear = (field: TaskField) =>
    setErrors((current) => ({ ...current, [field]: undefined, form: undefined }));

  const showErrors = (next: FieldErrors<TaskField>) => {
    setErrors(next);
    const first = FIELDS.find((field) => next[field] !== undefined);
    if (first) document.getElementById(CONTROL_ID[first])?.focus();
  };

  const blocked =
    projects.length === 0
      ? "Add a project first"
      : agents.length === 0
        ? "Create an agent first"
        : undefined;

  /** `start` false creates the task without starting it, whatever the switch says. */
  const create = async (start: boolean) => {
    if (saving || blocked) return;
    const parsed = newTaskSchema.safeParse({
      prompt,
      projectId,
      agentId: agentId || undefined,
      // Unknown repository: let the core choose, unless the user turned isolation off.
      isolation: isRepo === null ? (isolate ? undefined : "none") : isolated ? "worktree" : "none",
    });
    if (!parsed.success) {
      showErrors(fieldErrorsFromIssues(parsed.error.issues, FIELDS, REWRITE));
      return;
    }
    setSaving(true);
    try {
      const task = await api.tasks.create(parsed.data);
      applyLocally({ t: "task.updated", task });
      let started = false;
      if (start) {
        try {
          applyLocally({ t: "task.updated", task: await api.tasks.start(task.id) });
          started = true;
        } catch (error) {
          toastFailure("The task was created but did not start", error);
        }
      }
      try {
        saveNewTaskDraft(null);
      } catch {
        toast.error(
          "The task was created, but its saved draft could not be cleared. Clear it before creating another task.",
        );
      }
      const onBoard = pathname === "/board" && task.projectId === current?.id;
      onCreated(onBoard ? task.id : null);
      onClose();
      if (!onBoard && (started || !start)) {
        toast(started ? "Task started" : "Task created", {
          description: task.title,
          action: { label: "Open", onClick: () => navigate(`/tasks/${task.id}`) },
        });
      }
    } catch (error) {
      showErrors(fieldErrorsFromApi(error, FIELDS, placeRefusal));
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
          autoFocus
          rows={4}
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

      <div className="grid gap-4 sm:grid-cols-2">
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
        <Field id="task-agent" label="Agent" error={errors.agentId}>
          {agents.length === 0 ? (
            <div className="flex h-8 items-center justify-between gap-2 text-ui">
              <span className="text-muted-foreground">No agent yet</span>
              <Button variant="outline" size="sm" asChild>
                <Link to="/agents" onClick={onClose}>
                  Go to Agents
                </Link>
              </Button>
            </div>
          ) : (
            <AgentSelect
              agents={agents}
              value={agentId}
              error={errors.agentId}
              onChange={(value) => {
                setAgentId(value);
                clear("agentId");
              }}
            />
          )}
        </Field>
      </div>

      <div className="flex items-start gap-3">
        <Switch
          id="task-isolate"
          aria-labelledby="task-isolate-label"
          aria-describedby={errors.isolation ? "task-isolate-error" : "task-isolate-hint"}
          aria-invalid={errors.isolation ? true : undefined}
          className="mt-0.5"
          checked={isolated}
          disabled={isRepo === false}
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

      {errors.form && (
        <div role="alert" className="text-ui text-danger-foreground">
          <FailureMessage failure={{ message: errors.form, details: errors.details ?? null }} />
        </div>
      )}

      <DialogFooter className="items-center justify-between">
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
          <Button type="submit" size="lg" disabled={saving} disabledReason={blocked}>
            {saving
              ? startNow
                ? "Starting…"
                : "Creating…"
              : startNow
                ? "Start task"
                : "Create task"}
            {!saving && !blocked && (
              <Kbd className="border-primary-foreground/20 bg-transparent text-primary-foreground/70">
                ↵
              </Kbd>
            )}
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}

function AgentSelect({
  agents,
  value,
  error,
  onChange,
}: {
  agents: readonly Agent[];
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger {...fieldControlProps("task-agent", error)} className="w-full">
        <SelectValue placeholder="Choose an agent" />
      </SelectTrigger>
      <SelectContent>
        {agents.map((agent) => (
          <SelectItem key={agent.id} value={agent.id}>
            <span className="flex items-center gap-2">
              <AgentAvatar name={agent.name} color={agent.color} size="sm" />
              {agent.name}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
