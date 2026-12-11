// Test fixtures for rooms, MCP and connections: a fresh database, rows to build on, and
// small stand-ins for the task service and the session manager (other streams own those).

import { rmSync } from "node:fs";
import type { BusEventFrame, Session, Task, Turn, TurnStatus } from "@shared/contracts";
import { newId, randomHex } from "@shared/ids";
import { type Bus, createBus } from "../bus";
import { type Db, openDatabase } from "../db/db";
import {
  agentToRow,
  getTask,
  insertRow,
  projectToRow,
  sessionToRow,
  taskToRow,
  turnToRow,
} from "../db/rows";
import { type RouteModule, startServer } from "../http/server";
import { createWsHub } from "../http/ws";
import type { SessionManager } from "../sessions/types";
import type { TaskService, WakeDigest } from "../tasks/types";
import { makeTempDir } from "../testing";

export class FakeTasks implements Pick<TaskService, "wake" | "setStatus"> {
  wakes: { taskId: string; digest: WakeDigest }[] = [];
  statuses: { taskId: string; text: string }[] = [];
  /** When set, the next wake rejects with it. */
  failNext: Error | null = null;

  wake(taskId: string, digest: WakeDigest): Promise<void> {
    this.wakes.push({ taskId, digest });
    const error = this.failNext;
    this.failNext = null;
    return error ? Promise.reject(error) : Promise.resolve();
  }

  setStatus(taskId: string, text: string): void {
    this.statuses.push({ taskId, text });
  }
}

interface PendingQuestion {
  sessionId: string;
  text: string;
  options: string[];
  answer(text: string): void;
  cancel(reason: string): void;
}

export class FakeSessions implements Pick<SessionManager, "isBusy" | "askUser"> {
  busy = new Set<string>();
  questions: PendingQuestion[] = [];
  answered: string[] = [];

  isBusy(sessionId: string): boolean {
    return this.busy.has(sessionId);
  }

  /** Questions withdrawn because the caller's signal aborted. */
  withdrawn: string[] = [];

  askUser(
    sessionId: string,
    input: { text: string; options: string[] },
    signal?: AbortSignal,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      signal?.addEventListener("abort", () => {
        this.withdrawn.push(input.text);
        reject(new Error("The question was cancelled"));
      });
      this.questions.push({
        sessionId,
        ...input,
        answer: (text) => {
          this.answered.push(text);
          resolve(text);
        },
        cancel: (reason) => reject(new Error(reason)),
      });
    });
  }
}

export interface Kit {
  db: Db;
  bus: Bus;
  frames: BusEventFrame[];
  /** A task with an agent of that name, optionally with a session. */
  task(agentName: string, options?: { session?: boolean; archived?: boolean }): Task;
  /** The task's session and its MCP key (created by `task` unless `session: false`). */
  sessionOf(taskId: string): { session: Session; key: string };
  /** A setup-chat session and its key. */
  setupSession(): { session: Session; key: string };
  /** Records a turn for the session and emits `turn.updated`. */
  turn(sessionId: string, status: TurnStatus, wakeDepth?: number): Turn;
  close(): void;
}

export function openKit(): Kit {
  const dir = makeTempDir("vataha-rooms-");
  const db = openDatabase(dir);
  const bus = createBus();
  const frames: BusEventFrame[] = [];
  bus.onAny((frame) => frames.push(frame));
  const sessions = new Map<string, { session: Session; key: string }>();
  const now = Date.now();
  const projectId = newId();
  insertRow(
    db,
    "projects",
    projectToRow({
      id: projectId,
      name: "demo",
      path: `${dir}/demo`,
      setupCommand: null,
      checkCommand: null,
      createdAt: now,
    }),
  );

  const addSession = (kind: "task" | "setup", taskId: string | null) => {
    const session: Session = {
      id: newId(),
      kind,
      taskId,
      engineId: "fake",
      engineSessionId: null,
      cwd: dir,
      createdAt: Date.now(),
    };
    const key = randomHex();
    insertRow(db, "sessions", sessionToRow(session, key));
    return { session, key };
  };

  return {
    db,
    bus,
    frames,
    task(agentName, options = {}) {
      // Tasks of the same agent share it, as on the board.
      const existing = db
        .query<{ id: string }, [string]>("SELECT id FROM agents WHERE name = ?1")
        .get(agentName);
      const agentId = existing?.id ?? newId();
      if (!existing) {
        insertRow(
          db,
          "agents",
          agentToRow({
            revision: 0,
            id: agentId,
            name: agentName,
            engineId: "fake",
            model: null,
            engineMode: null,
            autonomy: "free",
            instructions: "",
            skills: [],
            color: "blue",
            createdAt: now,
            updatedAt: now,
          }),
        );
      }
      const task: Task = {
        id: newId(),
        kind: "single",
        parentTaskId: null,
        projectId,
        agentId,
        title: `Work of ${agentName}`,
        prompt: "Do the work",
        status: "working",
        attention: null,
        activity: null,
        activityAt: now,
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
        createdAt: now,
        updatedAt: now,
        archivedAt: options.archived ? now : null,
        readState: { outputSeq: 0, seenSeq: 0, revision: 0 },
        revision: 0,
      };
      insertRow(db, "tasks", taskToRow(task));
      if (options.session !== false) sessions.set(task.id, addSession("task", task.id));
      return getTask(db, task.id) ?? task;
    },
    sessionOf(taskId) {
      const entry = sessions.get(taskId);
      if (!entry) throw new Error(`Task ${taskId} has no session in this kit`);
      return entry;
    },
    setupSession: () => addSession("setup", null),
    turn(sessionId, status, wakeDepth = 0) {
      const turn: Turn = {
        id: newId(),
        sessionId,
        origin: wakeDepth > 0 ? "wake" : "user",
        status,
        stopReason: null,
        wakeDepth,
        usage: null,
        startedAt: Date.now(),
        endedAt: status === "running" ? null : Date.now(),
      };
      insertRow(db, "turns", turnToRow(turn));
      bus.emit("turn.updated", { turn });
      return turn;
    },
    close() {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export interface Served {
  /** e.g. http://127.0.0.1:53211 */
  url: string;
  /** Fetches a path with the bearer token. */
  api(path: string, init?: RequestInit): Promise<Response>;
  stop(): Promise<void>;
}

/** Serves these routes on a free port, as the core would. */
export function serve(
  bus: Bus,
  routes: RouteModule,
  options: { idleTimeoutSeconds?: number } = {},
): Served {
  const token = randomHex();
  const hub = createWsHub({ bus, token });
  const server = startServer({
    port: 0,
    token,
    routes,
    hub,
    uiDir: null,
    devUiOrigin: null,
    ...options,
  });
  const url = `http://127.0.0.1:${server.port}`;
  return {
    url,
    api(path, init = {}) {
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${token}`);
      return fetch(`${url}${path}`, { ...init, headers });
    },
    async stop() {
      hub.close();
      await server.stop(true);
    },
  };
}
