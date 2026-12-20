// Rooms, members and messages (docs/ARCHITECTURE.md, section 9).

import type { Limits } from "@shared/config";
import type {
  NewRoom,
  Room,
  RoomMember,
  RoomMessage,
  RoomMessagesPage,
  RoomMessagesQuery,
  RoomPauseKind,
  RoomWithMembers,
} from "@shared/contracts";
import { newId } from "@shared/ids";
import { HANDLE_MAX } from "@shared/limits";
import type { Bus } from "../bus";
import { type Db, transaction } from "../db/db";
import { requireRevision } from "../db/revision";
import {
  getAgent,
  getRoomMessage,
  getRoomWithMembers,
  getTask,
  insertRow,
  listRoomMessages,
  listRoomsWithMembers,
  roomMemberToRow,
  roomMessageToRow,
  roomToRow,
} from "../db/rows";
import { HttpError } from "../http/server";
import type { SessionManager } from "../sessions/types";
import type { TaskService } from "../tasks/types";
import {
  getMember,
  getMembershipOfTask,
  handlesOf,
  markRead,
  newestMessageId,
  unreadMessages,
} from "./queries";
import type { PostInput, RoomService } from "./types";
import { type Caps, createWaker, type Fitted, fitMessages, type WakeOutcome } from "./wake";

const HANDLE_PATTERN = /^[\p{L}\p{N}_-]{1,40}$/u;
// "@handle" at the start or after a character that cannot be part of a handle or an address.
const MENTION = /(?<![\p{L}\p{N}_@.-])@([\p{L}\p{N}_-]{1,40})/gu;

export interface RoomServiceDeps {
  db: Db;
  bus: Bus;
  tasks: Pick<TaskService, "wake">;
  sessions: Pick<SessionManager, "isBusy">;
  now?: () => number;
  /** Section 19: per-project room limits; the defaults when omitted. */
  limitsFor?: (projectId: string) => Limits;
}

/** The section-6 interface plus what the routes and the MCP tools need. */
export interface Rooms extends RoomService {
  list(): RoomWithMembers[];
  /** Throws 404 for an unknown room. */
  get(roomId: string): RoomWithMembers;
  /** Creates the room and adds the tasks with handles made from their agents' names. */
  createWithMembers(input: NewRoom): RoomWithMembers;
  /** Joins with the given handle, or one made from the agent's name. */
  addMember(
    roomId: string,
    taskId: string,
    handle?: string,
    expectedRevision?: number,
  ): RoomWithMembers;
  removeMember(roomId: string, taskId: string, expectedRevision: number): RoomWithMembers;
  messages(roomId: string, page: RoomMessagesQuery): RoomMessagesPage;
  /** A post from the user; "@handle" names a member. */
  postFromUser(roomId: string, text: string, expectedRevision?: number): RoomMessage;
  /** Like `post`, and says what naming each member did. */
  postAndWake(
    roomId: string,
    input: PostInput,
    expectedRevision?: number,
  ): { message: RoomMessage; wakes: Map<string, WakeOutcome> };
  /** The room a task belongs to, or null. */
  roomOfTask(taskId: string): RoomWithMembers | null;
  /** Like `read`, within caps, oldest first; marks only what it returns as read. */
  readWithin(roomId: string, taskId: string, caps: Caps, expectedRevision?: number): Fitted;
  dispose(): void;
}

const casefold = (handle: string) => handle.normalize("NFKC").toLowerCase();
/** The first `max` characters (code points, as HANDLE_PATTERN counts them). */
const firstChars = (text: string, max: number) => [...text].slice(0, max).join("");

/** The agent's name as a handle: whitespace to dashes, other punctuation dropped. */
export function handleFromName(name: string): string {
  const handle = name
    .normalize("NFKC")
    .trim()
    .replace(/\s+/gu, "-")
    .replace(/[^\p{L}\p{N}_-]/gu, "");
  return handle === "" ? "agent" : firstChars(handle, HANDLE_MAX);
}

/** `base`, or `base-2`, `base-3`… — the first one nobody in `taken` uses (case-insensitive). */
export function uniqueHandle(base: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map(casefold));
  if (!used.has(casefold(base))) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = firstChars(base, HANDLE_MAX - suffix.length) + suffix;
    if (!used.has(casefold(candidate))) return candidate;
  }
}

/** The member with this handle (case-insensitive, a leading "@" allowed), or undefined. */
export function findMember(room: RoomWithMembers, handle: string): RoomMember | undefined {
  const wanted = casefold(handle.replace(/^@/, ""));
  return room.members.find((m) => casefold(m.handle) === wanted);
}

/** Task ids of the members named with "@handle" in the text, in order, without repeats. */
export function parseMentions(text: string, handles: ReadonlyMap<string, string>): string[] {
  const byHandle = new Map([...handles].map(([taskId, handle]) => [casefold(handle), taskId]));
  const named: string[] = [];
  for (const match of text.matchAll(MENTION)) {
    const taskId = byHandle.get(casefold(match[1] ?? ""));
    if (taskId !== undefined && !named.includes(taskId)) named.push(taskId);
  }
  return named;
}

