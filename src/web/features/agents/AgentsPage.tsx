import type { Agent, Engine, State, Task } from "@shared/contracts";
import { nameIdentity, unusedName } from "@shared/names";
import { useQueryClient } from "@tanstack/react-query";
import {
  Bot,
  CircleCheck,
  Copy,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { autonomyLabel } from "@/features/settings/engine-status";
import { BundleActions } from "@/features/sharing/BundleActions";
import { ApiError, api } from "@/lib/api";
import {
  applyLocally,
  reloadAfterConflict,
  STATE_KEY,
  useAgents,
  useAllTasks,
  useEngines,
  useSettings,
  useStateQuery,
} from "@/lib/data";
import { useKeepFocus } from "@/lib/keep-focus";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { toastFailure } from "@/ui/failure";
import { IconButton } from "@/ui/icon-button";
import { AgentAvatar, EngineGlyph, NameList } from "@/ui/identity";
import { PageHeader, Truncated } from "@/ui/layout";
import { Skeleton } from "@/ui/skeleton";
import { EmptyState, ErrorState } from "@/ui/states";
import { AgentEditor } from "./AgentEditor";
import { type AgentDraft, draftFrom, engineReadiness } from "./agent-form";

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
  const [copying, setCopying] = useState<AgentDraft | undefined>();
  const [deleting, setDeleting] = useState<Agent | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const restoreFocus = useKeepFocus(page);

  const agent =
    editing && editing !== "new" ? (agents.find((a) => a.id === editing) ?? null) : null;
  const editorOpen = editing === "new" || agent !== null;

  // A link to an agent that no longer exists opens nothing; drop it from the address.
  useEffect(() => {
    if (state.isSuccess && editing && editing !== "new" && !agent) setEditing(null);
  }, [state.isSuccess, editing, agent, setEditing]);

  const duplicate = (source: Agent) => {
    try {
      const names = new Set(agents.map((item) => nameIdentity(item.name)));
      const name = unusedName(source.name, names, "copy");
      setCopying({ ...draftFrom(source), name });
      setEditing("new");
    } catch (error) {
      toastFailure("Could not duplicate the agent", error);
    }
  };
  const sorted = [...agents].sort((a, b) => a.name.localeCompare(b.name));
  const newAgent = (
    <Button
      onClick={() => {
        setCopying(undefined);
        setEditing("new");
      }}
    >
      <Plus />
      New agent
    </Button>
  );

  return (
    <div ref={page} className="contents">
      <PageHeader
        title="Agents"
        action={
          <div className="flex gap-2">
            <BundleActions />
            {agents.length > 0 && newAgent}
          </div>
        }
      />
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
          description="Choose a coding tool, set permissions and give your agent instructions."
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
                onDuplicate={() => duplicate(a)}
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
        initialDraft={copying}
        onClose={() => {
          setEditing(null);
          setCopying(undefined);
        }}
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
        onFocusLost={restoreFocus}
      />
    </div>
  );
}

const GRID = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-4 p-4 md:p-6";

