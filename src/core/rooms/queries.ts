// SQL shared by the room service and the wake policy. Entity mapping comes from db/rows.ts.

import type { RoomMember, RoomMessage } from "@shared/contracts";
import type { Db } from "../db/db";
import {
  type RoomMemberRow,
  type RoomMessageRow,
  roomMemberFromRow,
  roomMessageFromRow,
} from "../db/rows";

export function getMember(db: Db, roomId: string, taskId: string): RoomMember | null {
  const row = db
    .query<RoomMemberRow, [string, string]>(
      "SELECT * FROM room_members WHERE room_id = ?1 AND task_id = ?2",
    )
    .get(roomId, taskId);
  return row ? roomMemberFromRow(row) : null;
}

/** A task belongs to at most one room. */
export function getMembershipOfTask(db: Db, taskId: string): RoomMember | null {
  const row = db
    .query<RoomMemberRow, [string]>("SELECT * FROM room_members WHERE task_id = ?1 LIMIT 1")
    .get(taskId);
  return row ? roomMemberFromRow(row) : null;
}

/** Task id → handle for every member of the room. */
export function handlesOf(db: Db, roomId: string): Map<string, string> {
  const rows = db
    .query<{ task_id: string; handle: string }, [string]>(
      "SELECT task_id, handle FROM room_members WHERE room_id = ?1",
    )
    .all(roomId);
  return new Map(rows.map((r) => [r.task_id, r.handle]));
}

/** Messages after the member's read mark, oldest first, without the member's own posts. */
export function unreadMessages(db: Db, roomId: string, taskId: string): RoomMessage[] {
  return db
    .query<RoomMessageRow, [string, string]>(
      `SELECT m.* FROM room_messages m
         JOIN room_members r ON r.room_id = m.room_id AND r.task_id = ?2
        WHERE m.room_id = ?1
          AND m.id > r.last_read_message_id
          AND (m.sender_task_id IS NULL OR m.sender_task_id <> ?2)
        ORDER BY m.id`,
    )
    .all(roomId, taskId)
    .map(roomMessageFromRow);
}

/** Moves the member's read mark forward (never back). Returns whether it moved. */
export function markRead(db: Db, roomId: string, taskId: string, upTo: number): boolean {
  const result = db
    .query(
      "UPDATE room_members SET last_read_message_id = ?3 WHERE room_id = ?1 AND task_id = ?2 AND last_read_message_id < ?3",
    )
    .run(roomId, taskId, upTo);
  return result.changes > 0;
}

/** Puts the read mark back after a failed wake, unless something has moved it since. */
export function undoMarkRead(
  db: Db,
  roomId: string,
  taskId: string,
  from: number,
  to: number,
): void {
  db.query(
    "UPDATE room_members SET last_read_message_id = ?4 WHERE room_id = ?1 AND task_id = ?2 AND last_read_message_id = ?3",
  ).run(roomId, taskId, from, to);
}

export function newestMessageId(db: Db, roomId: string): number {
  return (
    db
      .query<{ id: number | null }, [string]>(
        "SELECT MAX(id) AS id FROM room_messages WHERE room_id = ?1",
      )
      .get(roomId)?.id ?? 0
  );
}

export function deepestMessage(db: Db, roomId: string): number {
  return (
    db
      .query<{ depth: number | null }, [string]>(
        "SELECT MAX(depth) AS depth FROM room_messages WHERE room_id = ?1",
      )
      .get(roomId)?.depth ?? 0
  );
}

export function depthBase(db: Db, roomId: string): number {
  return (
    db
      .query<{ depth_base: number }, [string]>("SELECT depth_base FROM rooms WHERE id = ?1")
      .get(roomId)?.depth_base ?? 0
  );
}

export function countWakesSince(db: Db, roomId: string, taskId: string, since: number): number {
  return (
    db
      .query<{ n: number }, [string, string, number]>(
        "SELECT COUNT(*) AS n FROM room_wakes WHERE room_id = ?1 AND task_id = ?2 AND woken_at > ?3",
      )
      .get(roomId, taskId, since)?.n ?? 0
  );
}

/** Records a wake and drops the member's rows that no longer count. */
export function recordWake(db: Db, roomId: string, taskId: string, at: number, keepAfter: number) {
  db.query("INSERT INTO room_wakes (room_id, task_id, woken_at) VALUES (?1, ?2, ?3)").run(
    roomId,
    taskId,
    at,
  );
  db.query("DELETE FROM room_wakes WHERE room_id = ?1 AND task_id = ?2 AND woken_at <= ?3").run(
    roomId,
    taskId,
    keepAfter,
  );
}
