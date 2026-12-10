import type { Agent, RoomMessage, RoomWithMembers, Task } from "@shared/contracts";
import { useMemo } from "react";
import { useAgents, useAllTasks } from "@/lib/data";

/** A room member with its task and the task's agent, as far as the state still has them. */
export type MemberInfo = {
  taskId: string;
  handle: string;
  /** The agent's name, or the handle when the task has no agent. */
  name: string;
  task: Task | null;
  agent: Agent | null;
};

export type Directory = {
  members: MemberInfo[];
  byTaskId: ReadonlyMap<string, MemberInfo>;
  /** task id → handle, for highlighting mentions. */
  handles: ReadonlyMap<string, string>;
};

export function buildDirectory(
  room: RoomWithMembers | null,
  tasks: readonly Task[],
  agents: readonly Agent[],
): Directory {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const agentById = new Map(agents.map((agent) => [agent.id, agent]));
  const members = (room?.members ?? []).map((member): MemberInfo => {
    const task = taskById.get(member.taskId) ?? null;
    const agent = task?.agentId ? (agentById.get(task.agentId) ?? null) : null;
    return {
      taskId: member.taskId,
      handle: member.handle,
      name: agent?.name ?? member.handle,
      task,
      agent,
    };
  });
  return {
    members,
    byTaskId: new Map(members.map((member) => [member.taskId, member])),
    handles: new Map(members.map((member) => [member.taskId, member.handle])),
  };
}

/** The room's members with their tasks and agents, kept current by the state. */
export function useDirectory(room: RoomWithMembers | null): Directory {
  const tasks = useAllTasks().data;
  const agents = useAgents().data;
  return useMemo(() => buildDirectory(room, tasks ?? [], agents ?? []), [room, tasks, agents]);
}

/** Who a message is from, in words: "You", the member's agent name, or the room itself. */
export function senderName(message: RoomMessage, directory: Directory): string {
  if (message.sender === "user") return "You";
  if (message.sender === "system") return "Room";
  const member = message.senderTaskId ? directory.byTaskId.get(message.senderTaskId) : undefined;
  return member?.name ?? "A removed agent";
}
