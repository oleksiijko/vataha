import type {
  Agent,
  Block,
  FlowGraph,
  RoomMessage,
  RoomWithMembers,
  Task,
  Tip,
} from "@shared/contracts";
import { blockAgentIds } from "@shared/flow-graph";
import { quietLabel } from "@/lib/time";
import { statusLabel } from "@/ui/status";

export interface Point {
  x: number;
  y: number;
}
export interface FloorDesk extends Point {
  id: string;
  agent: Agent | null;
  tasks: Task[];
}
export interface FloorRoom extends Point {
  id: string;
  name: string;
  width: number;
  height: number;
  open: boolean;
  block?: Block;
  desks: FloorDesk[];
}
export interface FloorLayout {
  rooms: FloorRoom[];
  width: number;
  height: number;
  you: Point;
  review: Task[];
  attention: Task[];
}

export const DESK_CELL = { width: 144, height: 112 };
const ROOM_PADDING = 24;
const ROOM_HEADER = 56;
const ROOM_GAP = 32;
const PLAN_PADDING = 32;
const REVIEW_HEIGHT = 164;
const STATUS_ORDER = { needs_you: 0, working: 1, review: 2, todo: 3, done: 4 };

/** One agent can have several tasks; the desk opens the one needing attention first. */
export function deskState(tasks: readonly Task[], now: number) {
  const ordered = [...tasks].sort(
    (a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
      b.updatedAt - a.updatedAt ||
      a.id.localeCompare(b.id),
  );
  const task = ordered[0] ?? null;
  const quiet = task?.status === "working" ? quietLabel(task.activityAt, now) : null;
  return {
    task,
    label: task ? statusLabel(task.status, task.attention) : "No task",
    pulse: task?.status === "working" && quiet === null,
    quiet,
    todo: tasks.filter((entry) => entry.status === "todo").length,
  };
}

function desksFor(tasks: readonly Task[], agents: readonly Agent[]): FloorDesk[] {
  const byAgent = new Map<string, Task[]>();
  for (const task of tasks) {
    const key = task.agentId ?? task.id;
    const group = byAgent.get(key) ?? [];
    group.push(task);
    byAgent.set(key, group);
  }
  return [...byAgent]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, entries]) => ({
      id,
      agent: agents.find((agent) => agent.id === entries[0]?.agentId) ?? null,
      tasks: entries.sort((a, b) => a.id.localeCompare(b.id)),
      x: 0,
      y: 0,
    }));
}

/** Packed rows reserve room for flags and labels; input order never changes the plan. */
function pack(rooms: FloorRoom[], review: Task[], attention: Task[] = []): FloorLayout {
  for (const room of rooms) {
    const columns = Math.max(1, Math.min(3, room.desks.length));
    room.width = Math.max(240, columns * DESK_CELL.width + ROOM_PADDING * 2);
    room.height = Math.max(
      184,
      Math.ceil(room.desks.length / columns) * DESK_CELL.height + ROOM_HEADER + ROOM_PADDING,
    );
  }
  const columns = Math.max(1, Math.ceil(Math.sqrt(rooms.length)));
  const columnWidth = Math.max(240, ...rooms.map((room) => room.width));
  const width = Math.max(640, PLAN_PADDING * 2 + columns * columnWidth + (columns - 1) * ROOM_GAP);
  let y = PLAN_PADDING;
  for (let row = 0; row < rooms.length; row += columns) {
    const entries = rooms.slice(row, row + columns);
    const rowWidth =
      entries.reduce((sum, room) => sum + room.width, 0) + (entries.length - 1) * ROOM_GAP;
    let x = (width - rowWidth) / 2;
    for (const room of entries) {
      room.x = x;
      room.y = y;
      x += room.width + ROOM_GAP;
      const deskColumns = Math.max(1, Math.min(3, room.desks.length));
      for (const [index, desk] of room.desks.entries()) {
        desk.x = room.x + ROOM_PADDING + (index % deskColumns) * DESK_CELL.width;
        desk.y = room.y + ROOM_HEADER + Math.floor(index / deskColumns) * DESK_CELL.height;
      }
    }
    y += Math.max(...entries.map((room) => room.height)) + ROOM_GAP;
  }
  const you = { x: width / 2, y: y + 44 };
  return { rooms, width, height: y + REVIEW_HEIGHT, you, review, attention };
}

