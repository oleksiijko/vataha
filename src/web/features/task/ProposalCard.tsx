import type { ProposalItem, SetupOperation, SetupView } from "@shared/contracts";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BotIcon,
  CheckIcon,
  CircleAlertIcon,
  FolderIcon,
  GitBranchIcon,
  ListTodoIcon,
  MessagesSquareIcon,
  PlugIcon,
  Settings2Icon,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { Link } from "react-router";
import { autonomyLabel } from "@/features/settings/engine-status";
import { api } from "@/lib/api";
import {
  readAgain,
  reloadAfterConflict,
  SETUP_PROPOSALS_KEY,
  STATE_KEY,
  useStateQuery,
} from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
import { foldItemFrame, type ItemsView } from "@/lib/items";
import { useKeepFocus } from "@/lib/keep-focus";
import { foldSetupFrame, SETUP_KEY } from "@/lib/setup-store";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import { FailureMessage } from "@/ui/failure";
import { IconButton } from "@/ui/icon-button";
import { InlineCode } from "@/ui/inline-code";
import { Truncated } from "@/ui/layout";
import { Switch } from "@/ui/switch";
import { FlowProposalDetails } from "./FlowProposalDetails";
import { ProposalEditor } from "./ProposalEditor";
import {
  OP_LABEL,
  PROPOSAL_STATUS,
  proposalHref,
  proposalItemName,
  selectedItems,
} from "./proposals";

const GLYPH = {
  add_project: FolderIcon,
  create_agent: BotIcon,
  create_task: ListTodoIcon,
  create_flow: GitBranchIcon,
  create_room: MessagesSquareIcon,
  set_project_commands: Settings2Icon,
  add_connection: PlugIcon,
};