function AgentCard({
  agent,
  engine,
  taskCount,
  onOpen,
  onDelete,
  onDuplicate,
}: {
  agent: Agent;
  engine: Engine | undefined;
  taskCount: number;
  onOpen: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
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
    ) : readiness.kind === "signed_out" ? (
      <>{engineName} not signed in</>
    ) : readiness.kind === "problem" ? (
      <>{engineName} needs attention</>
    ) : null;
  return (
    <li className="relative" data-agent={agent.name} data-focus-row={agent.id}>
      <button
        type="button"
        onClick={onOpen}
        className="flex h-full w-full cursor-pointer flex-col gap-3 rounded-lg border border-border bg-surface p-4 text-left transition-colors hover:border-muted-foreground/40 hover:bg-surface-2"
      >
        <span className="flex min-w-0 items-center gap-2.5 pr-8">
          <AgentAvatar name={agent.name} color={agent.color} size="lg" />
          <Truncated className="text-title-sm">{agent.name}</Truncated>
        </span>
        <span className="flex min-w-0 items-center gap-2 text-ui text-muted-foreground">
          <EngineGlyph engineId={engine?.account?.engineId ?? agent.engineId} size="sm" />
          <Truncated>
            <NameList
              parts={[
                engine?.label ?? agent.engineId,
                model,
                ...(agent.engineMode ? [agent.engineMode] : []),
              ]}
            />
          </Truncated>
        </span>
        <span className="mt-auto flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border pt-3 text-meta text-muted-foreground">
          <span className="text-foreground">{autonomyLabel(agent.autonomy, engine?.driver)}</span>
          <span>
            {taskCount === 0 ? "No tasks yet" : `${taskCount} task${taskCount === 1 ? "" : "s"}`}
          </span>
          {readiness.kind === "ready" && (
            <span className="ml-auto inline-flex items-center gap-1 text-success-foreground">
              <CircleCheck aria-hidden className="size-3.5" /> Ready
            </span>
          )}
          {readiness.kind === "unchecked" && <span className="ml-auto">Not checked</span>}
          {problem && (
            <span className="inline-flex items-center gap-1 text-warning-foreground">
              <TriangleAlert aria-hidden className="size-3.5 stroke-[1.5]" />
              {problem}
            </span>
          )}
        </span>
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
          <DropdownMenuItem onSelect={onDuplicate}>
            <Copy />
            Duplicate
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
  onFocusLost,
}: {
  agent: Agent | null;
  tasks: readonly Task[];
  onClose: () => void;
  onDeleted: () => void;
  onFocusLost: () => boolean;
}) {
  // Keep the name on screen while the dialog fades out after `agent` is cleared.
  const last = useRef(agent);
  if (agent) last.current = agent;
  const client = useQueryClient();
  const [reloaded, setReloaded] = useState<Agent | null>(null);
  useEffect(() => {
    if (!agent) setReloaded(null);
  }, [agent]);
  const shown = reloaded ?? last.current;
  const own = shown ? tasks.filter((task) => task.agentId === shown.id) : [];
  const settings = useSettings();
  const isDefault = shown !== null && settings.data?.defaultAgentId === shown.id;
  const refetchSettings = settings.refetch;

  useEffect(() => {
    // Settings has no live frame; read the default agent again each time the dialog opens.
    if (agent) void refetchSettings();
  }, [agent, refetchSettings]);

  const name = <bdi>{shown?.name}</bdi>;
  return (
    <ConfirmDialog
      open={agent !== null}
      onOpenChange={(open) => !open && onClose()}
      title={<>Delete {name}?</>}
      confirmLabel="Delete agent"
      onFocusLost={onFocusLost}
      onConfirm={async () => {
        if (!shown) return;
        try {
          await api.agents.remove(shown.id, shown.revision);
        } catch (error) {
          await reloadAfterConflict(error, client, { queryKey: STATE_KEY });
          if (error instanceof ApiError && error.status === 409) {
            setReloaded(
              client
                .getQueryData<State>(STATE_KEY)
                ?.agents.find((entry) => entry.id === shown.id) ?? null,
            );
          }
          throw error;
        }
        applyLocally({ t: "agent.removed", agentId: shown.id });
        onDeleted();
      }}
    >
      <p>
        {own.length === 0 ? (
          <>No tasks use {name}.</>
        ) : (
          <>
            {own.length} task{own.length === 1 ? " uses" : "s use"} {name}. Its tasks keep their
            history. To start one again, choose another agent on the task's page.
          </>
        )}{" "}
        This can't be undone.
      </p>
      {isDefault && <p>It is the default agent; new tasks will need another one.</p>}
      {reloaded && <p>The latest agent is shown. Review it before deleting.</p>}
    </ConfirmDialog>
  );
}
