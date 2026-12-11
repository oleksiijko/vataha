import type { Room, RoomMessage, RoomPauseKind } from "@shared/contracts";

export interface PostInput {
  sender: "user" | "agent" | "system";
  /** The posting task, for agent messages. */
  senderTaskId?: string;
  text: string;
  /** Task ids named by the message (`to` in room_post, `@handle` typed by the user). */
  mentions: string[];
  /** 0 for the user, otherwise the wake depth of the turn that posted (section 9). */
  depth: number;
}

/**
 * Owns rooms, members and messages, and wakes named members through
 * `TaskService.wake`. Enforces the wake depth and wakes per hour (section 19 limits) by pausing the
 * room with a system message. Emits `room.updated` and `room.message`; the task service
 * reacts to a pause by setting member tasks to `needs_you`.
 */
export interface RoomService {
  create(name: string): Room;
  /** Adds a task with a handle unique within the room (case-insensitive); throws on a clash. */
  join(roomId: string, taskId: string, handle: string, expectedRevision?: number): void;
  /** Stores the message, then wakes the named members unless the room is paused. */
  post(roomId: string, message: PostInput, expectedRevision?: number): RoomMessage;
  /** Unread messages for that member, oldest first; marks them read. */
  read(roomId: string, taskId: string): RoomMessage[];
  pause(roomId: string, reason: string, kind: RoomPauseKind, expectedRevision?: number): void;
  resume(roomId: string, expectedRevision?: number): void;
}