/** One consent card in Home and task history. The proposal id identifies the shown plan. */
export function ProposalCard({
  item,
  readOnly = false,
}: {
  item: ProposalItem;
  readOnly?: boolean;
}) {
  const client = useQueryClient();
  const state = useStateQuery().data;
  const [draft, setDraft] = useState(item.items);
  const [draftRevision] = useState(item.revision);
  const pending = item.status === "pending" && !readOnly;
  const operations = pending ? draft : item.items;
  const names = new Map([
    ...(state?.projects ?? []).map((project) => [project.id, project.name] as const),
    ...(state?.agents ?? []).map((agent) => [agent.id, agent.name] as const),
    ...(state?.tasks ?? []).map((task) => [task.id, task.title] as const),
    ...Object.values(item.agentSnapshots ?? {}).map((agent) => [agent.id, agent.name] as const),
    ...operations.map((operation) => [operation.ref, proposalItemName(operation)] as const),
  ]);
  const guard = useGuardedAction();
  const root = useRef<HTMLDivElement>(null);
  useKeepFocus(root);
  const id = useId();
  const [checked, setChecked] = useState(() => new Set(item.items.map((op) => op.ref)));
  const [ordered, setOrdered] = useState(item.breakDown?.runInOrder ?? false);
  const [error, setError] = useState<Failure | null>(null);
  const chosen = selectedItems({ ...item, items: draft }, checked);
  const runInOrder = pending ? ordered : (item.breakDown?.runInOrder ?? false);
  const incomplete = chosen.some((operation) => operation.op === "create_flow" && !operation.graph);
  const flowResult = runInOrder
    ? item.results?.find((result) => result.target === "flow")
    : undefined;
  const flowHref = flowResult ? proposalHref(flowResult) : null;
  const results = new Map(item.results?.map((result) => [result.ref, result]));
  const answer = (decision: "apply" | "dismiss") =>
    guard.run(
      async () => {
        setError(null);
        const { proposal } = await api.requests.answerProposal(
          item.proposalId,
          decision === "apply"
            ? {
                decision,
                expectedRevision: draftRevision,
                items: chosen,
                ...(item.breakDown ? { runInOrder } : {}),
              }
            : { decision, expectedRevision: item.revision },
        );
        const frame = { t: "item.upsert" as const, item: proposal };
        client.setQueryData<SetupView>(SETUP_KEY, (view) =>
          view ? foldSetupFrame(view, frame) : view,
        );
        client.setQueriesData<ItemsView>({ queryKey: ["items"] }, (view) =>
          view?.items.some((entry) => entry.id === proposal.id) ? foldItemFrame(view, frame) : view,
        );
        await readAgain(client, { queryKey: SETUP_KEY });
        await readAgain(client, { queryKey: SETUP_PROPOSALS_KEY });
        await readAgain(client, { queryKey: STATE_KEY });
      },
      async (failure) => {
        setError(describeFailure(failure));
        try {
          await reloadAfterConflict(failure, client, {
            predicate: ({ queryKey }) =>
              queryKey[0] === SETUP_KEY[0] ||
              queryKey[0] === SETUP_PROPOSALS_KEY[0] ||
              queryKey[0] === "items",
          });
        } catch (reloadError) {
          setError(describeFailure(reloadError));
        }
      },
    );

  return (
    <div
      ref={root}
      id={`proposal-${item.proposalId}`}
      tabIndex={-1}
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-surface p-3"
      data-item-kind="proposal"
      data-focus-row={item.proposalId}
    >
      <h3 className="text-body font-medium whitespace-pre-wrap break-words">{item.summary}</h3>
      {item.breakDown && (
        <div className="space-y-2 text-ui">
          {pending && (
            <label htmlFor={`${id}-ordered`} className="flex items-center gap-2">
              <Switch
                id={`${id}-ordered`}
                checked={runInOrder}
                disabled={guard.busy}
                onCheckedChange={setOrdered}
              />
              Run in order
            </label>
          )}
          <p>
            {runInOrder
              ? `A flow with ${pending ? chosen.length : item.items.length} steps, run in order`
              : `${pending ? chosen.length : item.items.length} tasks`}
          </p>
          {pending && item.breakDown.taskId && (
            <p className="text-warning-foreground">The original task will be archived.</p>
          )}
        </div>
      )}
      <section
        className="max-h-120 overflow-y-auto"
        aria-label="Plan items"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable plan details need keyboard access
        tabIndex={0}
      >
        <ul className="divide-y divide-border">
          {operations.map((op, index) => {
            const Icon = runInOrder ? GitBranchIcon : GLYPH[op.op];
            const name = proposalItemName(op);
            const result = results.get(op.ref);
            const href = result ? proposalHref(result) : null;
            const made = result?.status === "created" || result?.status === "updated";
            return (
              <li key={op.ref} className="py-2 first:pt-0 last:pb-0">
                <div className="flex min-w-0 items-center gap-2">
                  {pending ? (
                    <Checkbox
                      id={`${id}-${op.ref}`}
                      checked={checked.has(op.ref)}
                      disabled={guard.busy}
                      aria-label={`Include ${name}`}
                      onCheckedChange={(value) => {
                        if (guard.isRunning()) return;
                        setChecked((previous) => {
                          const next = new Set(previous);
                          if (value === true) next.add(op.ref);
                          else next.delete(op.ref);
                          return next;
                        });
                      }}
                    />
                  ) : made ? (
                    <CheckIcon aria-label="Created" className="size-4 shrink-0 text-success" />
                  ) : result?.status === "failed" ? (
                    <CircleAlertIcon aria-label="Failed" className="size-4 shrink-0 text-danger" />
                  ) : null}
                  <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <label
                      htmlFor={pending ? `${id}-${op.ref}` : undefined}
                      className="block text-ui"
                    >
                      <Truncated>{name}</Truncated>
                    </label>
                    <span className="text-meta text-muted-foreground">
                      {runInOrder ? "Flow step · Write access" : OP_LABEL[op.op]}
                    </span>
                  </div>
                  {pending && (
                    <>
                      <IconButton
                        label={`Move ${name} up`}
                        size="icon-sm"
                        disabledReason={
                          guard.busy ? "Answering…" : index === 0 ? "Already first" : undefined
                        }
                        onClick={() =>
                          setDraft((items) => {
                            const previous = items[index - 1];
                            return previous ? items.toSpliced(index - 1, 2, op, previous) : items;
                          })
                        }
                      >
                        <ArrowUpIcon />
                      </IconButton>
                      <IconButton
                        label={`Move ${name} down`}
                        size="icon-sm"
                        disabledReason={
                          guard.busy
                            ? "Answering…"
                            : index === operations.length - 1
                              ? "Already last"
                              : undefined
                        }
                        onClick={() =>
                          setDraft((items) => {
                            const next = items[index + 1];
                            return next ? items.toSpliced(index, 2, next, op) : items;
                          })
                        }
                      >
                        <ArrowDownIcon />
                      </IconButton>
                    </>
                  )}
                  {href && !runInOrder && (
                    <Link
                      to={href}
                      aria-label={`Open ${name}`}
                      className="shrink-0 rounded-sm text-ui underline underline-offset-4"
                    >
                      Open
                    </Link>
                  )}
                  {result?.status === "skipped" && <Badge variant="outline">Skipped</Badge>}
                </div>
                <details className="mt-1 pl-6 text-meta text-muted-foreground">
                  <summary className="w-fit cursor-pointer rounded-sm">
                    Review {runInOrder ? "step" : OP_LABEL[op.op].toLowerCase()}
                  </summary>
                  <div className="mt-2 space-y-2 text-ui text-foreground whitespace-pre-wrap break-words">
                    <p>{name}</p>
                    <OperationDetails
                      op={op}
                      runInOrder={runInOrder}
                      item={item}
                      operations={operations}
                      names={names}
                      engineName={
                        op.op === "create_agent"
                          ? state?.engines.find((engine) => engine.id === op.engineId)?.label
                          : undefined
                      }
                    />
                  </div>
                </details>
                {pending && (
                  <details className="mt-2 pl-6 text-ui">
                    <summary className="w-fit cursor-pointer rounded-sm">
                      Edit {OP_LABEL[op.op].toLowerCase()}
                    </summary>
                    <fieldset disabled={guard.busy} className="mt-2 grid min-w-0 gap-2">
                      <ProposalEditor
                        operation={op}
                        breakDown={Boolean(item.breakDown)}
                        onChange={(next) =>
                          setDraft((items) =>
                            items.map((entry) => (entry.ref === op.ref ? next : entry)),
                          )
                        }
                      />
                    </fieldset>
                  </details>
                )}
                {pending && op.op === "create_task" && op.start && !runInOrder && (
                  <p className="mt-1 pl-6 text-meta text-warning-foreground">
                    Starts after confirmation
                  </p>
                )}
                {result?.error && (
                  <div role="alert" className="mt-2 text-ui text-danger-foreground">
                    <InlineCode text={result.error} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      {pending ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabledReason={
              guard.busy
                ? "Answering this plan…"
                : incomplete
                  ? "Ask the assistant for a new plan with flow details"
                  : chosen.length === 0
                    ? "Select an item first"
                    : undefined
            }
            onClick={(event) => {
              event.currentTarget.focus();
              if (event.detail <= 1) void answer("apply");
            }}
          >
            {guard.busy
              ? "Answering…"
              : runInOrder
                ? "Create flow"
                : item.breakDown
                  ? `Create ${chosen.length} ${chosen.length === 1 ? "task" : "tasks"}`
                  : `Create ${chosen.length} ${chosen.length === 1 ? "item" : "items"}`}
          </Button>
          <Button
            variant="link"
            disabledReason={guard.busy ? "Answering this plan…" : undefined}
            onClick={(event) => {
              event.currentTarget.focus();
              if (event.detail <= 1) void answer("dismiss");
            }}
          >
            Not now
          </Button>
        </div>
      ) : (
        <p role="status" className="text-meta text-muted-foreground">
          {item.status === "pending" ? "Not answered." : PROPOSAL_STATUS[item.status]}
        </p>
      )}
      {flowHref && (
        <Link to={flowHref} className="w-fit rounded-sm text-ui underline underline-offset-4">
          Open flow
        </Link>
      )}
      {error && !pending && JSON.stringify(draft) !== JSON.stringify(item.items) && (
        <details className="text-ui">
          <summary className="cursor-pointer">Your unapplied edits</summary>
          <ol className="mt-2 grid gap-3">
            {draft.map((operation) => (
              <li key={operation.ref}>
                <p className="font-medium">{proposalItemName(operation)}</p>
                <OperationDetails
                  op={operation}
                  item={item}
                  operations={draft}
                  names={names}
                  engineName={undefined}
                  runInOrder={ordered}
                />
              </li>
            ))}
          </ol>
        </details>
      )}
      {error && (
        <div role="alert" className="rounded-md bg-danger-tint p-2 text-ui text-danger-foreground">
          <FailureMessage failure={error} />
        </div>
      )}
    </div>
  );
}

function OperationDetails({
  op,
  item,
  operations,
  names,
  engineName,
  runInOrder,
}: {
  op: SetupOperation;
  item: ProposalItem;
  operations: SetupOperation[];
  names: ReadonlyMap<string, string>;
  engineName: string | undefined;
  runInOrder: boolean;
}) {
  switch (op.op) {
    case "add_project":
      return (
        <>
          <p className="font-mono text-mono">{op.path}</p>
          {op.setupCommand && (
            <p>
              Setup: <InlineCode literal copy text={op.setupCommand} />
            </p>
          )}
          {op.checkCommand && (
            <p>
              Check: <InlineCode literal copy text={op.checkCommand} />
            </p>
          )}
        </>
      );
    case "set_project_commands":
      return (
        <>
          <p>Project: {names.get(op.project) ?? "Unavailable project"}</p>
          {op.setupCommand !== undefined && (
            <p>
              Setup: <InlineCode literal copy text={op.setupCommand ?? "none"} />
            </p>
          )}
          {op.checkCommand !== undefined && (
            <p>
              Check: <InlineCode literal copy text={op.checkCommand ?? "none"} />
            </p>
          )}
        </>
      );
    case "create_agent":
      return (
        <>
          <p>Engine: {engineName ?? op.engineId}</p>
          <p>
            {op.autonomy === "free" ? "Works freely" : "Asks first"}
            {op.model ? ` · ${op.model}` : ""}
            {op.engineMode ? ` · ${op.engineMode}` : ""}
          </p>
          {op.instructions && <p>{op.instructions}</p>}
        </>
      );
    case "create_task": {
      const proposed = operations.find((operation) => operation.ref === op.agent);
      const agent =
        proposed?.op === "create_agent"
          ? proposed
          : op.agent
            ? item.agentSnapshots?.[op.agent]
            : undefined;
      return (
        <>
          <p>{op.prompt}</p>
          {!runInOrder && (
            <>
              <p>Project: {names.get(op.project) ?? "Unavailable project"}</p>
              <p>
                {op.isolation === "worktree"
                  ? "Isolated worktree"
                  : op.isolation === "none"
                    ? "Project folder"
                    : "Automatic workspace"}
                {op.baseRef ? ` · ${op.baseRef}` : ""}
              </p>
            </>
          )}
          {agent && (
            <p>
              {agent.name} · {autonomyLabel(agent.autonomy ?? "ask")}
            </p>
          )}
          {agent && (
            <>
              <p>
                Engine: {agent.engineId}
                {agent.model ? ` · ${agent.model}` : ""}
                {agent.engineMode ? ` · ${agent.engineMode}` : ""}
              </p>
              {agent.instructions && <p>{agent.instructions}</p>}
            </>
          )}
          {runInOrder && <p>Runs as a step when you run the flow.</p>}
          {!runInOrder && !op.start && <p>Created in To do.</p>}
        </>
      );
    }
    case "create_flow":
      return op.graph ? (
        <FlowProposalDetails graph={op.graph} names={names} />
      ) : (
        <p>Ask the assistant for a new plan to review this template's steps.</p>
      );
    case "create_room":
      return op.tasks.length ? (
        <ul className="list-inside list-disc">
          {op.tasks.map((task) => (
            <li key={task}>{names.get(task) ?? "Unavailable task"}</li>
          ))}
        </ul>
      ) : (
        <p>No tasks in the room yet.</p>
      );
    case "add_connection":
      return (
        <>
          {op.connection.transport === "http" ? (
            <p className="font-mono text-mono">{op.connection.url}</p>
          ) : (
            <>
              <p>
                Command: <InlineCode literal copy text={op.connection.command} />
              </p>
              <ol aria-label="Arguments" className="list-inside list-decimal space-y-1">
                {op.connection.args.map((argument, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: argv positions are meaningful, including repeated values
                  <li key={index}>
                    Argument {index + 1}: <InlineCode literal text={argument} />
                    {argument === "" && " (empty)"}
                  </li>
                ))}
              </ol>
            </>
          )}
          <p>Configure connection values in Settings.</p>
        </>
      );
  }
}
