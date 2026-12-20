import type { FlowGraph, Task } from "@shared/contracts";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useTaskActions } from "@/features/task/actions";
import { Composer, type ComposerHandle } from "@/features/task/Composer";
import { Conversation, type ConversationHandle } from "@/features/task/Conversation";
import { ConversationSkeleton, TaskSkeleton } from "@/features/task/skeletons";
import {
  buildBlocks,
  lastActivityAt,
  latestPlan,
  noticeOffers,
  pendingRequests,
  queueState,
  streamingItemId,
} from "@/features/task/transcript";
import { api } from "@/lib/api";
import { useAgents, useAllTasks, useEngines } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useSessionItems } from "@/lib/items";
import { Button } from "@/ui/button";
import { fieldClass } from "@/ui/input";
import { Truncated } from "@/ui/layout";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/ui/sheet";
import { EmptyState, ErrorState } from "@/ui/states";
import { itemsAt } from "../flows/replay";

const FullTaskChat = lazy(() =>
  import("../task/TaskPage").then((module) => ({ default: module.TaskChat })),
);

export function TaskChatSheet({
  taskId,
  opener = null,
  onFocusLost,
  blockId,
  taskIds = [],
  graph,
  at = null,
  onClose,
}: {
  taskId?: string | null;
  opener?: HTMLElement | null;
  onFocusLost?: () => boolean;
  blockId?: string | null;
  taskIds?: string[];
  graph?: FlowGraph;
  at?: number | null;
  onClose: () => void;
}) {
  const returnTo = useRef(opener);
  useEffect(() => {
    if (taskId) returnTo.current = opener;
  }, [taskId, opener]);
  const tasks = useAllTasks().data ?? [];
  const [chosen, setChosen] = useState("");
  const id = taskIds.includes(chosen) ? chosen : taskIds[0];
  const task = tasks.find((task) => task.id === id);
  const block = graph?.blocks.find((block) => block.id === blockId);
  return (
    <Sheet
      open={!!taskId || blockId != null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        className={taskId ? "w-[800px] gap-0 overflow-hidden p-0" : "gap-0 p-0 pt-4 sm:w-[760px]"}
        showCloseButton={!taskId}
        onCloseAutoFocus={(event) => {
          if (returnTo.current?.isConnected) {
            event.preventDefault();
            returnTo.current.focus({ preventScroll: true });
          } else if (onFocusLost?.()) event.preventDefault();
        }}
      >
        {taskId ? (
          <>
            <SheetTitle className="sr-only">Task chat</SheetTitle>
            <SheetDescription className="sr-only">
              Conversation, actions and task details.
            </SheetDescription>
            <Suspense fallback={<TaskSkeleton />}>
              <FullTaskChat taskId={taskId} onClose={onClose} />
            </Suspense>
          </>
        ) : (
          <>
            <div className="grid gap-2 border-b border-border px-4 pb-3 pr-12">
              <SheetTitle className="min-w-0">
                <Truncated>{block?.name ?? "Task chat"}</Truncated>
              </SheetTitle>
              <SheetDescription>
                {at === null
                  ? "Task conversation"
                  : `Replay · ${new Date(at).toLocaleTimeString()}`}
              </SheetDescription>
              {taskIds.length > 1 && (
                <select
                  aria-label="Task conversation"
                  className={`${fieldClass} h-8 px-2`}
                  value={id}
                  onChange={(event) => setChosen(event.target.value)}
                >
                  {taskIds.map((id, i) => (
                    <option key={id} value={id}>
                      {tasks.find((task) => task.id === id)?.title ?? `Task ${i + 1}`}
                    </option>
                  ))}
                </select>
              )}
              {task && at === null && (
                <Link
                  to={`/tasks/${task.id}`}
                  className="text-meta text-muted-foreground underline underline-offset-4"
                >
                  Open task
                </Link>
              )}
            </div>
            {task ? (
              <TaskChat key={task.id} task={task} at={at} />
            ) : (
              <EmptyState
                headline={taskIds.length ? "Task not found" : "No task chat at this moment"}
                description={
                  block?.type === "gate" ||
                  block?.type === "condition" ||
                  block?.type === "loop" ||
                  block?.type === "command"
                    ? "This block runs without an agent."
                    : undefined
                }
              />
            )}
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
function TaskChat({ task, at }: { task: Task; at: number | null }) {
  const agent = useAgents().data?.find((agent) => agent.id === task.agentId) ?? null;
  const engine = useEngines().data?.find((engine) => engine.id === agent?.engineId) ?? null;
  const actions = useTaskActions(task);
  const conversation = useRef<ConversationHandle>(null);
  const composer = useRef<ComposerHandle>(null);
  const fetchPage = useCallback(
    (before: number | undefined, signal: AbortSignal) =>
      api.tasks.items(task.id, { before }, signal),
    [task.id],
  );
  const session = useSessionItems({
    taskId: task.id,
    fetchPage,
  });
  // An earlier moment may be outside the newest page. Load backwards before calling it empty.
  useEffect(() => {
    if (
      at !== null &&
      session.hasMore &&
      !session.loadingOlder &&
      !session.olderError &&
      (!session.items.length || (session.items[0]?.createdAt ?? Infinity) > at)
    )
      void session.loadOlder();
  }, [
    at,
    session.hasMore,
    session.loadingOlder,
    session.olderError,
    session.items,
    session.loadOlder,
  ]);
  const items = at === null ? session.items : itemsAt(session.items, at);
  const streaming = at === null ? streamingItemId(items, task) : null;
  const blocks = buildBlocks(items, task, streaming);
  if (session.isLoading) return <ConversationSkeleton />;
  if (session.error)
    return (
      <ErrorState
        title="The chat could not be loaded"
        description={describeFailure(session.error).message}
        action={
          <Button variant="outline" onClick={() => void session.refetch()}>
            Try again
          </Button>
        }
      />
    );
  return (
    <>
      <Conversation
        handle={conversation}
        working={task.status === "working"}
        activity={task.activity}
        offers={noticeOffers(task)}
        blocks={blocks}
        readOnly={at !== null || task.archivedAt !== null}
        lastEventAt={lastActivityAt(items, task.activityAt)}
        hasMore={session.hasMore}
        loadOlder={session.loadOlder}
        loadingOlder={session.loadingOlder}
        olderError={session.olderError}
        header={
          !items.length ? (
            <p className="text-ui text-muted-foreground">
              {at === null ? "No messages yet." : "No completed messages at this moment."}
            </p>
          ) : undefined
        }
      />
      {at === null ? (
        <Composer
          handle={composer}
          task={task}
          agent={agent}
          engine={engine}
          items={items}
          requests={pendingRequests(items)}
          plan={latestPlan(items)}
          heldCount={
            items.filter(
              (item) => item.kind === "user_message" && queueState(item, task) === "held",
            ).length
          }
          actions={actions}
          onSent={() => conversation.current?.jumpToLatest()}
        />
      ) : (
        <p className="border-t border-border px-4 py-3 text-meta text-muted-foreground">
          Messages changed after this moment are hidden.
        </p>
      )}
    </>
  );
}
