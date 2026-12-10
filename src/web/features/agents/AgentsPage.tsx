import type { Agent, Engine, Task } from "@shared/contracts";
import { Bot, MoreHorizontal, Pencil, Plus, Trash2, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { api } from "@/lib/api";
import {
  applyLocally,
  useAgents,
  useAllTasks,
  useEngines,
  useSettings,
  useStateQuery,
} from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { IconButton } from "@/ui/icon-button";
import { AgentAvatar, EngineGlyph, NameList } from "@/ui/identity";
import { PageHeader, Truncated } from "@/ui/layout";
import { Skeleton } from "@/ui/skeleton";
import { EmptyState, ErrorState } from "@/ui/states";
import { AgentEditor } from "./AgentEditor";
import { AUTONOMY, engineReadiness } from "./agent-form";

/**
 * Which editor is open, kept in the URL so other screens and the palette can link to it:
 * `?new=1` for a new agent, `?agent=<id>` for an existing one.
 */
function useEditorParam(): [string | "new" | null, (next: string | "new" | null) => void] {
  const [params, setParams] = useSearchParams();
  const current = params.get("new") === "1" ? "new" : params.get("agent");
  const set = useCallback(
    (next: string | "new" | null) =>
      setParams(
        (previous) => {
          const updated = new URLSearchParams(previous);
          updated.delete("new");
          updated.delete("agent");
          if (next === "new") updated.set("new", "1");
          else if (next) updated.set("agent", next);
          return updated;
        },
        { replace: next === null },
      ),
    [setParams],
  );
  return [current, set];
}

/** Every agent: who it is, the engine and model it runs on, and how freely it works. */
export function AgentsPage() {
  const state = useStateQuery();
  const agents = useAgents().data ?? [];
  const engines = useEngines().data ?? [];
  const tasks = useAllTasks().data ?? [];
  const [editing, setEditing] = useEditorParam();
  const [deleting, setDeleting] = useState<Agent | null>(null);

  const agent =
    editing && editing !== "new" ? (agents.find((a) => a.id === editing) ?? null) : null;
  const editorOpen = editing === "new" || agent !== null;

  // A link to an agent that no longer exists opens nothing; drop it from the address.
  useEffect(() => {
    if (state.isSuccess && editing && editing !== "new" && !agent) setEditing(null);
  }, [state.isSuccess, editing, agent, setEditing]);

  const sorted = [...agents].sort((a, b) => a.name.localeCompare(b.name));
  const newAgent = (
    <Button onClick={() => setEditing("new")}>
      <Plus />
      New agent
    </Button>
  );

  return (
    <>
      <PageHeader title="Agents" action={agents.length > 0 ? newAgent : undefined} />
      {state.isPending ? (
        <div role="status" aria-label="Loading agents" className={GRID}>
          {[0, 1, 2].map((key) => (
            <Skeleton key={key} className="h-32 rounded-lg" />
          ))}
        </div>
      ) : state.isError ? (
        <ErrorState
          title="Couldn't load agents"
          description="Vataha didn't answer. Check that it is still running, then try again."
          details={state.error.message}
          action={<Button onClick={() => void state.refetch()}>Try again</Button>}
        />
      ) : agents.length === 0 ? (
        <EmptyState
          visual={<Bot aria-hidden className="size-8 stroke-[1.5] text-muted-foreground" />}
          headline="No agents yet"
          description="An agent works on your tasks: it runs on an engine, with your instructions, and asks first or works freely."
          actions={[newAgent]}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ul aria-label="Agents" className={GRID}>
            {sorted.map((a) => (
              <AgentCard
                key={a.id}
                agent={a}
                engine={engines.find((e) => e.id === a.engineId)}
                taskCount={tasks.filter((t) => t.agentId === a.id).length}
                onOpen={() => setEditing(a.id)}
                onDelete={() => setDeleting(a)}
              />
            ))}
          </ul>
        </div>
      )}
      <AgentEditor
        open={editorOpen}
        agent={agent}
        agents={agents}
        engines={engines}
        onClose={() => setEditing(null)}
        onDelete={setDeleting}
      />
      <DeleteAgentDialog
        agent={deleting}
        tasks={tasks}
        onClose={() => setDeleting(null)}
        onDeleted={() => {
          setDeleting(null);
          setEditing(null);
        }}
      />
    </>
  );
}

const GRID = "grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3 p-6";

function AgentCard({
  agent,
  engine,
  taskCount,
  onOpen,
  onDelete,
}: {
  agent: Agent;
  engine: Engine | undefined;
  taskCount: number;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const readiness = engineReadiness(engine);
  const model = agent.model
    ? (engine?.models.find((m) => m.id === agent.model)?.name ?? agent.model)
    : "Engine default";
  const engineName = <bdi>{engine?.label ?? "Engine"}</bdi>;
  const problem =
    readiness.kind === "missing" ? (
      "Engine not set up"
    ) : readiness.kind === "not_installed" ? (
      <>{engineName} not installed</>
    ) : readiness.kind === "problem" ? (
      <>{engineName} needs attention</>
    ) : null;
  return (
    <li className="relative" data-agent={agent.name}>
      <button
        type="button"
        onClick={onOpen}
        className="flex h-full w-full cursor-pointer flex-col gap-3 rounded-lg border border-border bg-surface p-4 text-left transition-colors hover:border-muted-foreground/40 hover:bg-surface-2"
      >
        <span className="flex min-w-0 items-center gap-2.5 pr-8">
          <AgentAvatar name={agent.name} color={agent.color} size="lg" />
          <Truncated className="font-medium text-body">{agent.name}</Truncated>
        </span>
        <span className="flex min-w-0 items-center gap-2 text-ui text-muted-foreground">
          <EngineGlyph engineId={agent.engineId} size="sm" />
          <span className="truncate">
            <NameList parts={[engine?.label ?? agent.engineId, model]} />
          </span>
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
          <span className="text-foreground">
            {agent.autonomy === "free" ? "Works freely" : "Asks first"}
          </span>
          <span>
            {taskCount === 0 ? "No tasks yet" : `${taskCount} task${taskCount === 1 ? "" : "s"}`}
          </span>
          {problem && (
            <span className="inline-flex items-center gap-1 text-warning-foreground">
              <TriangleAlert aria-hidden className="size-3.5 stroke-[1.5]" />
              {problem}
            </span>
          )}
        </span>
        <span className="sr-only">{AUTONOMY[agent.autonomy].sentence}</span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton
            label={`More for ${agent.name}`}
            size="icon-sm"
            className="absolute top-3 right-3"
          >
            <MoreHorizontal />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={onOpen}>
            <Pencil />
            Edit
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={onDelete}>
            <Trash2 />
            Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

/**
 * Asks before deleting and says what happens, as the core does it: the agent's tasks keep
 * their history and lose their agent, and the default agent setting is cleared.
 */
function DeleteAgentDialog({
  agent,
  tasks,
  onClose,
  onDeleted,
}: {
  agent: Agent | null;
  tasks: readonly Task[];
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // Keep the name on screen while the dialog fades out after `agent` is cleared.
  const last = useRef(agent);
  if (agent) last.current = agent;
  const shown = last.current;
  const own = shown ? tasks.filter((task) => task.agentId === shown.id) : [];
  const settings = useSettings();
  const isDefault = shown !== null && settings.data?.defaultAgentId === shown.id;
  const refetchSettings = settings.refetch;

  useEffect(() => {
    if (!agent) return;
    setFailure(null);
    // Settings has no live frame; read the default agent again each time the dialog opens.
    void refetchSettings();
  }, [agent, refetchSettings]);

  const remove = async () => {
    if (!shown) return;
    setDeleting(true);
    setFailure(null);
    try {
      await api.agents.remove(shown.id);
      applyLocally({ t: "agent.removed", agentId: shown.id });
      onDeleted();
    } catch (error) {
      setFailure(describeFailure(error).message);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Dialog open={agent !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent role="alertdialog">
        <DialogHeader>
          <DialogTitle>
            Delete <bdi>{shown?.name}</bdi>?
          </DialogTitle>
          <DialogDescription>
            {own.length === 0 ? (
              <>
                No tasks use <bdi>{shown?.name}</bdi>.
              </>
            ) : (
              <>
                {own.length} task{own.length === 1 ? " uses" : "s use"} <bdi>{shown?.name}</bdi>.
                Its tasks keep their history. To start one again, choose another agent on the task's
                page.
              </>
            )}{" "}
            This can't be undone.
          </DialogDescription>
        </DialogHeader>
        {isDefault && (
          <p className="text-ui">It is the default agent; new tasks will need another one.</p>
        )}
        {failure && (
          <p role="alert" className="text-ui text-danger-foreground">
            {failure}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" size="lg" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" size="lg" onClick={() => void remove()} disabled={deleting}>
            {deleting ? "Deleting…" : "Delete agent"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
