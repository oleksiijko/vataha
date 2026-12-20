import type { Task } from "@shared/contracts";
import { NAME_MAX } from "@shared/limits";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "@/lib/api";
import { applyLocally, useAgents, useProjects, useRooms, useTasks } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { cn } from "@/lib/utils";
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
import { NameList } from "@/ui/identity";
import { Input } from "@/ui/input";
import { Truncated } from "@/ui/layout";
import { StatusGlyph } from "@/ui/status";

/** The core's cap on the tasks a new room starts with (`newRoomSchema`). */
const MAX_TASKS = 20;

type CreateRoomDialogProps = { open: boolean; onOpenChange: (open: boolean) => void };

/** "New room": a name and the tasks whose agents will talk there. Opens the room when made. */
export function CreateRoomDialog({ open, onOpenChange }: CreateRoomDialogProps) {
  const navigate = useNavigate();
  const tasks = useTasks().data ?? [];
  const rooms = useRooms().data ?? [];
  const agents = useAgents().data ?? [];
  const projects = useProjects().data ?? [];
  const nameId = useId();
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [nameError, setNameError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const stillOpen = useRef(open);
  stillOpen.current = open;

  useEffect(() => {
    if (!open) return;
    setName("");
    setPicked(new Set());
    setNameError(null);
    setFailure(null);
  }, [open]);

  const roomName = (roomId: string) => rooms.find((room) => room.id === roomId)?.name ?? "a room";
  const agentName = (task: Task) => agents.find((agent) => agent.id === task.agentId)?.name;
  const projectName = (task: Task) =>
    projects.length > 1 ? projects.find((p) => p.id === task.projectId)?.name : undefined;
  const sorted = [...tasks].sort((a, b) => b.updatedAt - a.updatedAt);
  const full = picked.size >= MAX_TASKS;

  const toggle = (taskId: string, on: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      if (on) next.add(taskId);
      else next.delete(taskId);
      return next;
    });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed === "") return setNameError("Name the room.");
    if ([...trimmed].length > NAME_MAX) return setNameError(`Use at most ${NAME_MAX} characters.`);
    setNameError(null);
    setFailure(null);
    setSaving(true);
    try {
      const room = await api.rooms.create({ name: trimmed, taskIds: [...picked] });
      applyLocally({ t: "room.updated", room });
      // Cancelled while the request was out: the room exists, but don't move the user.
      if (!stillOpen.current) return;
      onOpenChange(false);
      navigate(`/rooms/${room.id}`);
    } catch (error) {
      setFailure(describeFailure(error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>New room</DialogTitle>
            <DialogDescription>
              The agents on the tasks you pick can talk to each other here.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-1.5">
            <label htmlFor={nameId} className="font-medium text-ui">
              Name
            </label>
            <Input
              id={nameId}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="API change"
              autoComplete="off"
              aria-invalid={nameError !== null || undefined}
              aria-describedby={nameError ? `${nameId}-error` : undefined}
            />
            {nameError && (
              <p id={`${nameId}-error`} className="text-meta text-danger-foreground">
                {nameError}
              </p>
            )}
          </div>

          <fieldset className="grid gap-1.5">
            <legend className="mb-1.5 flex w-full items-baseline justify-between gap-2 font-medium text-ui">
              Members
              <span className="font-normal text-meta text-muted-foreground">
                {picked.size > 0 ? `${picked.size} picked · ` : ""}a task joins one room
              </span>
            </legend>
            {sorted.length === 0 ? (
              <p className="rounded-lg border border-border border-dashed px-3 py-4 text-center text-ui text-muted-foreground">
                No open tasks yet. Make the room now and add tasks to it later.
              </p>
            ) : (
              <ul className="max-h-64 overflow-y-auto rounded-lg border border-border p-1">
                {sorted.map((task) => {
                  const inRoom = task.roomId !== null;
                  const checked = picked.has(task.id);
                  const disabled = inRoom || (full && !checked);
                  const why = inRoom
                    ? `In ${roomName(task.roomId ?? "")}`
                    : full && !checked
                      ? `A new room starts with at most ${MAX_TASKS} tasks`
                      : null;
                  return (
                    <li
                      key={task.id}
                      className="flex min-h-9 items-center gap-2.5 rounded-md px-2 py-1 hover:bg-accent has-disabled:hover:bg-transparent"
                      title={why ?? undefined}
                    >
                      <Checkbox
                        id={`pick-${task.id}`}
                        checked={checked}
                        disabled={disabled}
                        onCheckedChange={(value) => toggle(task.id, value === true)}
                      />
                      <StatusGlyph status={task.status} attention={task.attention} size={14} />
                      <label
                        htmlFor={`pick-${task.id}`}
                        className={cn(
                          "flex min-w-0 flex-1 cursor-pointer flex-col",
                          disabled && "cursor-not-allowed",
                        )}
                      >
                        <Truncated className={cn("text-ui", disabled && "text-muted-foreground")}>
                          {task.title}
                        </Truncated>
                        <Truncated
                          id={`${task.id}-why`}
                          className="truncate text-meta text-muted-foreground"
                        >
                          {inRoom ? (
                            <>
                              In <bdi>{roomName(task.roomId ?? "")}</bdi>
                            </>
                          ) : (
                            (why ?? (
                              <NameList
                                parts={[agentName(task) ?? "No agent", projectName(task)]}
                              />
                            ))
                          )}
                        </Truncated>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </fieldset>

          {failure && (
            <p role="alert" className="text-ui text-danger-foreground">
              {failure}
            </p>
          )}

          <DialogFooter>
            <Button variant="ghost" size="lg" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" size="lg" disabled={saving}>
              {saving ? "Making the room…" : "Create room"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
