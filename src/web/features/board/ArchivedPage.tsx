import type { Task } from "@shared/contracts";
import { codeSpan } from "@shared/pull-request";
import { ArchiveRestore, ArrowLeft } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { useCurrentProject } from "@/lib/current-project";
import { applyLocally, useStateQuery } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { useFindShortcut } from "@/lib/find-shortcut";
import { useGuardedAction } from "@/lib/guarded-action";
import { useKeepFocus } from "@/lib/keep-focus";
import { hasUnread } from "@/lib/task-read";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { IconButton } from "@/ui/icon-button";
import { InlineCode } from "@/ui/inline-code";
import { Input } from "@/ui/input";
import { PageHeader, Truncated } from "@/ui/layout";
import { EmptyState, ErrorState, ListSkeleton } from "@/ui/states";
import { StatusGlyph, statusLabel } from "@/ui/status";
import { UnreadMarker } from "@/ui/unread";
import { matchesFilter } from "./board-model";

const PAGE_SIZE = 50;

export function ArchivedPage() {
  const state = useStateQuery();
  const project = useCurrentProject();
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const page = useRef<HTMLDivElement>(null);
  useKeepFocus(page);
  useFindShortcut(
    page,
    useCallback(() => page.current?.querySelector<HTMLInputElement>("input")?.focus(), []),
  );
  const archived = (state.data?.tasks ?? []).filter(
    (task) =>
      task.projectId === project?.id && task.archivedAt !== null && task.parentTaskId === null,
  );
  const matches = archived
    .filter((task) => matchesFilter(task, { text: search, agentId: null }))
    .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));

  return (
    <div ref={page} className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title="Archived"
        action={
          <Button variant="ghost" asChild>
            <Link to="/board">
              <ArrowLeft />
              Board
            </Link>
          </Button>
        }
      />
      <div className="mx-auto flex min-h-0 w-full max-w-[768px] flex-1 flex-col gap-4 px-4 py-4 md:px-6">
        <Input
          type="search"
          aria-label="Search archived tasks"
          placeholder="Search archived tasks"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setLimit(PAGE_SIZE);
          }}
        />
        {state.isPending ? (
          <ListSkeleton rows={5} />
        ) : state.error ? (
          <ErrorState
            title="Could not load archived tasks"
            description={describeFailure(state.error).message}
            action={
              <Button variant="outline" onClick={() => void state.refetch()}>
                Try again
              </Button>
            }
          />
        ) : archived.length === 0 ? (
          <EmptyState headline="No archived tasks" description="Tasks you archive appear here." />
        ) : matches.length === 0 ? (
          <EmptyState
            headline="No matching tasks"
            actions={[
              <Button key="clear" variant="outline" onClick={() => setSearch("")}>
                Clear search
              </Button>,
            ]}
          />
        ) : (
          <div className="min-h-0 overflow-y-auto">
            <ul className="divide-y divide-border">
              {matches.slice(0, limit).map((task) => (
                <ArchivedRow key={task.id} task={task} reload={() => void state.refetch()} />
              ))}
            </ul>
            {matches.length > limit && (
              <Button
                className="mt-3"
                variant="ghost"
                onClick={() => setLimit((value) => value + PAGE_SIZE)}
              >
                Load more tasks
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ArchivedRow({ task, reload }: { task: Task; reload: () => void }) {
  const guard = useGuardedAction();
  const [failure, setFailure] = useState<Failure | null>(null);
  const restore = () =>
    guard.run(
      async () => {
        setFailure(null);
        const restored = await api.tasks.restore(task.id, task.revision);
        applyLocally({ t: "task.updated", task: restored });
        toast("Task restored", { description: task.title });
      },
      (error) => setFailure(describeFailure(error)),
    );
  return (
    <li data-focus-row={task.id} className="grid gap-2 py-3">
      <div className="flex min-w-0 items-center gap-3">
        <StatusGlyph status={task.status} attention={task.attention} />
        <Link
          className="min-w-0 flex-1 rounded-md font-medium text-ui hover:underline"
          to={`/tasks/${task.id}`}
        >
          <Truncated className="line-clamp-2 whitespace-normal break-words">{task.title}</Truncated>
          <span className="font-normal text-meta text-muted-foreground">
            {statusLabel(task.status, task.attention)}
          </span>
        </Link>
        <UnreadMarker unread={hasUnread(task)} />
        <IconButton
          label="Restore task"
          disabledReason={guard.busy ? "Restoring the task…" : undefined}
          onClick={() => void restore()}
        >
          <ArchiveRestore />
        </IconButton>
      </div>
      {failure && (
        <div role="alert" className="text-ui text-danger-foreground">
          <FailureMessage failure={failure} />
          {task.worktreePath && (
            <div className="min-w-0 break-words text-muted-foreground">
              <InlineCode text={codeSpan(task.worktreePath)} />
            </div>
          )}
          <Button variant="ghost" size="sm" onClick={reload}>
            Reload archived tasks
          </Button>
        </div>
      )}
    </li>
  );
}
