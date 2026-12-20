// A SessionManager for the task tests. It writes session and turn rows like the real one and
// emits the same bus events, while each test ends turns and raises requests by hand.

import type {
  Item,
  ItemOfKind,
  ProposalItem,
  Session,
  StopReason,
  Turn,
  TurnStatus,
  Usage,
} from "@shared/contracts";
import { newId, randomHex } from "@shared/ids";
import type { Bus } from "../bus";
import type { Db } from "../db/db";
import { getItem, insertRow, itemToRow, sessionToRow, turnToRow } from "../db/rows";
import type { CreateSessionInput, PromptInput, SessionManager } from "../sessions/types";

interface SessionState {
  running: Turn | null;
  queue: PromptInput[];
  /** A queued prompt about to start; counts as busy while the ended turn is announced. */
  next: PromptInput | null;
  /** Held by `stop`: the queue waits for the next prompt, as in the real manager. */
  held: boolean;
  seq: number;
}

export interface FakeSessions extends SessionManager {
  created: CreateSessionInput[];
  prompts: { sessionId: string; input: PromptInput }[];
  notices: { sessionId: string; level: string; text: string }[];
  stopped: string[];
  /** The next `prompt` call rejects with this error. */
  failNextPrompt(error: Error): void;
  /** Ends the running turn; a queued prompt starts right after, as in the real manager. */
  finish(
    sessionId: string,
    status: Exclude<TurnStatus, "running">,
    options?: { usage?: Usage; stopReason?: StopReason },
  ): Turn;
  running(sessionId: string): Turn | null;
  toolCall(
    sessionId: string,
    fields: { toolCallId: string; title: string; status: ItemOfKind<"tool_call">["status"] },
  ): void;
  permission(
    sessionId: string,
    fields: { requestId: string; toolCallId: string; status: ItemOfKind<"permission">["status"] },
  ): void;
  question(
    sessionId: string,
    fields: { requestId: string; text: string; status: ItemOfKind<"question">["status"] },
  ): void;
}