export function liveLayout(
  tasks: readonly Task[],
  agents: readonly Agent[],
  rooms: readonly RoomWithMembers[],
  projectId: string,
): FloorLayout {
  const projectTasks = tasks.filter(
    (task) => task.projectId === projectId && task.archivedAt === null && task.kind === "single",
  );
  const placed = new Set<string>();
  const groups: FloorRoom[] = [];
  for (const room of [...rooms].sort((a, b) => a.id.localeCompare(b.id))) {
    const members = new Set(room.members.map((member) => member.taskId));
    const membersHere = projectTasks.filter((task) => members.has(task.id));
    if (membersHere.length === 0) continue;
    for (const task of membersHere) placed.add(task.id);
    groups.push({
      id: room.id,
      name: room.name,
      open: false,
      desks: desksFor(membersHere, agents),
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    });
  }
  const outside = projectTasks.filter((task) => !placed.has(task.id));
  if (outside.length > 0)
    groups.push({
      id: "open",
      name: "Open area",
      open: true,
      desks: desksFor(outside, agents),
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    });
  const review = tasks
    .filter(
      (task) =>
        task.projectId === projectId &&
        task.archivedAt === null &&
        task.parentTaskId === null &&
        task.status === "review",
    )
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  const attention = tasks
    .filter(
      (task) =>
        task.projectId === projectId &&
        task.archivedAt === null &&
        task.kind === "flow" &&
        task.status === "needs_you",
    )
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  return pack(groups, review, attention);
}

export function arrangeLayout(
  graph: FlowGraph,
  agents: readonly Agent[],
  tasks: readonly Task[] = [],
): FloorLayout {
  const rooms = [...graph.blocks]
    .sort(
      (a, b) =>
        a.position.y - b.position.y || a.position.x - b.position.x || a.id.localeCompare(b.id),
    )
    .map(
      (block): FloorRoom => ({
        id: block.id,
        name: block.name,
        block,
        open: false,
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        desks: tasks.some((task) => task.flowBlockId === block.id)
          ? desksFor(
              tasks.filter((task) => task.flowBlockId === block.id),
              agents,
            )
          : blockAgentIds(block).map((id, index) => ({
              id: `${id}-${index}`,
              agent: agents.find((agent) => agent.id === id) ?? null,
              tasks: [],
              x: 0,
              y: 0,
            })),
      }),
    );
  return pack(rooms, []);
}

export function deskTip(tips: readonly Tip[], desk: FloorDesk): Tip | undefined {
  return tips.find(
    (tip) =>
      (tip.subject.kind === "agent" && tip.subject.id === desk.agent?.id) ||
      (tip.subject.kind === "task" &&
        desk.tasks.some((task) => tip.subject.id.split("+").includes(task.id))),
  );
}

/** Mentions are task ids, including when one agent has tasks in several rooms. */
export function messageLines(
  message: RoomMessage,
  layout: FloorLayout,
): { from: Point; to: Point; taskId: string }[] {
  if (message.sender === "system") return [];
  const room = layout.rooms.find(
    (room) =>
      room.id === message.roomId ||
      room.desks.some((desk) => desk.tasks.some((task) => task.roomId === message.roomId)),
  );
  if (!room) return [];
  const positions = new Map(
    room.desks.flatMap((desk) =>
      desk.tasks.map((task) => [task.id, { x: desk.x + 72, y: desk.y + 44 }] as const),
    ),
  );
  const from = message.sender === "user" ? layout.you : positions.get(message.senderTaskId ?? "");
  if (!from) return [];
  return [...new Set(message.mentions)].flatMap((taskId) => {
    const to = positions.get(taskId);
    return to && (to.x !== from.x || to.y !== from.y) ? [{ from, to, taskId }] : [];
  });
}
