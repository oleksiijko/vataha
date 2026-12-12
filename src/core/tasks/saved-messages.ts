import {
  MAX_SAVED_MESSAGES,
  type SavedMessageAction,
  type SavedMessages,
  savedMessagesSchema,
} from "@shared/composer";
import { newId } from "@shared/ids";
import type { Bus } from "../bus";
import { type Db, transaction } from "../db/db";
import { requireRevision } from "../db/revision";
import { getTask } from "../db/rows";
import { HttpError } from "../http/server";

export function createSavedMessages(
  db: Db,
  bus: Bus,
  send: (taskId: string, text: string) => Promise<void>,
) {
  const sending = new Set<string>();
  function read(taskId: string): SavedMessages {
    const row = db
      .query<{ revision: number; messages: string }, [string]>(
        "SELECT revision, messages FROM saved_messages WHERE task_id = ?1",
      )
      .get(taskId);
    return row
      ? savedMessagesSchema.parse({ ...row, messages: JSON.parse(row.messages) })
      : { revision: 0, messages: [] };
  }
  function writable(taskId: string, expected: number) {
    const task = getTask(db, taskId);
    if (!task) throw new HttpError(404, "No such task.");
    if (task.archivedAt !== null) throw new HttpError(409, "The task is archived.");
    if (sending.has(taskId))
      throw new HttpError(409, "A saved message is being sent. Wait for it to finish.");
    const current = read(taskId);
    requireRevision(current.revision, expected);
    return current;
  }
  function persist(taskId: string, current: SavedMessages, messages: SavedMessages["messages"]) {
    const next = savedMessagesSchema.parse({ revision: current.revision + 1, messages });
    db.query(
      "INSERT INTO saved_messages(task_id, revision, messages) VALUES (?1, ?2, ?3) ON CONFLICT(task_id) DO UPDATE SET revision = excluded.revision, messages = excluded.messages",
    ).run(taskId, next.revision, JSON.stringify(next.messages));
    return next;
  }
  return {
    read,
    async write(taskId: string, action: SavedMessageAction): Promise<SavedMessages> {
      const current = writable(taskId, action.expectedRevision);
      let next: SavedMessages;
      if (action.action === "send") {
        const message = current.messages.find((message) => message.id === action.id);
        if (!message) throw new HttpError(404, "No such saved message.");
        sending.add(taskId);
        try {
          // Keep the original until the normal send path has durably accepted it. Concurrent
          // collection writes are refused, so an edit cannot be consumed in its place.
          await send(taskId, message.text);
          next = transaction(db, () => {
            requireRevision(read(taskId).revision, action.expectedRevision);
            return persist(
              taskId,
              current,
              current.messages.filter((entry) => entry.id !== message.id),
            );
          });
        } finally {
          sending.delete(taskId);
        }
      } else {
        next = transaction(db, () => {
          const base = writable(taskId, action.expectedRevision);
          let messages = base.messages;
          if (action.action === "add") {
            if (messages.length >= MAX_SAVED_MESSAGES)
              throw new HttpError(409, "Save up to 100 messages. Send or delete one first.");
            messages = [...messages, { id: newId(), text: action.text, createdAt: Date.now() }];
          } else if (action.action === "reorder") {
            if (
              new Set(action.order).size !== messages.length ||
              action.order.length !== messages.length ||
              action.order.some((id) => !messages.some((message) => message.id === id))
            ) {
              throw new HttpError(400, "The order must contain each saved message exactly once.");
            }
            messages = [...messages].sort(
              (a, b) => action.order.indexOf(a.id) - action.order.indexOf(b.id),
            );
          } else {
            if (!messages.some((message) => message.id === action.id))
              throw new HttpError(404, "No such saved message.");
            messages =
              action.action === "delete"
                ? messages.filter((message) => message.id !== action.id)
                : messages.map((message) =>
                    message.id === action.id ? { ...message, text: action.text } : message,
                  );
          }
          return persist(taskId, base, messages);
        });
      }
      bus.emit("saved.messages.updated", { taskId, revision: next.revision });
      return next;
    },
  };
}
