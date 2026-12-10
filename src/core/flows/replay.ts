// The replay of a run (docs/ARCHITECTURE.md, section 17): its flow_events, the task_events of
// its hidden tasks and its room messages (who to whom, never the text), one time-ordered list
// read in pages from the newest moment back, so a long run never answers with everything.

import type { FlowReplayEntry, FlowReplayPage, FlowReplayQuery, FlowRun } from "@shared/contracts";
import type { Db } from "../db/db";
import {
  type FlowEventRow,
  flowEventFromRow,
  getTask,
  type RoomMessageRow,
  roomMessageFromRow,
  type TaskEventRow,
  taskEventFromRow,
} from "../db/rows";
import { HttpError } from "../http/server";

/** Moments with the same time keep this order between the sources, then their own row order. */
const RANK = { flow: 0, task: 1, room: 2 } as const;

interface Keyed {
  at: number;
  rank: number;
  id: number;
  entry: FlowReplayEntry;
}

interface Cursor {
  at: number;
  rank: number;
  id: number;
}

const cursorText = (k: Cursor) => `${k.at}.${k.rank}.${k.id}`;

function parseCursor(text: string): Cursor {
  const match = /^(\d{1,16})\.([0-2])\.(\d{1,16})$/.exec(text);
  if (!match) throw new HttpError(400, "before is not a cursor this replay returned.");
  return { at: Number(match[1]), rank: Number(match[2]), id: Number(match[3]) };
}

/** Rows of one source strictly before the cursor in (at, rank, id) order, newest first. */
function sourceBefore(cursor: Cursor | null, rank: number): { at: number; id: number } {
  if (cursor === null) return { at: Number.MAX_SAFE_INTEGER, id: Number.MAX_SAFE_INTEGER };
  // At the cursor's own moment a source ranked before it is wholly older, one after it newer.
  const id = rank < cursor.rank ? Number.MAX_SAFE_INTEGER : rank > cursor.rank ? -1 : cursor.id;
  return { at: cursor.at, id };
}

const BEFORE = "(x.created_at < $at OR (x.created_at = $at AND x.id < $id))";
const NEWEST = "ORDER BY x.created_at DESC, x.id DESC LIMIT $n";

export function replayPage(db: Db, run: FlowRun, query: FlowReplayQuery): FlowReplayPage {
  const cursor = query.before === undefined ? null : parseCursor(query.before);
  const n = query.limit + 1;
  const keyed: Keyed[] = [];

  const flow = sourceBefore(cursor, RANK.flow);
  for (const row of db
    .query<FlowEventRow, [Record<string, string | number>]>(
      `SELECT x.* FROM flow_events x WHERE x.flow_run_id = $run AND ${BEFORE} ${NEWEST}`,
    )
    .all({ run: run.id, at: flow.at, id: flow.id, n: n })) {
    const event = flowEventFromRow(row);
    keyed.push({
      at: event.createdAt,
      rank: RANK.flow,
      id: row.id,
      entry: { source: "flow", at: event.createdAt, event },
    });
  }

  const task = sourceBefore(cursor, RANK.task);
  for (const row of db
    .query<TaskEventRow, [Record<string, string | number>]>(
      `SELECT x.* FROM task_events x JOIN tasks t ON t.id = x.task_id
       WHERE t.parent_task_id = $card AND ${BEFORE} ${NEWEST}`,
    )
    .all({ card: run.taskId, at: task.at, id: task.id, n: n })) {
    const event = taskEventFromRow(row);
    keyed.push({
      at: event.createdAt,
      rank: RANK.task,
      id: row.id,
      entry: { source: "task", at: event.createdAt, event },
    });
  }

  const roomId = getTask(db, run.taskId)?.roomId ?? null;
  if (roomId !== null) {
    const room = sourceBefore(cursor, RANK.room);
    for (const row of db
      .query<RoomMessageRow, [Record<string, string | number>]>(
        `SELECT x.* FROM room_messages x WHERE x.room_id = $room AND ${BEFORE} ${NEWEST}`,
      )
      .all({ room: roomId, at: room.at, id: room.id, n: n })) {
      const message = roomMessageFromRow(row);
      keyed.push({
        at: message.createdAt,
        rank: RANK.room,
        id: message.id,
        entry: {
          source: "room",
          at: message.createdAt,
          messageId: message.id,
          senderTaskId: message.senderTaskId,
          mentions: message.mentions,
        },
      });
    }
  }

  keyed.sort((a, b) => b.at - a.at || b.rank - a.rank || b.id - a.id);
  const page = keyed.slice(0, query.limit);
  const oldest = page.at(-1);
  return {
    entries: page.reverse().map((k) => k.entry),
    before: keyed.length > query.limit && oldest ? cursorText(oldest) : null,
  };
}