export function createFakeSessions(db: Db, bus: Bus): FakeSessions {
  const states = new Map<string, SessionState>();
  let failure: Error | null = null;

  const state = (sessionId: string): SessionState => {
    const found = states.get(sessionId);
    if (!found) throw new Error(`Unknown session ${sessionId}`);
    return found;
  };

  const base = (sessionId: string) => {
    const now = Date.now();
    return {
      id: newId(),
      sessionId,
      turnId: state(sessionId).running?.id ?? null,
      seq: state(sessionId).seq++,
      createdAt: now,
      updatedAt: now,
    };
  };

  const startTurn = (sessionId: string, input: PromptInput): Turn => {
    const turn: Turn = {
      id: newId(),
      sessionId,
      origin: input.origin,
      status: "running",
      stopReason: null,
      wakeDepth: input.wakeDepth ?? 0,
      usage: null,
      startedAt: Date.now(),
      endedAt: null,
    };
    insertRow(db, "turns", turnToRow(turn));
    state(sessionId).running = turn;
    bus.emit("turn.updated", { turn });
    return turn;
  };

  const fake: FakeSessions = {
    created: [],
    prompts: [],
    notices: [],
    stopped: [],

    create(input) {
      const id = newId();
      const session: Session = {
        id,
        kind: input.kind,
        taskId: input.taskId,
        engineId: input.engineId,
        engineSessionId: null,
        cwd: input.cwd,
        createdAt: Date.now(),
        launch: input.launch ? { ...input.launch, sessionId: id } : null,
      };
      insertRow(db, "sessions", sessionToRow(session, randomHex()));
      // The real manager stores the agent with the launch settings; the task service reads it.
      db.query("UPDATE sessions SET agent_id = ?2 WHERE id = ?1").run(
        session.id,
        input.agentId ?? null,
      );
      states.set(session.id, { running: null, queue: [], next: null, held: false, seq: 0 });
      fake.created.push(input);
      return session;
    },

    async prompt(sessionId, input) {
      fake.prompts.push({ sessionId, input });
      if (failure) {
        const error = failure;
        failure = null;
        throw error;
      }
      const st = state(sessionId);
      st.held = false;
      if (st.running || st.next) {
        st.queue.push(input);
        return { queued: true };
      }
      const first = st.queue.shift();
      if (first) {
        // Prompts held by `stop` go out first.
        st.queue.push(input);
        startTurn(sessionId, first);
        return { queued: true };
      }
      return { turnId: startTurn(sessionId, input).id };
    },

    async cancel(sessionId) {
      if (state(sessionId).running)
        fake.finish(sessionId, "cancelled", { stopReason: "cancelled" });
    },

    answerPermission() {
      throw new Error("The task tests answer requests through item events");
    },
    answerQuestion() {
      throw new Error("The task tests answer requests through item events");
    },
    askUser() {
      return Promise.reject(new Error("ask_user is not part of the task tests"));
    },

    isBusy(sessionId) {
      const st = states.get(sessionId);
      return (
        st !== undefined &&
        (st.running !== null || (st.queue.length > 0 && !st.held) || st.next !== null)
      );
    },

    async stop(sessionId) {
      fake.stopped.push(sessionId);
      const st = state(sessionId);
      // A queued prompt about to start (`next`) is held too, as in the real manager.
      if (st.queue.length > 0 || st.next !== null) st.held = true;
      if (st.running) fake.finish(sessionId, "cancelled", { stopReason: "cancelled" });
    },

    async stopAll() {},

    release(sessionId) {
      const st = state(sessionId);
      if (!st.held || st.queue.length === 0) return false;
      st.held = false;
      const next = st.queue.shift();
      if (next && !st.running) startTurn(sessionId, next);
      return true;
    },

    queuedTexts(sessionId) {
      return state(sessionId).queue.map((input) => input.text);
    },

    takeQueued(sessionId) {
      const st = state(sessionId);
      st.held = false;
      return st.queue.splice(0).map((input) => input.text);
    },

    addNotice(sessionId, notice) {
      fake.notices.push({ sessionId, ...notice });
      const item: Item = { ...base(sessionId), turnId: null, kind: "notice", ...notice };
      bus.emit("item.upsert", { item });
      return item;
    },

    // Proposal items are stored like the real manager stores them: the setup service reads them back.
    addProposal(sessionId, fields) {
      const item: ProposalItem = { ...base(sessionId), kind: "proposal", revision: 0, ...fields };
      insertRow(db, "items", itemToRow(item));
      bus.emit("item.upsert", { item });
      return item;
    },

    updateProposal(itemId, patch) {
      const stored = getItem(db, itemId);
      if (stored?.kind !== "proposal") throw new Error(`Unknown proposal item ${itemId}`);
      const item: ProposalItem = {
        ...stored,
        ...patch,
        revision: stored.revision + 1,
        updatedAt: Date.now(),
      };
      db.query("UPDATE items SET data = ?2, updated_at = ?3 WHERE id = ?1").run(
        item.id,
        itemToRow(item).data,
        item.updatedAt,
      );
      bus.emit("item.upsert", { item });
      return item;
    },

    failNextPrompt(error) {
      failure = error;
    },

    finish(sessionId, status, options = {}) {
      const st = state(sessionId);
      const turn = st.running;
      if (!turn) throw new Error(`No turn runs in session ${sessionId}`);
      const ended: Turn = {
        ...turn,
        status,
        stopReason: options.stopReason ?? (status === "completed" ? "end_turn" : null),
        usage: options.usage ?? null,
        endedAt: Date.now(),
      };
      db.query(
        "UPDATE turns SET status = ?2, stop_reason = ?3, usage = ?4, ended_at = ?5 WHERE id = ?1",
      ).run(
        ended.id,
        ended.status,
        ended.stopReason,
        ended.usage ? JSON.stringify(ended.usage) : null,
        ended.endedAt,
      );
      st.running = null;
      st.next = st.held ? null : (st.queue.shift() ?? null);
      bus.emit("turn.updated", { turn: ended });
      const next = st.next;
      st.next = null;
      // A `stop` while the end was announced holds the queue, as in the real manager.
      if (next && st.held) st.queue.unshift(next);
      else if (next) startTurn(sessionId, next);
      return ended;
    },

    running: (sessionId) => state(sessionId).running,

    toolCall(sessionId, fields) {
      const item: Item = {
        ...base(sessionId),
        kind: "tool_call",
        toolKind: "edit",
        content: [],
        locations: [],
        ...fields,
      };
      bus.emit("item.upsert", { item });
    },

    permission(sessionId, fields) {
      const item: Item = {
        ...base(sessionId),
        kind: "permission",
        options: [{ id: "allow", name: "Allow", kind: "allow_once" }],
        selectedOptionId: fields.status === "answered" ? "allow" : null,
        ...fields,
      };
      bus.emit("item.upsert", { item });
    },

    question(sessionId, fields) {
      const item: Item = {
        ...base(sessionId),
        kind: "question",
        options: [],
        answer: fields.status === "answered" ? "yes" : null,
        agentWaiting: true,
        ...fields,
      };
      bus.emit("item.upsert", { item });
    },
  };
  return fake;
}
