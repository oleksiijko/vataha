import type { RoomMessage, RoomWithMembers } from "@shared/contracts";

/** Consecutive messages from one sender closer together than this share one header. */
export const GROUP_GAP_MS = 5 * 60_000;

export type MessageBlock =
  | { kind: "day"; key: string; label: string }
  /** A core notice (who was not woken, a pause), shown as a quiet centred line. */
  | { kind: "system"; key: string; message: RoomMessage }
  | { kind: "group"; key: string; messages: RoomMessage[] };

/**
 * "user", "system" or "agent:<task id>": who a message speaks for. The core clears the task
 * id when the task is deleted, so such a message is its own sender: two removed agents never
 * look like one.
 */
export function senderKey(message: RoomMessage): string {
  if (message.sender !== "agent") return message.sender;
  return message.senderTaskId ? `agent:${message.senderTaskId}` : `removed:${message.id}`;
}

const dayStart = (at: number) => {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

/** "Today", "Yesterday", or the date ("Monday, 8 December"; with the year when not this year). */
export function dayLabel(at: number, now: number): string {
  const day = dayStart(at);
  const today = dayStart(now);
  if (day === today) return "Today";
  if (day === dayStart(today - 1)) return "Yesterday";
  const sameYear = new Date(day).getFullYear() === new Date(today).getFullYear();
  return new Date(day).toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/**
 * Lays messages out for the channel: a day line where the date changes, system messages on
 * their own, and runs of one sender within GROUP_GAP_MS under one header.
 */
export function groupMessages(messages: readonly RoomMessage[], now: number): MessageBlock[] {
  const blocks: MessageBlock[] = [];
  let lastDay: number | null = null;
  let group: { kind: "group"; key: string; messages: RoomMessage[] } | null = null;
  for (const message of messages) {
    const day = dayStart(message.createdAt);
    if (day !== lastDay) {
      blocks.push({ kind: "day", key: `day-${day}`, label: dayLabel(message.createdAt, now) });
      lastDay = day;
      group = null;
    }
    if (message.sender === "system") {
      blocks.push({ kind: "system", key: `msg-${message.id}`, message });
      group = null;
      continue;
    }
    const previous = group?.messages.at(-1);
    if (
      group &&
      previous &&
      senderKey(previous) === senderKey(message) &&
      message.createdAt - previous.createdAt < GROUP_GAP_MS
    ) {
      group.messages.push(message);
      continue;
    }
    group = { kind: "group", key: `msg-${message.id}`, messages: [message] };
    blocks.push(group);
  }
  return blocks;
}

/**
 * The reasons the core pauses a room with when it stops itself at a limit
 * (src/core/rooms/wake.ts). Anything else was paused by someone.
 */
const SELF_PAUSE_REASONS = [
  /^Agents woke each other \d+ times in a row without you\.$/,
  /^@\S+ was woken \d+ times in the last hour\.$/,
];

/** True when the room paused itself at a limit, false when someone paused it. */
export function pausedItself(room: RoomWithMembers): boolean {
  const reason = room.paused ? room.pauseReason : null;
  return reason !== null && SELF_PAUSE_REASONS.some((pattern) => pattern.test(reason));
}

/** The core's "Room paused: <reason> …" line for the room's current pause. */
export function isPauseNotice(room: RoomWithMembers, message: RoomMessage): boolean {
  if (!room.paused || !room.pauseReason || message.sender !== "system") return false;
  return message.text.startsWith(`Room paused: ${room.pauseReason}`);
}

export type NamedMember = { taskId: string; handle: string; hasRead: boolean };

/**
 * The members a message named, with whether each has read it since (its read mark moved
 * past the message, by a wake or by reading the room). Members who left are skipped.
 */
export function namedMembers(message: RoomMessage, room: RoomWithMembers): NamedMember[] {
  return message.mentions.flatMap((taskId) => {
    const member = room.members.find((m) => m.taskId === taskId);
    if (!member) return [];
    return [{ taskId, handle: member.handle, hasRead: member.lastReadMessageId >= message.id }];
  });
}
