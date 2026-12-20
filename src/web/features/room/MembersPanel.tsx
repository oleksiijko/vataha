import type { RoomWithMembers, Task } from "@shared/contracts";
import { UserMinus, UserPlus } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { api } from "@/lib/api";
import {
  applyLocally,
  queryClient,
  reloadAfterConflict,
  STATE_KEY,
  useAgents,
  useRooms,
  useTasks,
} from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
import { useKeepFocus } from "@/lib/keep-focus";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/ui/command";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { IconButton } from "@/ui/icon-button";
import { Truncated } from "@/ui/layout";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { LiveLine, StatusGlyph } from "@/ui/status";
import { MemberAvatar } from "./avatars";
import type { Directory, MemberInfo } from "./members";

/** Each member's task and how it is doing; opens the task. Adds tasks to the room. */
export function MembersPanel({ room, directory }: { room: RoomWithMembers; directory: Directory }) {
  const [removing, setRemoving] = useState<{ member: MemberInfo; revision: number } | null>(null);
  const root = useRef<HTMLElement>(null);
  const restoreFocus = useKeepFocus(root);
  return (
    <aside
      ref={root}
      aria-label="Members"
      className="flex min-h-0 w-full min-w-0 flex-1 flex-col border-border bg-surface xl:w-70 xl:shrink-0 xl:flex-none xl:border-l"
    >
      <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border pr-12 pl-4 xl:pr-3">
        <h2 className="text-title-sm">
          Members{" "}
          <span className="font-normal text-muted-foreground">{directory.members.length}</span>
        </h2>
        <AddMember room={room} />
      </div>
      {directory.members.length === 0 ? (
        <p className="px-4 py-6 text-ui text-muted-foreground">
          No members yet. Add a task, and its agent can read and post here.
        </p>
      ) : (
        <ul className="min-h-0 flex-1 overflow-y-auto p-2">
          {directory.members.map((member) => (
            <MemberRow
              key={member.taskId}
              member={member}
              onRemove={() => setRemoving({ member, revision: room.revision })}
            />
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title="Remove this member?"
        confirmLabel="Remove member"
        onFocusLost={restoreFocus}
        onConfirm={async () => {
          if (!removing) return;
          try {
            const updated = await api.rooms.removeMember(
              room.id,
              removing.member.taskId,
              removing.revision,
            );
            applyLocally({ t: "room.updated", room: updated });
          } catch (error) {
            await reloadAfterConflict(error, queryClient, { queryKey: STATE_KEY });
            throw error;
          }
        }}
      >
        <p>
          Remove @{removing?.member.handle} from “{room.name}”? The task and past messages stay. A
          running task is not stopped.
        </p>
      </ConfirmDialog>
    </aside>
  );
}

function MemberRow({ member, onRemove }: { member: MemberInfo; onRemove: () => void }) {
  const task = member.task;
  const body = (
    <>
      <MemberAvatar member={member} className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-1.5">
          {/* Both truncate; the handle takes at most half the line, so the name keeps the rest. */}
          <Truncated data-part="name" className="min-w-0 font-medium text-ui">
            {member.name}
          </Truncated>
          <Truncated
            data-part="handle"
            className="max-w-[calc(50%-0.375rem)] min-w-0 shrink-0 text-meta text-muted-foreground"
          >
            @{member.handle}
          </Truncated>
        </span>
        <Truncated className="text-meta text-muted-foreground">
          {task ? task.title : "This task is no longer available."}
        </Truncated>
        {task && (
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5">
            <StatusGlyph
              status={task.status}
              attention={task.attention}
              size={14}
              withLabel
              className="shrink-0 text-meta"
            />
            {task.status === "working" && (
              <LiveLine text={task.activity} lastEventAt={task.activityAt} />
            )}
            {task.archivedAt !== null && (
              <span className="text-meta text-muted-foreground">· Archived</span>
            )}
          </span>
        )}
      </span>
    </>
  );
  const bodyClass = "flex min-w-0 flex-1 items-start gap-2.5 rounded-md py-2 pl-2";
  return (
    <li
      className="flex items-start gap-1 rounded-md hover:bg-accent"
      data-member={member.handle}
      data-focus-row={member.taskId}
    >
      {task ? (
        <Link to={`/tasks/${task.id}`} className={bodyClass}>
          {body}
        </Link>
      ) : (
        <div className={bodyClass}>{body}</div>
      )}
      <IconButton
        label={`Remove @${member.handle} from the room`}
        size="icon-sm"
        className="mt-1"
        onClick={onRemove}
      >
        <UserMinus />
      </IconButton>
    </li>
  );
}

/** Picks an open task that is in no room and adds it. One member per request (the core's rule). */
function AddMember({ room }: { room: RoomWithMembers }) {
  const tasks = useTasks().data ?? [];
  const rooms = useRooms().data ?? [];
  const agents = useAgents().data ?? [];
  const [open, setOpen] = useState(false);
  const guard = useGuardedAction();
  const [adding, setAdding] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const candidates = [...tasks]
    .filter((task) => task.roomId !== room.id)
    .sort(
      (a, b) => Number(a.roomId !== null) - Number(b.roomId !== null) || b.updatedAt - a.updatedAt,
    );
  const roomName = (task: Task) => rooms.find((r) => r.id === task.roomId)?.name ?? "another room";
  const agentName = (task: Task) =>
    agents.find((agent) => agent.id === task.agentId)?.name ?? "No agent";

  const add = async (task: Task) => {
    if (guard.isRunning()) return;
    setAdding(task.id);
    setFailure(null);
    await guard.run(
      async () => {
        applyLocally({
          t: "room.updated",
          room: await api.rooms.addMember(room.id, {
            taskId: task.id,
            expectedRevision: room.revision,
          }),
        });
        setOpen(false);
      },
      async (error) => {
        setFailure(describeFailure(error).message);
        await reloadAfterConflict(error, queryClient, { queryKey: STATE_KEY });
      },
    );
    setAdding(null);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setFailure(null);
      }}
    >
      <PopoverTrigger asChild>
        <IconButton label="Add a task to the room" size="icon-sm">
          <UserPlus />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <Command loop>
          <CommandInput placeholder="Find a task…" aria-label="Find a task to add" />
          <CommandList>
            <CommandEmpty>
              {tasks.length === 0 ? "There are no open tasks." : "No task matches."}
            </CommandEmpty>
            <CommandGroup heading="Open tasks">
              {candidates.map((task) => {
                const elsewhere = task.roomId !== null;
                return (
                  <CommandItem
                    key={task.id}
                    value={`${task.title} ${task.id}`}
                    disabled={elsewhere || adding !== null}
                    onSelect={() => void add(task)}
                    className="h-auto min-h-9 py-1"
                  >
                    <StatusGlyph status={task.status} attention={task.attention} size={14} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <Truncated>{task.title}</Truncated>
                      <Truncated className="text-meta text-muted-foreground">
                        {elsewhere ? (
                          <>
                            In <bdi>{roomName(task)}</bdi> · a task joins one room
                          </>
                        ) : (
                          agentName(task)
                        )}
                      </Truncated>
                    </span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
        {failure && (
          <p
            role="alert"
            className="border-t border-border px-3 py-2 text-meta text-danger-foreground"
          >
            {failure}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