export function createRoomService(deps: RoomServiceDeps): Rooms {
  const { db, bus } = deps;
  const now = deps.now ?? Date.now;

  const get = (roomId: string): RoomWithMembers => {
    const room = getRoomWithMembers(db, roomId);
    if (!room) throw new HttpError(404, "There is no such room. It may have been deleted.");
    return room;
  };
  const emitRoom = (roomId: string) => bus.emit("room.updated", { room: get(roomId) });

  const waker = createWaker({
    db,
    bus,
    tasks: deps.tasks,
    sessions: deps.sessions,
    now,
    selfPause(roomId, reason) {
      pause(roomId, reason, "wake-limit");
      post(roomId, {
        sender: "system",
        text: `Room paused: ${reason} Resume the room to let the agents continue.`,
        mentions: [],
        depth: 0,
      });
    },
    notice(roomId, text) {
      post(roomId, { sender: "system", text, mentions: [], depth: 0 });
    },
    readChanged: emitRoom,
    ...(deps.limitsFor ? { limitsFor: deps.limitsFor } : {}),
  });

  function create(name: string): Room {
    const room: Room = {
      revision: 1,
      id: newId(),
      name,
      paused: false,
      pauseReason: null,
      pauseKind: null,
      createdAt: now(),
    };
    insertRow(db, "rooms", roomToRow(room));
    return room;
  }

  /** Checks and stores a membership; the caller emits. */
  function insertMember(roomId: string, taskId: string, handle: string): void {
    get(roomId);
    const task = getTask(db, taskId);
    if (!task) throw new HttpError(404, "There is no such task.");
    if (task.archivedAt !== null) throw new HttpError(409, "An archived task cannot join a room.");
    const current = getMembershipOfTask(db, taskId);
    if (current?.roomId === roomId) throw new HttpError(409, "The task is already in this room.");
    if (current || (task.roomId !== null && task.roomId !== roomId)) {
      throw new HttpError(409, "The task is already in another room. A task joins one room.");
    }
    if (!HANDLE_PATTERN.test(handle)) {
      throw new HttpError(
        400,
        "A handle uses letters, digits, dashes or underscores (at most 40).",
      );
    }
    if ([...handlesOf(db, roomId).values()].some((h) => casefold(h) === casefold(handle))) {
      throw new HttpError(409, `The handle @${handle} is taken in this room.`);
    }
    const at = now();
    insertRow(
      db,
      "room_members",
      roomMemberToRow({ roomId, taskId, handle, joinedAt: at, lastReadMessageId: 0 }),
    );
    // tasks.room_id mirrors the membership so a task's payload names its room.
    db.query("UPDATE tasks SET room_id = ?2, updated_at = ?3 WHERE id = ?1").run(
      taskId,
      roomId,
      at,
    );
  }

  function defaultHandle(roomId: string, taskId: string): string {
    const task = getTask(db, taskId);
    if (!task) throw new HttpError(404, "There is no such task.");
    const agent = task.agentId ? getAgent(db, task.agentId) : null;
    return uniqueHandle(handleFromName(agent?.name ?? "agent"), handlesOf(db, roomId).values());
  }

  function emitTask(taskId: string) {
    const task = getTask(db, taskId);
    if (task) bus.emit("task.updated", { task });
  }

  function join(roomId: string, taskId: string, handle: string, expectedRevision?: number): void {
    transaction(db, () => {
      if (expectedRevision !== undefined) requireRevision(get(roomId).revision, expectedRevision);
      insertMember(roomId, taskId, handle);
    });
    emitTask(taskId);
    emitRoom(roomId);
  }

  function post(roomId: string, input: PostInput, expectedRevision?: number): RoomMessage {
    return postAndWake(roomId, input, expectedRevision).message;
  }

  function postAndWake(
    roomId: string,
    input: PostInput,
    expectedRevision?: number,
  ): { message: RoomMessage; wakes: Map<string, WakeOutcome> } {
    const { room, message, mentions } = transaction(db, () => {
      const room = get(roomId);
      if (expectedRevision !== undefined) requireRevision(room.revision, expectedRevision);
      const members = new Set(room.members.map((m) => m.taskId));
      if (input.sender === "agent" && !(input.senderTaskId && members.has(input.senderTaskId))) {
        throw new HttpError(403, "Only a member of the room can post to it.");
      }
      const mentions = [...new Set(input.mentions)].filter(
        (id) => members.has(id) && id !== input.senderTaskId,
      );
      const draft: Omit<RoomMessage, "id"> = {
        roomId,
        sender: input.sender,
        senderTaskId: input.sender === "agent" ? (input.senderTaskId ?? null) : null,
        text: input.text,
        mentions,
        depth: input.sender === "user" ? 0 : input.depth,
        createdAt: now(),
      };
      const message = getRoomMessage(db, insertRow(db, "room_messages", roomMessageToRow(draft)));
      if (!message) throw new Error(`Room message for room ${roomId} was not stored`);
      return { room, message, mentions };
    });
    bus.emit("room.message", { message });
    // A paused room still accepts posts; it just wakes nobody.
    const wakes = room.paused
      ? new Map(
          mentions.map((id): [string, WakeOutcome] => [
            id,
            { kind: "paused", reason: room.pauseReason ?? "" },
          ]),
        )
      : waker.request(roomId, mentions);
    return { message, wakes };
  }

  function readWithin(
    roomId: string,
    taskId: string,
    caps: Caps,
    expectedRevision?: number,
  ): Fitted {
    let changed = false;
    const fitted = transaction(db, () => {
      const room = get(roomId);
      if (expectedRevision !== undefined) requireRevision(room.revision, expectedRevision);
      if (!getMember(db, roomId, taskId)) throw new HttpError(403, "The task is not in this room.");
      const fitted = fitMessages(
        unreadMessages(db, roomId, taskId),
        handlesOf(db, roomId),
        caps,
        "oldest",
      );
      const upTo =
        fitted.omitted === 0 ? newestMessageId(db, roomId) : (fitted.messages.at(-1)?.id ?? 0);
      changed = markRead(db, roomId, taskId, upTo);
      return fitted;
    });
    if (changed) emitRoom(roomId);
    return fitted;
  }

  function pause(
    roomId: string,
    reason: string,
    kind: RoomPauseKind,
    expectedRevision?: number,
  ): void {
    transaction(db, () => {
      const room = get(roomId);
      if (expectedRevision !== undefined) requireRevision(room.revision, expectedRevision);
      db.query("UPDATE rooms SET paused = 1, pause_reason = ?2, pause_kind = ?3 WHERE id = ?1").run(
        roomId,
        reason,
        kind,
      );
    });
    waker.forgetRoom(roomId);
    emitRoom(roomId);
  }

  function resume(roomId: string, expectedRevision?: number): void {
    transaction(db, () => {
      const room = get(roomId);
      if (expectedRevision !== undefined) requireRevision(room.revision, expectedRevision);
      db.query(
        "UPDATE rooms SET paused = 0, pause_reason = NULL, pause_kind = NULL, resumed_after = ?2 WHERE id = ?1",
      ).run(roomId, newestMessageId(db, roomId));
      db.query("DELETE FROM room_wakes WHERE room_id = ?1").run(roomId);
    });
    emitRoom(roomId);
  }

  return {
    create(name) {
      const room = create(name);
      emitRoom(room.id);
      return room;
    },
    join,
    removeMember(roomId, taskId, expectedRevision) {
      transaction(db, () => {
        requireRevision(get(roomId).revision, expectedRevision);
        if (getMembershipOfTask(db, taskId)?.roomId !== roomId) {
          throw new HttpError(409, "This task is no longer in the room. Reload the room.");
        }
        db.query("DELETE FROM room_members WHERE room_id = ?1 AND task_id = ?2").run(
          roomId,
          taskId,
        );
        db.query("UPDATE tasks SET room_id = NULL, updated_at = ?2 WHERE id = ?1").run(
          taskId,
          now(),
        );
      });
      waker.forgetMember(taskId);
      emitTask(taskId);
      emitRoom(roomId);
      return get(roomId);
    },
    post,
    postAndWake,
    read(roomId, taskId) {
      return readWithin(roomId, taskId, {
        messages: Number.POSITIVE_INFINITY,
        bytes: Number.POSITIVE_INFINITY,
      }).messages;
    },
    pause,
    resume,
    list: () => listRoomsWithMembers(db),
    get,
    createWithMembers(input) {
      const added: string[] = [];
      const room = transaction(db, () => {
        const created = create(input.name);
        for (const taskId of new Set(input.taskIds)) {
          insertMember(created.id, taskId, defaultHandle(created.id, taskId));
          added.push(taskId);
        }
        return created;
      });
      for (const taskId of added) emitTask(taskId);
      emitRoom(room.id);
      return get(room.id);
    },
    addMember(roomId, taskId, handle, expectedRevision) {
      get(roomId);
      join(roomId, taskId, handle ?? defaultHandle(roomId, taskId), expectedRevision);
      return get(roomId);
    },
    messages(roomId, page) {
      get(roomId);
      return listRoomMessages(db, roomId, page);
    },
    postFromUser(roomId, text, expectedRevision) {
      const mentions = parseMentions(text, handlesOf(db, get(roomId).id));
      return post(roomId, { sender: "user", text, mentions, depth: 0 }, expectedRevision);
    },
    roomOfTask(taskId) {
      const membership = getMembershipOfTask(db, taskId);
      return membership ? get(membership.roomId) : null;
    },
    readWithin,
    dispose: () => waker.dispose(),
  };
}
