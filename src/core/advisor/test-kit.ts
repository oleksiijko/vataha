// Test fixtures: history written straight into a database, with chosen timestamps, the way
// the task and session services would have written it.

import type {
  Agent,
  Attention,
  Item,
  Project,
  Session,
  Task,
  TaskStatus,
  Turn,
  Usage,
} from "@shared/contracts";
import { newId } from "@shared/ids";
import type { Db } from "../db/db";
import {
  agentToRow,
  insertRow,
  itemToRow,
  projectToRow,
  sessionToRow,
  taskEventToRow,
  taskToRow,
  turnToRow,
} from "../db/rows";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** A fixed "now" for tests, so periods are exact. */
export const NOW = 1_800_000_000_000;

export function seeder(db: Db) {
  const sessions = new Map<string, Session>();
  let seq = 0;
  /** The task service bumps `updated_at` with every write; history seeded later does too. */
  const touch = (task: Task, at: number) =>
    db.query("UPDATE tasks SET updated_at = MAX(updated_at, ?1) WHERE id = ?2").run(at, task.id);

  const sessionOf = (task: Task): Session => {
    const known = sessions.get(task.id);
    if (known) return known;
    const session: Session = {
      id: newId(),
      kind: "task",
      taskId: task.id,
      engineId: "fake",
      engineSessionId: null,
      cwd: task.worktreePath ?? "/work",
      createdAt: task.createdAt,
    };
    insertRow(db, "sessions", sessionToRow(session, newId() + newId()));
    sessions.set(task.id, session);
    return session;
  };

  return {
    project(fields: Partial<Project> = {}): Project {
      const project: Project = {
        id: newId(),
        name: "Shop",
        path: `/work/${newId()}`,
        setupCommand: null,
        checkCommand: "bun test",
        createdAt: NOW - 90 * DAY,
        ...fields,
      };
      insertRow(db, "projects", projectToRow(project));
      return project;
    },

    agent(fields: Partial<Agent> = {}): Agent {
      const agent: Agent = {
        revision: 0,
        id: newId(),
        name: `Agent ${newId()}`,
        engineId: "fake",
        model: null,
        engineMode: null,
        autonomy: "ask",
        instructions: "",
        skills: [],
        color: "teal",
        createdAt: NOW - 90 * DAY,
        updatedAt: NOW - 90 * DAY,
        ...fields,
      };
      insertRow(db, "agents", agentToRow(agent));
      return agent;
    },

    /** A task in `todo`, created at `createdAt` (with its creation history row). */
    task(project: Project, agent: Agent | null, fields: Partial<Task> = {}): Task {
      const createdAt = fields.createdAt ?? NOW - 20 * DAY;
      const task: Task = {
        id: newId(),
        kind: "single",
        parentTaskId: null,
        projectId: project.id,
        agentId: agent?.id ?? null,
        title: `Task ${newId()}`,
        prompt: "Do it",
        status: "todo",
        attention: null,
        activity: null,
        activityAt: createdAt,
        checks: null,
        position: 1,
        isolation: "none",
        baseRef: null,
        baseSha: null,
        branch: null,
        worktreePath: null,
        roomId: null,
        flowBlockId: null,
        git: null,
        pullRequest: null,
        usage: null,
        createdAt,
        updatedAt: createdAt,
        archivedAt: null,
        readState: { outputSeq: 0, seenSeq: 0, revision: 0 },
        revision: 0,
        ...fields,
      };
      insertRow(db, "tasks", taskToRow(task));
      insertRow(
        db,
        "task_events",
        taskEventToRow({
          taskId: task.id,
          kind: "status",
          data: { from: null, to: task.status, attention: null },
          createdAt,
        }),
      );
      return task;
    },

    /** Moves the task to `to` at `at`, with its history row. Returns the task as it is now. */
    status(task: Task, to: TaskStatus, at: number, attention?: Attention["kind"]): Task {
      const from = (
        db
          .query<{ status: string }, [string]>("SELECT status FROM tasks WHERE id = ?1")
          .get(task.id) ?? { status: task.status }
      ).status as TaskStatus;
      const next: Task = {
        ...task,
        status: to,
        attention: to === "needs_you" ? { kind: attention ?? "permission", detail: "" } : null,
        updatedAt: at,
      };
      db.query("UPDATE tasks SET status = ?1, attention = ?2, updated_at = ?3 WHERE id = ?4").run(
        to,
        next.attention ? JSON.stringify(next.attention) : null,
        at,
        task.id,
      );
      insertRow(
        db,
        "task_events",
        taskEventToRow({
          taskId: task.id,
          kind: "status",
          data: { from, to, attention: to === "needs_you" ? (attention ?? "permission") : null },
          createdAt: at,
        }),
      );
      return next;
    },

    /** Walks the task through statuses: `[status, at, attention?]` in order. */
    path(task: Task, steps: Array<[TaskStatus, number, Attention["kind"]?]>): Task {
      let current = task;
      for (const [to, at, attention] of steps) current = this.status(current, to, at, attention);
      return current;
    },

    check(task: Task, at: number, passed: boolean, round = 0): void {
      touch(task, at);
      insertRow(
        db,
        "task_events",
        taskEventToRow({
          taskId: task.id,
          kind: "check",
          data: { round, passed, durationMs: 1_000 },
          createdAt: at,
        }),
      );
    },

    archive(task: Task, at: number): void {
      db.query("UPDATE tasks SET archived_at = ?1 WHERE id = ?2").run(at, task.id);
      touch(task, at);
    },

    turn(
      task: Task,
      fields: {
        startedAt: number;
        endedAt?: number | null;
        origin?: Turn["origin"];
        status?: Turn["status"];
        usage?: Usage | null;
      },
    ): Turn {
      const turn: Turn = {
        id: newId(),
        sessionId: sessionOf(task).id,
        origin: fields.origin ?? "user",
        status: fields.status ?? "completed",
        stopReason: null,
        wakeDepth: 0,
        usage: fields.usage ?? null,
        startedAt: fields.startedAt,
        endedAt: fields.endedAt === undefined ? fields.startedAt + MINUTE : fields.endedAt,
      };
      insertRow(db, "turns", turnToRow(turn));
      touch(task, turn.endedAt ?? turn.startedAt);
      return turn;
    },

    /** A permission request shown to the user: answered allow, answered reject, refused with none, cancelled or pending. */
    permission(
      task: Task,
      at: number,
      outcome: "allow" | "reject" | "none" | "cancelled" | "pending",
    ): void {
      const answered = outcome === "allow" || outcome === "reject" || outcome === "none";
      const item: Item = {
        id: newId(),
        sessionId: sessionOf(task).id,
        turnId: null,
        seq: ++seq,
        kind: "permission",
        requestId: newId(),
        toolCallId: newId(),
        options: [
          { id: "allow", name: "Allow", kind: "allow_once" },
          { id: "reject", name: "Reject", kind: "reject_once" },
        ],
        status: answered ? "answered" : outcome,
        selectedOptionId: outcome === "allow" || outcome === "reject" ? outcome : null,
        createdAt: at,
        updatedAt: at,
      };
      insertRow(db, "items", itemToRow(item));
      touch(task, at);
    },
  };
}

export const usage = (totalTokens: number): Usage => ({
  inputTokens: totalTokens,
  outputTokens: 0,
  totalTokens,
});
