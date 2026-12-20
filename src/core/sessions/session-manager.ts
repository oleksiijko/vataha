import { findAtTokens } from "@shared/at-refs";
import { type LaunchExtras, launchExtrasSchema } from "@shared/config";
import {
  type Autonomy,
  autonomySchema,
  type EngineDriver,
  engineDriverSchema,
  exitPlanInputSchema,
  type ITEM_BASE_KEYS,
  type Item,
  type ItemOfKind,
  type ItemsPage,
  OK,
  permissionAnswerSchema,
  questionAnswerSchema,
  type Session,
  type StopReason,
  type Turn,
  type TurnOrigin,
  type Usage,
} from "@shared/contracts";
import { newId, randomHex } from "@shared/ids";
import { composeLaunchPrompt } from "@shared/launch-prompt";
import { SESSION_IDLE_STOP_MS } from "@shared/limits";
import { providerLimit } from "@shared/provider-limit";
import { sessionDispatchSchema, sessionPromptSchema } from "@shared/session-prompt";
import { z } from "zod";
import type { Bus } from "../bus";
import { type Db, transaction } from "../db/db";
import { requireRevision } from "../db/revision";
import {
  getItem,
  getProject,
  getSession,
  getTask,
  type ItemRow,
  insertRow,
  itemFromRow,
  itemToRow,
  listItems,
  listPendingRequests,
  listTurnsByStatus,
  sessionToRow,
  turnToRow,
} from "../db/rows";
import type { EngineEvent, PermissionRequest, ToolEvent } from "../engines/acp-session";
import { messageOf } from "../engines/detect";
import { type EngineSession, openEngineSession, plainFailure } from "../engines/engine-session";
import { SessionLostError, TurnFailedError } from "../engines/turn-failure";
import type { EngineRegistry } from "../engines/types";
import { HttpError, json, type RouteModule, readBody } from "../http/server";
import { bunChildArgs } from "../platform/bun-child";
import { verifyTaskWorktree } from "../workspaces/git";
import { expandReferences } from "../workspaces/references";
import type {
  CreateSessionInput,
  ItemPager,
  McpServerSpec,
  PermissionPolicy,
  PromptInput,
  SessionManager,
} from "./types";

/** After a cancel, the engine gets this long to end the turn before its child is stopped. */
export const CANCEL_GRACE_MS = 10_000;

type ItemFields = Item extends infer I
  ? I extends Item
    ? Omit<I, (typeof ITEM_BASE_KEYS)[number]>
    : never
  : never;
type TextItem =
  | ItemOfKind<"agent_message">
  | ItemOfKind<"agent_thought">
  | ItemOfKind<"user_message">;
type ToolItem = ItemOfKind<"tool_call">;
type PlanItem = ItemOfKind<"plan">;

/** Where the events of the running turn (or, between turns, of no turn) land. */
interface Stream {
  nativeSessionId?: string;
  messages: Map<string, TextItem>;
  turnId: string | null;
  /** The message still receiving chunks; its text is persisted when it closes. */
  open: { item: TextItem; messageId: string | null } | null;
  tools: Map<string, ToolItem>;
  plan: PlanItem | null;
}

interface Queued {
  queueId: number;
  dispatchId: string;
  state: "queued" | "prepared" | "sending";
  questionId: string | null;
  texts: string[] | null;
  text: string;
  origin: TurnOrigin;
  wakeDepth: number;
  digest: { roomId: string; messageIds: number[] } | null;
  /** The user_message or room_digest item shown while queued. */
  item: Item | null;
  /** See `PromptInput.shown`. */
  shown?: string | null;
  lead?: string;
}

interface RunningTurn {
  turn: Turn;
  entry: Queued;
  restorePreamble: boolean;
  cancelRequested: boolean;
  discardRequested: boolean;
  interrupted: boolean;
  done: Promise<void>;
}

interface Launch {
  extras: LaunchExtras;
  model: string | null;
  engineMode: string | null;
  autonomy: Autonomy;
  preamble: string | null;
  agentId: string | null;
  /** The driver the session opens with; null until a session older than the column opens. */
  driver: EngineDriver | null;
}

interface Live {
  session: Session;
  launch: Launch;
  engine: EngineSession | null;
  opening: Promise<EngineSession> | null;
  /** Aborts the engine that is still opening (cancel or stop during the handshake). */
  openAbort: AbortController | null;
  /** The engine session is new, so the preamble goes ahead of the next prompt. */
  sendPreamble: boolean;
  turn: RunningTurn | null;
  stream: Stream;
  childStreams: Map<string, Stream>;
  queue: Queued[];
  preparing: Promise<void> | null;
  /** Set by `stop`: the queue waits for the next prompt instead of running on its own. */
  held: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

interface PendingRequest {
  validateConsent?: (
    consent: { expectedRevision?: number; expectedPlanText?: string } | undefined,
  ) => void;
  kind: "permission" | "question";
  sessionId: string;
  /** The engine's options, for permissions. */
  options: PermissionRequest["options"];
  /** Whether the engine still waits for the answer; false for a question it gave up on. */
  waiting: boolean;
  /** Answers the request (the value may be null for a permission rejected without a reject option) or cancels it. */
  settle(value: string | null, status: "answered" | "cancelled"): void;
  /**
   * The engine no longer waits (its call or its turn ended): a permission is cancelled, a
   * question stays for the user and its answer goes to the session as a message.
   */
  release(): void;
}

export interface SessionManagerDeps {
  db: Db;
  bus: Bus;
  engines: Pick<EngineRegistry, "get" | "rememberChoices" | "rememberQuota" | "validateAccount">;
  /** The data folder, which holds the empty config a Bun engine child reads (bun-child.ts). */
  dataDir: string;
  /** MCP servers handed to the engine when its session opens (section 8). */
  mcpServersFor?: (session: Session) => McpServerSpec[];
  /** Rules consulted before a permission request reaches the user; by default always "ask". */
  permissionPolicy?: PermissionPolicy;
  /** Section 19: an agent's extra engine arguments and variables, added when its session opens. */
  launchExtras?: (agentId: string | null) => { args: string[]; env: Record<string, string> };
  idleStopMs?: number;
  cancelGraceMs?: number;
  /**
   * Extension point: text sent after the stored preamble each time the preamble is sent (the
   * project notes section, section 20), composed then for `prompt`, the text it goes ahead
   * of; null adds nothing. When it throws, its message becomes an error notice and the
   * preamble goes without it.
   */
  preambleContext?: (session: Session, prompt: string) => Promise<string | null>;
  /**
   * Section 22: runs while the prompt is queued, before a turn starts; it may
   * wait (an assembly part's landing), change the workspace (a sync) and return lines that go
   * ahead of the prompt. `fresh` says the preamble goes with this prompt. When it throws, its
   * message becomes an error notice and the prompt goes as it is. `replay` keeps saved text
   * unchanged: wait for workspace operations, but do not prepare or acknowledge new context.
   */
  beforeTurn?: (session: Session, fresh: boolean, replay: boolean) => Promise<string | null>;
}

export interface SessionManagerService extends SessionManager {
  /** Items with a still-streaming message's text filled in (`GET /api/tasks/:id/items`). */
  pageItems: ItemPager;
  /** Boot-only: restores review questions and returns sessions with provably unsent input. */
  recoverDispatches(): Session[];
}

const launchRowSchema = z.object({
  launch_extras: z.string(),
  model: z.string().nullable(),
  engine_mode: z.string().nullable(),
  autonomy: autonomySchema,
  preamble: z.string().nullable(),
  agent_id: z.string().nullable(),
  driver: engineDriverSchema.nullable(),
});

/** The command a tool call runs, when the engine put one in its input. */
const commandInputSchema = z.object({ command: z.union([z.string(), z.array(z.string())]) });

const ASK_ALWAYS: PermissionPolicy = { decide: () => "ask" };

const SESSION_LOST_NOTICE =
  "The engine could not continue its earlier session, so this turn started a new one.";

const STOP_NOTICES: Partial<Record<StopReason, string>> = {
  max_tokens: "The engine stopped because it reached its token limit.",
  max_turn_requests: "The engine stopped because it reached its limit of requests for one turn.",
  refusal: "The engine refused to continue.",
};

/** Left in a session whose permission request a restart cancelled. */
export const PERMISSION_RESTART_NOTE =
  "Vataha restarted while this permission was waiting, so it was cancelled. Continue the task and the agent will ask again.";

/** The message that brings the agent the answer to a question it stopped waiting for. */
const answerMessage = (question: string, answer: string) =>
  `Answer to your question "${question}": ${answer}`;

/**
 * Marks turns left `running` by an earlier core run as `interrupted` and announces each with
 * `turn.updated`. Call it once at boot, after every service listening to the bus exists.
 */
export function markInterruptedTurns(db: Db, bus: Bus, now = Date.now()): Turn[] {
  const turns = listTurnsByStatus(db, "running").map(
    (turn): Turn => ({ ...turn, status: "interrupted", endedAt: now }),
  );
  const update = db.query("UPDATE turns SET status = ?1, ended_at = ?2 WHERE id = ?3");
  for (const turn of turns) update.run(turn.status, turn.endedAt, turn.id);
  for (const turn of turns) bus.emit("turn.updated", { turn });
  return turns;
}

export function createSessionManager(deps: SessionManagerDeps): SessionManagerService {
  const { db, bus } = deps;
  const mcpServersFor = deps.mcpServersFor ?? (() => []);
  const permissionPolicy = deps.permissionPolicy ?? ASK_ALWAYS;
  const launchExtras = deps.launchExtras ?? (() => ({ args: [], env: {} }));
  const idleStopMs = deps.idleStopMs ?? SESSION_IDLE_STOP_MS;
  const cancelGraceMs = deps.cancelGraceMs ?? CANCEL_GRACE_MS;
  const lives = new Map<string, Live>();
  const recoveryOffered = new Set<string>();
  const pending = new Map<string, PendingRequest>();

  // ─── Items ─────────────────────────────────────────────────────────────────────────────

  // Numbered across a task's sessions, so a session that takes over a task continues its
  // chat in order.
  const nextSeqQuery = db.query<{ seq: number }, [string]>(
    `SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM items WHERE session_id IN (
       SELECT ?1 UNION SELECT o.id FROM sessions o JOIN sessions s ON o.task_id = s.task_id WHERE s.id = ?1
     )`,
  );
  const nextSeq = (sessionId: string) => nextSeqQuery.get(sessionId)?.seq ?? 1;
  const updateItemQuery = db.query(
    "UPDATE items SET turn_id = $turn_id, seq = $seq, data = $data, updated_at = $updated_at WHERE id = $id",
  );

  function addItem<F extends ItemFields>(sessionId: string, turnId: string | null, fields: F) {
    const now = Date.now();
    const item = {
      ...fields,
      id: newId(),
      sessionId,
      turnId,
      seq: nextSeq(sessionId),
      createdAt: now,
      updatedAt: now,
    };
    insertRow(db, "items", itemToRow(item));
    bus.emit("item.upsert", { item });
    return item;
  }

  function saveItem<I extends Item>(item: I, publish = true): I {
    const saved = { ...item, updatedAt: Date.now() };
    const row = itemToRow(saved);
    updateItemQuery.run({
      id: row.id,
      turn_id: row.turn_id,
      seq: row.seq,
      data: row.data,
      updated_at: row.updated_at,
    });
    if (publish) bus.emit("item.upsert", { item: saved });
    return saved;
  }

  // ─── Loading ───────────────────────────────────────────────────────────────────────────

  const emptyStream = (turnId: string | null): Stream => ({
    turnId,
    messages: new Map(),
    open: null,
    tools: new Map(),
    plan: null,
  });

  function load(sessionId: string): Live {
    const existing = lives.get(sessionId);
    if (existing) return existing;
    const session = getSession(db, sessionId);
    if (!session) throw new HttpError(404, `Unknown session ${sessionId}`);
    const row = launchRowSchema.parse(
      db
        .query(
          "SELECT model, engine_mode, autonomy, preamble, agent_id, driver, launch_extras FROM sessions WHERE id = ?1",
        )
        .get(sessionId),
    );
    // A sending row may already have reached a legacy engine. Only its review decision
    // can requeue it; prepared and queued rows have not crossed the send boundary.
    const queue = db
      .query<
        {
          id: number;
          itemId: string | null;
          input: string;
          dispatchId: string;
          state: string;
          held: number;
          turnId: string | null;
          lead: string | null;
          texts: string | null;
          questionId: string | null;
        },
        [string]
      >(
        `SELECT id,item_id AS itemId,input,dispatch_id AS dispatchId,state,held,
         turn_id AS turnId,lead,texts,question_id AS questionId FROM session_prompts
         WHERE session_id = ?1 ORDER BY id`,
      )
      .all(sessionId)
      .map((row): Queued => {
        const dispatch = sessionDispatchSchema.parse({
          ...row,
          input: JSON.parse(row.input),
          held: row.held === 1,
          texts: row.texts === null ? null : JSON.parse(row.texts),
        });
        const input = dispatch.input;
        return {
          ...input,
          queueId: dispatch.id,
          dispatchId: dispatch.dispatchId,
          state: dispatch.state,
          questionId: dispatch.questionId,
          texts: dispatch.texts,
          lead: dispatch.lead ?? undefined,
          wakeDepth: input.wakeDepth ?? 0,
          digest: input.digest ?? null,
          item: dispatch.itemId ? getItem(db, dispatch.itemId) : null,
        };
      });
    const live: Live = {
      session,
      launch: {
        extras: launchExtrasSchema.parse(JSON.parse(row.launch_extras)),
        model: row.model,
        engineMode: row.engine_mode,
        autonomy: row.autonomy,
        preamble: row.preamble,
        agentId: row.agent_id,
        driver: row.driver,
      },
      engine: null,
      opening: null,
      openAbort: null,
      sendPreamble: false,
      turn: null,
      stream: emptyStream(null),
      childStreams: new Map(),
      queue,
      preparing: null,
      held: queue.length > 0,
      idleTimer: null,
    };
    lives.set(sessionId, live);
    return live;
  }

  // ─── Engine events ─────────────────────────────────────────────────────────────────────

  /** Persists the streaming message's text; the next chunk starts a new message. */
  function closeText(live: Live): void {
    const open = live.stream.open;
    if (!open) return;
    live.stream.open = null;
    saveItem(open.item);
  }

  function applyText(live: Live, event: Extract<EngineEvent, { type: "text" }>): void {
    const open = live.stream.open;
    if (open && open.item.kind === event.kind && open.messageId === event.messageId) {
      open.item = { ...open.item, text: open.item.text + event.text };
      bus.emit("item.delta", {
        sessionId: live.session.id,
        itemId: open.item.id,
        delta: event.text,
      });
      return;
    }
    closeText(live);
    const textFields = {
      text: event.text,
      ...(live.stream.nativeSessionId ? { nativeSessionId: live.stream.nativeSessionId } : {}),
    };
    const item = addItem(
      live.session.id,
      live.stream.turnId,
      event.kind === "user_message"
        ? { ...textFields, kind: "user_message", queued: false }
        : { ...textFields, kind: event.kind },
    );
    live.stream.open = { item, messageId: event.messageId };
  }

  function applyTool(live: Live, tool: ToolEvent): void {
    closeText(live);
    const { toolCallId, ...changes } = tool;
    const known = live.stream.tools.get(toolCallId);
    const item = known
      ? saveItem({
          ...known,
          ...changes,
          revision:
            (known.revision ?? 0) +
            (JSON.stringify({ input: known.input, content: known.content }) ===
            JSON.stringify({
              input: changes.input === undefined ? known.input : changes.input,
              content: changes.content ?? known.content,
            })
              ? 0
              : 1),
        })
      : addItem(live.session.id, live.stream.turnId, {
          kind: "tool_call",
          ...(live.stream.nativeSessionId ? { nativeSessionId: live.stream.nativeSessionId } : {}),
          toolCallId,
          title: changes.title ?? "Tool call",
          toolKind: changes.toolKind ?? "other",
          status: changes.status ?? "pending",
          ...(changes.input === undefined ? {} : { input: changes.input }),
          content: changes.content ?? [],
          locations: changes.locations ?? [],
        });
    live.stream.tools.set(toolCallId, item);
  }

  function nativeLive(live: Live, id: string): Live {
    let stream = live.childStreams.get(id);
    if (!stream || stream.turnId !== live.stream.turnId) {
      if (stream) closeText({ ...live, stream });
      stream = { ...emptyStream(live.stream.turnId), nativeSessionId: id };
      live.childStreams.set(id, stream);
    }
    return { ...live, stream };
  }

  function onEvent(live: Live, event: EngineEvent, engineRevision: number): void {
    if (event.nativeSessionId) live = nativeLive(live, event.nativeSessionId);
    switch (event.type) {
      case "commands":
        if (event.nativeSessionId) return;
        db.query(
          "INSERT INTO session_commands(session_id,commands) VALUES (?1,?2) ON CONFLICT(session_id) DO UPDATE SET commands=excluded.commands",
        ).run(live.session.id, JSON.stringify(event.commands));
        return;
      case "compaction": {
        closeText(live);
        const row = db
          .query<ItemRow, [string, string, string | null]>(
            "SELECT * FROM items WHERE session_id=?1 AND kind='notice' AND json_extract(data,'$.compaction.id')=?2 AND json_extract(data,'$.nativeSessionId') IS ?3 ORDER BY seq DESC LIMIT 1",
          )
          .get(live.session.id, event.id, event.nativeSessionId ?? null);
        const previous = row ? itemFromRow(row) : null;
        const prior = previous?.kind === "notice" ? previous.compaction : undefined;
        const compaction = {
          id: event.id,
          status:
            event.status === undefined
              ? (prior?.status ?? "in_progress")
              : (event.status ?? "in_progress"),
          summary:
            event.summary === undefined
              ? (prior?.summary ?? "") + (event.append ?? "")
              : (event.summary ?? ""),
          error: event.error === undefined ? (prior?.error ?? null) : event.error,
        };
        const data = {
          kind: "notice" as const,
          level: compaction.status === "failed" ? ("warning" as const) : ("info" as const),
          text:
            compaction.status === "completed"
              ? "Context compacted"
              : compaction.status === "failed"
                ? "Context compaction failed"
                : compaction.status === "cancelled"
                  ? "Context compaction cancelled"
                  : "Compacting context",
          compaction,
          ...(event.nativeSessionId ? { nativeSessionId: event.nativeSessionId } : {}),
        };
        if (previous) saveItem({ ...previous, ...data });
        else addItem(live.session.id, live.stream.turnId, data);
        return;
      }
      case "session_message": {
        closeText(live);
        const previous = live.stream.messages.get(event.messageId);
        if (event.text === undefined) return;
        const text = event.append ? (previous?.text ?? "") + event.text : event.text;
        const item = previous
          ? saveItem({ ...previous, text })
          : addItem(live.session.id, live.stream.turnId, {
              kind: "agent_message",
              text,
              ...(live.stream.nativeSessionId
                ? { nativeSessionId: live.stream.nativeSessionId }
                : {}),
            });
        live.stream.messages.set(event.messageId, item);
        return;
      }
      case "text":
        applyText(live, event);
        return;
      case "tool":
        applyTool(live, event.tool);
        return;
      case "plan": {
        closeText(live);
        const plan = live.stream.plan;
        live.stream.plan = plan
          ? saveItem({ ...plan, entries: event.entries })
          : addItem(live.session.id, live.stream.turnId, {
              kind: "plan",
              entries: event.entries,
              ...(live.stream.nativeSessionId
                ? { nativeSessionId: live.stream.nativeSessionId }
                : {}),
            });
        return;
      }
      case "notice":
        closeText(live);
        addItem(live.session.id, live.stream.turnId, {
          kind: "notice",
          level: event.level,
          text: event.text,
          ...(event.subagent ? { subagent: event.subagent } : {}),
          ...(live.stream.nativeSessionId ? { nativeSessionId: live.stream.nativeSessionId } : {}),
        });
        return;
      case "quota":
        deps.engines.rememberQuota(live.session.engineId, event.quota, engineRevision);
        return;
      case "choices":
        if (!event.nativeSessionId)
          deps.engines.rememberChoices(live.session.engineId, event.choices, engineRevision);
        return;
    }
  }

  // ─── Permissions and questions ─────────────────────────────────────────────────────────

  /** The folder or file a tool's input names (Grep and Glob send it there, not as a location). */
  const inputPaths = (input: unknown): string[] => {
    if (typeof input !== "object" || input === null) return [];
    return ["path", "file_path", "directory"].flatMap((key) => {
      const value = (input as Record<string, unknown>)[key];
      return typeof value === "string" && value !== "" ? [value] : [];
    });
  };

  function policyDecision(
    live: Live,
    tool: ToolItem | undefined,
    toolName: string | undefined,
  ): "allow" | "deny" | "ask" {
    const title = tool?.title ?? "Tool call";
    try {
      return permissionPolicy.decide({
        sessionId: live.session.id,
        taskId: live.session.taskId,
        agentId: live.launch.agentId,
        request: {
          kind: tool?.toolKind ?? "other",
          title,
          name: toolName ?? title,
          command: commandInputSchema.safeParse(tool?.input).data?.command ?? null,
          paths: [...(tool?.locations.map((l) => l.path) ?? []), ...inputPaths(tool?.input)],
        },
      });
    } catch (error) {
      // A broken rule must not decide anything: the user is asked instead.
      console.error(`[sessions] the permission policy failed for ${live.session.id}:`, error);
      return "ask";
    }
  }

  /** Resolves with the option to answer the engine with, or null for "cancelled". */
  function onPermission(
    live: Live,
    request: PermissionRequest,
    signal: AbortSignal,
  ): Promise<string | null> {
    if (request.nativeSessionId) live = nativeLive(live, request.nativeSessionId);
    applyTool(live, request.tool);
    const tool = live.stream.tools.get(request.tool.toolCallId);
    const option = (...kinds: PermissionRequest["options"][number]["kind"][]) =>
      kinds.map((kind) => request.options.find((o) => o.kind === kind)).find((o) => o) ?? null;

    const planInput =
      request.toolName === "ExitPlanMode"
        ? exitPlanInputSchema.safeParse(tool?.input).data
        : undefined;
    if (request.toolName === "ExitPlanMode" && !planInput) {
      addItem(live.session.id, live.stream.turnId, {
        kind: "notice",
        level: "warning",
        text: "The agent did not include a readable plan. The request was rejected; ask it to submit the plan again.",
        ...(live.stream.nativeSessionId ? { nativeSessionId: live.stream.nativeSessionId } : {}),
      });
      return Promise.resolve(option("reject_once", "reject_always")?.id ?? null);
    }
    const planReview = planInput
      ? { text: planInput.plan, revision: tool?.revision ?? 0 }
      : undefined;
    const decision = policyDecision(live, tool, request.toolName);
    const allow = option("allow_once", "allow_always");
    // An "allow" the engine offers no allow option for goes to the user.
    if (decision === "deny" || (decision === "allow" && allow && !planReview)) {
      const chosen = decision === "allow" ? allow : option("reject_once", "reject_always");
      addItem(live.session.id, live.stream.turnId, {
        kind: "notice",
        level: decision === "allow" ? "info" : "warning",
        text: `${decision === "allow" ? "Allowed" : "Refused"} by rule: ${tool?.title ?? "Tool call"}`,
      });
      return Promise.resolve(chosen?.id ?? null);
    }
    if (!planReview && live.launch.autonomy === "free" && allow) return Promise.resolve(allow.id);

    const requestId = newId();
    let item: ItemOfKind<"permission"> = addItem(live.session.id, live.stream.turnId, {
      kind: "permission",
      requestId,
      toolCallId: request.tool.toolCallId,
      options: request.options,
      status: "pending",
      selectedOptionId: null,
      ...(planReview ? { planReview } : {}),
      ...(live.stream.nativeSessionId ? { nativeSessionId: live.stream.nativeSessionId } : {}),
    });
    return new Promise((resolve) => {
      const settle = (optionId: string | null, status: "answered" | "cancelled") => {
        if (!pending.delete(requestId)) return;
        signal.removeEventListener("abort", onAbort);
        item = saveItem({ ...item, status, selectedOptionId: optionId });
        resolve(optionId);
      };
      const onAbort = () => settle(null, "cancelled");
      pending.set(requestId, {
        kind: "permission",
        validateConsent: planReview
          ? (consent) => {
              const current = live.stream.tools.get(request.tool.toolCallId);
              const currentPlan = exitPlanInputSchema.safeParse(current?.input).data;
              if (!currentPlan) {
                settle(null, "cancelled");
                throw new HttpError(
                  409,
                  "The plan is no longer readable. Ask the agent to submit it again.",
                );
              }
              const latest = { text: currentPlan.plan, revision: current?.revision ?? 0 };
              if (
                item.planReview?.revision !== latest.revision ||
                item.planReview.text !== latest.text
              )
                item = saveItem({ ...item, planReview: latest });
              requireRevision(latest.revision, consent?.expectedRevision ?? -1);
              if (consent?.expectedPlanText !== latest.text) {
                throw new HttpError(
                  409,
                  "This plan changed since you opened it. Reload to review the latest plan.",
                );
              }
            }
          : undefined,
        sessionId: live.session.id,
        options: request.options,
        waiting: true,
        settle,
        release: onAbort,
      });
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  function findRequestItem(kind: "permission" | "question", requestId: string): boolean {
    return (
      db
        .query(
          "SELECT 1 FROM items WHERE kind = ?1 AND json_extract(data, '$.requestId') = ?2 LIMIT 1",
        )
        .get(kind, requestId) !== null
    );
  }

  function pendingRequest(kind: "permission" | "question", requestId: string): PendingRequest {
    const request = pending.get(requestId);
    if (request?.kind === kind) return request;
    if (findRequestItem(kind, requestId)) {
      throw new HttpError(409, `This ${kind} was already answered or cancelled`);
    }
    throw new HttpError(404, `Unknown ${kind} ${requestId}`);
  }

  /**
   * Ends the session's pending requests. "release" when the engine stops waiting (a turn
   * ends): permissions are cancelled and questions stay for the user. "withdraw" for Stop,
   * delete and archive: questions are cancelled too.
   */
  function cancelPending(sessionId: string, how: "release" | "withdraw"): void {
    for (const request of [...pending.values()]) {
      if (request.sessionId !== sessionId) continue;
      if (how === "release") request.release();
      else request.settle(null, "cancelled");
    }
  }

  // ─── Turns ─────────────────────────────────────────────────────────────────────────────

  function startIdleTimer(live: Live): void {
    if (live.idleTimer) clearTimeout(live.idleTimer);
    live.idleTimer = setTimeout(() => {
      live.idleTimer = null;
      // A question the engine stopped waiting for does not keep it running: its answer
      // starts the engine again.
      const waiting = [...pending.values()].some(
        (r) => r.sessionId === live.session.id && r.waiting,
      );
      if (live.turn || live.opening || waiting) return;
      const engine = live.engine;
      live.engine = null;
      engine?.close().catch((error: unknown) => {
        console.error(`[sessions] stopping idle engine of ${live.session.id} failed:`, error);
      });
    }, idleStopMs);
    live.idleTimer.unref();
  }

  /** Stores the id the engine continues the session with. */
  function saveEngineSessionId(live: Live, engineSessionId: string): void {
    if (engineSessionId === live.session.engineSessionId) return;
    db.query("UPDATE sessions SET engine_session_id = ?1 WHERE id = ?2").run(
      engineSessionId,
      live.session.id,
    );
    live.session = { ...live.session, engineSessionId };
  }

  /** The engine lost the session it continued: the next turn starts a new one, preamble first. */
  function forgetEngineSession(live: Live): void {
    db.query("UPDATE sessions SET engine_session_id = NULL WHERE id = ?1").run(live.session.id);
    live.session = { ...live.session, engineSessionId: null };
    live.sendPreamble = true;
  }

  async function openEngine(live: Live): Promise<EngineSession> {
    const { session } = live;
    deps.engines.validateAccount(session.engineId);
    // One driver cannot continue the other's engine session: a session keeps its driver.
    const engine = deps.engines.get(session.engineId, live.launch.driver ?? undefined);
    if (!engine) throw new Error(`The engine "${session.engineId}" no longer exists`);
    if (live.launch.driver !== engine.driver) {
      db.query("UPDATE sessions SET driver = ?1 WHERE id = ?2").run(engine.driver, session.id);
      live.launch = { ...live.launch, driver: engine.driver };
    }
    if (engine.adapter && engine.adapter.state !== "ready") {
      throw new Error(
        `${engine.adapter.message}. Download the adapter in Engine settings, then press Continue.`,
      );
    }
    if (engine.status && !engine.status.installed) {
      throw new Error(
        `${engine.label} is not available: ${engine.status.problem}. ${engine.installHint}`,
      );
    }
    const abort = new AbortController();
    live.openAbort = abort;
    let current: EngineSession | null = null;
    const extras = live.launch.extras;
    const withExtras = <T extends { args: string[]; env?: Record<string, string> }>(l: T): T => {
      const extraEnv = { ...extras.env };
      if (engine.account) {
        // Windows treats environment names case-insensitively. Account folders must win.
        const protectedKeys = new Set(Object.keys(l.env ?? {}).map((key) => key.toUpperCase()));
        for (const key of Object.keys(extraEnv)) {
          if (protectedKeys.has(key.toUpperCase())) delete extraEnv[key];
        }
      }
      return { ...l, args: [...l.args, ...extras.args], env: { ...l.env, ...extraEnv } };
    };
    const opened = await openEngineSession(
      {
        ...engine,
        launch: withExtras(engine.launch),
        exec: engine.exec && withExtras(engine.exec),
      },
      {
        signal: abort.signal,
        cwd: session.cwd,
        mcpServers: mcpServersFor(session),
        resumeId: session.engineSessionId,
        model: live.launch.model,
        mode: live.launch.engineMode,
        autonomy: live.launch.autonomy,
        bunArgs: () => bunChildArgs(deps.dataDir),
        // The setup chat may act only through its own tools (section 11).
        toolsOff: session.kind === "setup",
        handlers: {
          onEvent: (event) => onEvent(live, event, engine.revision),
          onPermission: (request, signal) => onPermission(live, request, signal),
          onSessionId: (engineSessionId) => saveEngineSessionId(live, engineSessionId),
          onExit: (problem) => {
            if (current === null || live.engine !== current) return;
            live.engine = null;
            // A running turn reports the failure through its prompt; between turns, say why
            // the next one starts a new child.
            if (!live.turn) console.error(`[sessions] engine of ${session.id} ended: ${problem}`);
          },
        },
      },
    );
    if (abort.signal.aborted) {
      await opened.session.close();
      throw new Error("The session was stopped while its engine started");
    }
    if (opened.engineSessionId !== null) saveEngineSessionId(live, opened.engineSessionId);
    if (session.launch) {
      transaction(db, () => {
        db.query(
          "UPDATE sessions SET launch_snapshot = json_set(launch_snapshot, '$.effectiveModel', ?2, '$.effectiveMode', ?3) WHERE id = ?1",
        ).run(session.id, opened.effectiveModel, opened.effectiveMode);
        // The live store accepts task metadata only with a newer lifecycle revision.
        if (session.taskId)
          db.query("UPDATE tasks SET updated_at = ? WHERE id = ?").run(Date.now(), session.taskId);
      });
      live.session = {
        ...live.session,
        launch: {
          ...session.launch,
          effectiveModel: opened.effectiveModel,
          effectiveMode: opened.effectiveMode,
        },
      };
      const task = session.taskId ? getTask(db, session.taskId) : null;
      if (task) bus.emit("task.updated", { task });
    }
    live.sendPreamble = opened.fresh;
    if (opened.choices)
      deps.engines.rememberChoices(session.engineId, opened.choices, engine.revision);
    for (const text of opened.notices) {
      addItem(session.id, live.stream.turnId, { kind: "notice", level: "warning", text });
    }
    current = opened.session;
    live.engine = current;
    return current;
  }

  function ensureEngine(live: Live): Promise<EngineSession> {
    if (live.engine?.alive) return Promise.resolve(live.engine);
    live.opening ??= openEngine(live).finally(() => {
      live.opening = null;
      live.openAbort = null;
    });
    return live.opening;
  }

  function startTurn(live: Live, entry: Queued, queuedItem: Item | null): Turn {
    if (live.idleTimer) clearTimeout(live.idleTimer);
    live.idleTimer = null;
    closeText(live);
    const turn: Turn = {
      id: newId(),
      sessionId: live.session.id,
      origin: entry.origin,
      status: "running",
      stopReason: null,
      wakeDepth: entry.wakeDepth,
      usage: null,
      startedAt: Date.now(),
      endedAt: null,
    };
    transaction(db, () => {
      insertRow(db, "turns", turnToRow(turn));
      db.query(
        "UPDATE session_prompts SET state='prepared',turn_id=?2,lead=?3 WHERE dispatch_id=?1",
      ).run(entry.dispatchId, turn.id, entry.lead ?? null);
      live.stream = emptyStream(turn.id);
      bus.emit("turn.updated", { turn });
      if (queuedItem) {
        // Later queued input moves past the preceding turn's output. The first input
        // keeps its place before notices added after the handover was accepted.
        const earlierTurn = db
          .query("SELECT 1 FROM turns WHERE session_id = ?1 AND id != ?2 LIMIT 1")
          .get(live.session.id, turn.id);
        entry.item = saveItem({
          ...queuedItem,
          turnId: turn.id,
          seq: earlierTurn ? nextSeq(live.session.id) : queuedItem.seq,
          ...(queuedItem.kind === "user_message" ? { queued: false } : {}),
        });
      } else if (entry.digest) {
        entry.item = addItem(live.session.id, turn.id, { kind: "room_digest", ...entry.digest });
      } else if (entry.shown !== null) {
        entry.item = addItem(live.session.id, turn.id, {
          kind: "user_message",
          text: entry.shown ?? entry.text,
          queued: false,
          ...(entry.origin !== "user" && { origin: entry.origin }),
        });
      }
      if (entry.item)
        db.query("UPDATE session_prompts SET item_id=?2 WHERE dispatch_id=?1").run(
          entry.dispatchId,
          entry.item.id,
        );
    });
    // An engine session can exist before its first instructions were sent.
    const restorePreamble = entry.state === "prepared";
    entry.state = "prepared";
    const running: RunningTurn = {
      turn,
      entry,
      restorePreamble,
      cancelRequested: false,
      discardRequested: false,
      interrupted: false,
      done: Promise.resolve(),
    };
    live.turn = running;
    running.done = runTurn(
      live,
      running,
      entry.lead ? `${entry.lead}\n\n${entry.text}` : entry.text,
    );
    return turn;
  }

  /** Restore frozen Agent instructions if the engine starts over after an earlier turn. */
  function retainedPreamble(live: Live, turnId: string): string | null {
    const launch = live.session.launch;
    if (launch?.agentRevision == null) return live.launch.preamble;
    const earlier = db
      .query("SELECT 1 FROM turns WHERE session_id = ?1 AND id != ?2 LIMIT 1")
      .get(live.session.id, turnId);
    if (!earlier) return live.launch.preamble;
    return (
      composeLaunchPrompt(
        {
          instructions: launch.instructions ?? "",
          skills: launch.skillsSupported ? (launch.skills ?? []) : [],
        },
        live.launch.preamble ?? "",
      ) || null
    );
  }

  /** The stored preamble with the context composed now; never stored itself. */
  async function preambleOf(live: Live, running: RunningTurn, prompt: string) {
    let context: string | null = null;
    try {
      context = (await deps.preambleContext?.(live.session, prompt)) ?? null;
    } catch (error) {
      console.error(`[sessions] the preamble context of ${live.session.id} failed:`, error);
      addItem(live.session.id, running.turn.id, {
        kind: "notice",
        level: "error",
        text: messageOf(error),
      });
    }
    const parts = [retainedPreamble(live, running.turn.id), context].filter(
      (part) => part !== null && part !== "",
    );
    return parts.length > 0 ? parts.join("\n\n") : null;
  }

  async function runTurn(live: Live, running: RunningTurn, prompt: string): Promise<void> {
    let result: { stopReason: StopReason; usage: Usage | null } | null = null;
    let failure: unknown = null;
    try {
      const text = prompt;
      const savedTexts = running.entry.texts;
      // Queued messages and recovered turns can run long after their original approval.
      const task = live.session.taskId ? getTask(db, live.session.taskId) : null;
      if (task?.worktreePath) {
        const project = getProject(db, task.projectId);
        if (!project) throw new Error("The task's project no longer exists.");
        await verifyTaskWorktree(task, project.path, live.session.cwd);
        if (running.cancelRequested) return finishTurn(live, running, null, null);
      }
      const engine = await ensureEngine(live);
      const sentText =
        savedTexts || live.session.taskId === null
          ? text
          : expandReferences(live.session.cwd, text);
      const preamble =
        !savedTexts && (live.sendPreamble || running.restorePreamble) && !running.cancelRequested
          ? await preambleOf(live, running, text)
          : null;
      if (!running.cancelRequested) {
        try {
          try {
            deps.engines.validateAccount(live.session.engineId);
            const texts = savedTexts ?? (preamble ? [preamble, sentText] : [sentText]);
            db.query(
              "UPDATE session_prompts SET state='sending',texts=?2 WHERE dispatch_id=?1",
            ).run(running.entry.dispatchId, JSON.stringify(texts));
            running.entry.state = "sending";
            running.entry.texts = texts;
            result = await engine.prompt(
              texts,
              findAtTokens(text).map((token) => token.path),
            );
          } catch (error) {
            if (!(error instanceof SessionLostError) || running.cancelRequested) throw error;
            // Once per turn: the engine already started over, so a second failure is its own.
            forgetEngineSession(live);
            addItem(live.session.id, running.turn.id, {
              kind: "notice",
              level: "warning",
              text: SESSION_LOST_NOTICE,
            });
            const again = savedTexts ? null : await preambleOf(live, running, text);
            deps.engines.validateAccount(live.session.engineId);
            const texts = savedTexts ?? (again ? [again, sentText] : [sentText]);
            running.entry.texts = texts;
            db.query("UPDATE session_prompts SET texts=?2 WHERE dispatch_id=?1").run(
              running.entry.dispatchId,
              JSON.stringify(texts),
            );
            result = await engine.prompt(
              texts,
              findAtTokens(text).map((token) => token.path),
            );
          }
        } finally {
          // Until the engine names its session (an exec engine does during its first turn)
          // it kept nothing of this turn, so the preamble goes again with the next one.
          if (live.session.engineSessionId !== null) live.sendPreamble = false;
        }
      }
    } catch (error) {
      failure = error;
    }
    try {
      finishTurn(live, running, result, failure);
    } catch (error) {
      // Only the database can fail here; free the session so the next prompt is not stuck.
      console.error(`[sessions] ending turn ${running.turn.id} failed:`, error);
      if (live.turn === running) live.turn = null;
    }
  }

  function finishTurn(
    live: Live,
    running: RunningTurn,
    result: { stopReason: StopReason; usage: Usage | null } | null,
    failure: unknown,
  ): void {
    closeText(live);
    for (const stream of live.childStreams.values()) closeText({ ...live, stream });
    const cancelled = running.cancelRequested || result?.stopReason === "cancelled";
    const status = running.interrupted
      ? "interrupted"
      : cancelled
        ? "cancelled"
        : failure
          ? "failed"
          : "completed";
    const limit =
      status === "failed"
        ? ((failure instanceof TurnFailedError ? failure.providerLimit : null) ??
          providerLimit(messageOf(failure)))
        : null;
    if (status === "failed") {
      const reason = messageOf(failure);
      addItem(live.session.id, running.turn.id, {
        kind: "notice",
        level: "error",
        text: plainFailure(reason) ?? `The turn failed: ${reason}`,
        providerLimit: limit,
      });
    }
    const stopNotice = result && STOP_NOTICES[result.stopReason];
    if (stopNotice) {
      addItem(live.session.id, running.turn.id, {
        kind: "notice",
        level: "warning",
        text: stopNotice,
      });
    }
    cancelPending(live.session.id, "release");
    const turn: Turn = {
      ...running.turn,
      status,
      stopReason: running.interrupted
        ? null
        : (result?.stopReason ?? (cancelled ? "cancelled" : null)),
      usage: result?.usage ?? (failure instanceof TurnFailedError ? failure.usage : null),
      endedAt: Date.now(),
    };
    const row = turnToRow(turn);
    const acknowledged =
      result !== null || (failure instanceof TurnFailedError && failure.acknowledged);
    const retained = !acknowledged && !running.discardRequested;
    transaction(db, () => {
      db.query(
        "UPDATE turns SET status = ?1, stop_reason = ?2, usage = ?3, ended_at = ?4 WHERE id = ?5",
      ).run(row.status, row.stop_reason, row.usage, row.ended_at, row.id);
      // A response acknowledges this dispatch. An explicit cancel also authorizes discarding it.
      if (!retained)
        db.query("DELETE FROM session_prompts WHERE dispatch_id=?1").run(running.entry.dispatchId);
      else
        db.query("UPDATE session_prompts SET held=1 WHERE dispatch_id=?1").run(
          running.entry.dispatchId,
        );
      // A provider limit holds later messages too; otherwise the queue bypasses the retry delay.
      if (limit)
        db.query("UPDATE session_prompts SET held=1 WHERE session_id=?1").run(live.session.id);
    });
    if (limit) live.held = true;
    if (retained) {
      live.queue.unshift(running.entry);
      live.held = true;
    }
    live.turn = null;
    live.stream = emptyStream(null);
    if (retained && running.entry.state === "sending") holdUncertainDispatch(live, running.entry);
    // The queue is still intact here, so `isBusy` already says whether another turn follows.
    bus.emit("turn.updated", { turn });
    runNext(live);
  }

  function runNext(live: Live): void {
    if (live.held || live.turn || live.preparing) return;
    const entry = live.queue[0];
    if (entry?.state === "sending") {
      holdUncertainDispatch(live, entry);
      return;
    }
    if (entry && deps.beforeTurn) {
      // Leave the item in the persisted queue until the landing and lazy sync finish.
      // isBusy sees it throughout; Stop holds it without waiting on the landing.
      live.preparing = Promise.resolve()
        .then(async () => {
          try {
            const lead = await deps.beforeTurn?.(
              live.session,
              live.sendPreamble || live.session.engineSessionId === null,
              entry.texts !== null,
            );
            entry.lead = lead ?? entry.lead;
          } catch (error) {
            console.error(`[sessions] preparing the turn of ${live.session.id} failed:`, error);
            addItem(live.session.id, null, {
              kind: "notice",
              level: "error",
              text: messageOf(error),
            });
          }
          live.preparing = null;
          if (!live.held && !live.turn && live.queue[0] === entry) {
            live.queue.shift();
            startTurn(live, entry, entry.item);
          }
        })
        .catch((error: unknown) => {
          // A database failure must leave the queued prompt recoverable after restart.
          live.preparing = null;
          live.held = true;
          console.error(
            `[sessions] dispatching the prepared turn of ${live.session.id} failed:`,
            error,
          );
        });
      return;
    }
    const next = !live.held && !live.turn ? live.queue.shift() : undefined;
    if (next) startTurn(live, next, next.item);
    else if (!live.turn) startIdleTimer(live);
  }

  function enqueue(live: Live, input: PromptInput): void {
    transaction(db, () => {
      closeText(live);
      const wakeDepth = input.wakeDepth ?? 0;
      if (input.digest) {
        const digest = input.digest;
        const waiting = live.queue.find(
          (q) => q.state === "queued" && q.digest?.roomId === digest.roomId,
        );
        if (waiting?.digest && waiting.item?.kind === "room_digest") {
          waiting.text = `${waiting.text}\n\n${input.text}`;
          waiting.wakeDepth = Math.max(waiting.wakeDepth, wakeDepth);
          const messageIds = [...new Set([...waiting.digest.messageIds, ...digest.messageIds])];
          waiting.digest = { roomId: digest.roomId, messageIds };
          waiting.item = saveItem({ ...waiting.item, messageIds });
          db.query("UPDATE session_prompts SET input=?2 WHERE id=?1").run(
            waiting.queueId,
            JSON.stringify(
              sessionPromptSchema.parse({
                ...input,
                text: waiting.text,
                wakeDepth: waiting.wakeDepth,
                digest: waiting.digest,
              }),
            ),
          );
          return;
        }
        const item = addItem(live.session.id, null, { kind: "room_digest", ...digest });
        queuePrompt(live, input, item);
        return;
      }
      const item =
        input.shown === null
          ? null
          : addItem(live.session.id, null, {
              kind: "user_message",
              text: input.shown ?? input.text,
              queued: true,
              ...(input.origin !== "user" && { origin: input.origin }),
            });
      queuePrompt(live, input, item);
    });
  }

  /** Persist engine input independently of its chat item, in enqueue's transaction. */
  function queuePrompt(live: Live, input: PromptInput, item: Item | null): void {
    const dispatchId = newId();
    const row = db
      .query<{ id: number }, [string, string | null, string, string]>(
        "INSERT INTO session_prompts (session_id,item_id,input,dispatch_id,held) VALUES (?1,?2,?3,?4,0) RETURNING id",
      )
      .get(
        live.session.id,
        item?.id ?? null,
        JSON.stringify(sessionPromptSchema.parse(input)),
        dispatchId,
      );
    if (!row) throw new Error("Could not queue the prompt");
    live.queue.push({
      ...input,
      queueId: row.id,
      dispatchId,
      state: "queued",
      questionId: null,
      texts: null,
      wakeDepth: input.wakeDepth ?? 0,
      digest: input.digest ?? null,
      item,
    });
  }

  /** Starts a turn with `input`, or queues it while one runs. */
  function submit(live: Live, input: PromptInput): { turnId: string } | { queued: true } {
    // A flow card's chat (engine id "") only holds notices such as the setup report: every
    // send, wake, continue and answer ends here, before a turn exists or an engine is looked for.
    if (live.session.engineId === "") {
      throw new HttpError(409, "This chat only holds notices; it has no agent to send to.");
    }
    live.held = false;
    db.query("UPDATE session_prompts SET held=0 WHERE session_id=?1").run(live.session.id);
    if (deps.beforeTurn || live.turn || live.queue.length > 0) {
      enqueue(live, input);
      runNext(live);
      return { queued: true };
    }
    queuePrompt(live, input, null);
    const entry = live.queue.shift();
    if (!entry) throw new Error("The persisted prompt is missing from its queue");
    return { turnId: startTurn(live, entry, null).id };
  }

  function holdUncertainDispatch(live: Live, entry: Queued): void {
    live.held = true;
    db.query("UPDATE session_prompts SET held=1 WHERE session_id=?1").run(live.session.id);
    const existing = entry.questionId ? getItem(db, entry.questionId) : null;
    if (existing?.kind === "question" && existing.status === "pending") {
      if (!pending.has(existing.requestId)) trackQuestion(existing, null);
      return;
    }
    const question = transaction(db, () => {
      const item = addItem(live.session.id, null, {
        kind: "question",
        requestId: newId(),
        purpose: "delivery_review",
        text: `Delivery of this message was not confirmed. It may already have started work. Resending can repeat that work.\n\n${entry.shown ?? entry.text}`,
        options: ["Resend message", "Discard message"],
        status: "pending",
        answer: null,
        agentWaiting: false,
      });
      db.query("UPDATE session_prompts SET question_id=?2 WHERE dispatch_id=?1").run(
        entry.dispatchId,
        item.id,
      );
      return item;
    });
    entry.questionId = question.id;
    trackQuestion(question, null);
  }

  /**
   * Keeps a pending question until it is answered or withdrawn. `call` is the ask_user call
   * still waiting for it, or null for a question kept from before a restart.
   */
  function trackQuestion(
    question: ItemOfKind<"question">,
    call: {
      signal: AbortSignal | undefined;
      resolve(answer: string): void;
      reject(error: Error): void;
    } | null,
  ): void {
    let item = question;
    const { requestId, sessionId } = item;
    const request: PendingRequest = {
      kind: "question",
      sessionId,
      options: [],
      waiting: call !== null,
      settle(answer, status) {
        if (!pending.has(requestId)) return;
        const dispatch = db
          .query<{ dispatchId: string }, [string]>(
            "SELECT dispatch_id AS dispatchId FROM session_prompts WHERE question_id=?1",
          )
          .get(item.id);
        if (dispatch) {
          if (status === "answered" && answer !== "Resend message" && answer !== "Discard message")
            throw new HttpError(400, "Choose Resend message or Discard message.");
          transaction(db, () => {
            if (answer === "Discard message" && status === "answered")
              db.query("DELETE FROM session_prompts WHERE dispatch_id=?1").run(dispatch.dispatchId);
            else
              db.query(
                "UPDATE session_prompts SET state=?2,held=?3,question_id=NULL WHERE dispatch_id=?1",
              ).run(
                dispatch.dispatchId,
                status === "answered" ? "queued" : "sending",
                status === "answered" ? 0 : 1,
              );
            if (status === "answered")
              db.query("UPDATE session_prompts SET held=0 WHERE session_id=?1").run(sessionId);
            item = saveItem({ ...item, status, answer }, false);
          });
          pending.delete(requestId);
          const live = load(sessionId);
          const index = live.queue.findIndex((entry) => entry.dispatchId === dispatch.dispatchId);
          const entry = live.queue[index];
          if (answer === "Discard message" && status === "answered" && index >= 0)
            live.queue.splice(index, 1);
          else if (entry) {
            entry.state = status === "answered" ? "queued" : "sending";
            entry.questionId = null;
          }
          live.held = status !== "answered";
          bus.emit("item.upsert", { item });
          if (status === "answered") runNext(live);
          return;
        }
        if (status === "answered" && answer !== null && !request.waiting) {
          // Throws for a session that no longer exists; the question then stays pending.
          submit(load(sessionId), { text: answerMessage(item.text, answer), origin: "user" });
        }
        pending.delete(requestId);
        call?.signal?.removeEventListener("abort", release);
        item = saveItem({ ...item, status, answer });
        if (status === "cancelled" || answer === null) {
          call?.reject(new Error("the question was withdrawn"));
        } else call?.resolve(answer);
      },
      release() {
        if (!pending.has(requestId) || !request.waiting) return;
        request.waiting = false;
        call?.signal?.removeEventListener("abort", release);
        item = saveItem({ ...item, agentWaiting: false });
        call?.reject(
          new Error("you stopped waiting, so the user's answer will reach you as a message"),
        );
      },
    };
    const release = () => request.release();
    call?.signal?.addEventListener("abort", release, { once: true });
    pending.set(requestId, request);
  }

  async function cancelTurn(live: Live, running: RunningTurn): Promise<void> {
    running.cancelRequested = true;
    running.discardRequested = true;
    live.openAbort?.abort();
    const engine = live.engine;
    if (engine) {
      try {
        await engine.cancel();
      } catch (error) {
        console.error(`[sessions] sending cancel to ${live.session.id} failed:`, error);
      }
    }
    cancelPending(live.session.id, "release");
    // An engine that ignores the cancel is stopped; the turn then ends cancelled.
    const timer = setTimeout(() => {
      if (live.turn !== running || live.engine !== engine) return;
      live.engine = null;
      engine?.close().catch((error: unknown) => {
        console.error(`[sessions] stopping ${live.session.id} after cancel failed:`, error);
      });
    }, cancelGraceMs);
    await running.done;
    clearTimeout(timer);
  }

  /** Stop, delete and archive withdraw the session's questions; a core shutdown keeps them. */
  async function stop(
    sessionId: string,
    questions: "release" | "withdraw" = "withdraw",
  ): Promise<void> {
    db.query("UPDATE session_prompts SET held=1 WHERE session_id=?1").run(sessionId);
    const live = lives.get(sessionId);
    if (!live) {
      // A question kept from before a restart has no engine to stop.
      cancelPending(sessionId, questions);
      return;
    }
    live.openAbort?.abort();
    if (live.idleTimer) clearTimeout(live.idleTimer);
    live.idleTimer = null;
    if (live.queue.length > 0) live.held = true;
    const running = live.turn;
    if (running) {
      running.cancelRequested = true;
      // Shutdown is not consent to discard an unacknowledged delivery.
      running.discardRequested ||= questions === "withdraw";
    }
    cancelPending(sessionId, questions);
    const engine = live.engine;
    live.engine = null;
    await engine?.close();
    await live.opening?.catch(() => {});
    await running?.done;
  }

  // ─── The service ───────────────────────────────────────────────────────────────────────

  const service: SessionManagerService = {
    recoverDispatches() {
      const ready: Session[] = [];
      const rows = db
        .query<{ sessionId: string; state: string; held: number }, []>(
          `SELECT session_id AS sessionId,state,held FROM session_prompts WHERE id IN (SELECT MIN(id) FROM session_prompts GROUP BY session_id)`,
        )
        .all();
      for (const row of rows) {
        const live = load(row.sessionId);
        // Assembly recovery may already have resumed a dependent before this boot pass.
        if (live.turn || live.preparing) continue;
        const first = live.queue[0];
        if (first?.state === "sending") holdUncertainDispatch(live, first);
        else if (row.held === 0 && !recoveryOffered.has(row.sessionId)) {
          recoveryOffered.add(row.sessionId);
          ready.push(live.session);
        }
      }
      return ready;
    },
    create(input: CreateSessionInput): Session {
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
      insertRow(db, "sessions", {
        ...sessionToRow(session, randomHex()),
        launch_extras: JSON.stringify(input.extras ?? launchExtras(input.agentId ?? null)),
        model: input.model,
        engine_mode: input.engineMode,
        autonomy: input.autonomy,
        role: input.role,
        preamble: input.preamble,
        agent_id: input.agentId ?? null,
        driver: deps.engines.get(input.engineId)?.driver ?? null,
      });
      return session;
    },

    async prompt(sessionId, input) {
      return submit(load(sessionId), input);
    },

    async cancel(sessionId) {
      const live = lives.get(sessionId);
      if (live?.turn) await cancelTurn(live, live.turn);
    },

    answerPermission(requestId, optionId, consent) {
      const request = pendingRequest("permission", requestId);
      request.validateConsent?.(consent);
      if (optionId === null) {
        // Rejecting answers with the engine's own reject option; without one, "cancelled".
        const reject =
          request.options.find((o) => o.kind === "reject_once") ??
          request.options.find((o) => o.kind === "reject_always");
        request.settle(reject?.id ?? null, "answered");
        return;
      }
      if (!request.options.some((o) => o.id === optionId)) {
        throw new HttpError(400, `"${optionId}" is not one of this permission's options`);
      }
      request.settle(optionId, "answered");
    },

    answerQuestion(requestId, answer) {
      pendingRequest("question", requestId).settle(answer, "answered");
    },

    async askUser(sessionId, input, signal) {
      if (signal?.aborted) throw new Error("you stopped waiting before the question was asked");
      const live = load(sessionId);
      closeText(live);
      const item: ItemOfKind<"question"> = addItem(sessionId, live.stream.turnId, {
        kind: "question",
        requestId: newId(),
        text: input.text,
        options: input.options,
        status: "pending",
        answer: null,
        agentWaiting: true,
      });
      return new Promise((resolve, reject) => trackQuestion(item, { signal, resolve, reject }));
    },

    release(sessionId) {
      const live = load(sessionId);
      if (!live.held || live.queue.length === 0) return false;
      live.held = false;
      db.query("UPDATE session_prompts SET held=0 WHERE session_id=?1").run(sessionId);
      runNext(live);
      return true;
    },

    isBusy(sessionId) {
      if ([...pending.values()].some((request) => request.sessionId === sessionId)) return true;
      const live = lives.get(sessionId);
      return live !== undefined && (live.turn !== null || (live.queue.length > 0 && !live.held));
    },

    stop,

    async stopAll() {
      // A core shutdown is not the user's Stop action. Persist the distinction before
      // releasing permission callbacks, which can otherwise finish a turn synchronously.
      for (const live of lives.values()) {
        if (live.turn) live.turn.interrupted = true;
      }
      await Promise.all([...lives.keys()].map((id) => stop(id, "release")));
    },

    addNotice(sessionId, input) {
      const live = load(sessionId);
      closeText(live);
      return addItem(sessionId, null, { kind: "notice", level: input.level, text: input.text });
    },

    addProposal(sessionId, fields) {
      const live = load(sessionId);
      // The card follows whatever the agent wrote before calling the tool.
      closeText(live);
      return addItem(sessionId, live.stream.turnId, { kind: "proposal", revision: 0, ...fields });
    },

    updateProposal(itemId, patch) {
      const item = getItem(db, itemId);
      if (item?.kind !== "proposal") throw new HttpError(404, "No such plan.");
      return saveItem({
        ...item,
        ...patch,
        revision: requireRevision(item.revision, item.revision),
      });
    },

    queuedTexts(sessionId) {
      return load(sessionId).queue.map((queued) => queued.text);
    },

    takeQueued(sessionId) {
      const live = load(sessionId);
      const taken = live.queue.splice(0);
      live.held = false;
      transaction(db, () => {
        for (const { item, queueId, questionId } of taken) {
          const question = questionId ? getItem(db, questionId) : null;
          if (question?.kind === "question" && question.status === "pending") {
            pending.delete(question.requestId);
            saveItem({ ...question, status: "cancelled" });
          }
          db.query("DELETE FROM session_prompts WHERE id=?1").run(queueId);
          if (item?.kind === "user_message") saveItem({ ...item, queued: false });
        }
      });
      return taken.map((queued) => queued.text);
    },

    pageItems(sessionId, page): ItemsPage {
      const result = listItems(db, sessionId, page);
      const live = lives.get(sessionId);
      if (!live) return result;
      const openItems = [live.stream, ...live.childStreams.values()].flatMap((stream) =>
        stream.open ? [stream.open.item] : [],
      );
      return {
        ...result,
        items: result.items.map((item) => openItems.find((open) => open.id === item.id) ?? item),
      };
    },
  };
  // The engine calls of requests left pending died with the previous core. Nobody would act
  // on a permission answer, so the request is cancelled; a question's answer goes to the
  // session as a message.
  for (const permission of listPendingRequests(db, "permission")) {
    saveItem({ ...permission, status: "cancelled", selectedOptionId: null });
    addItem(permission.sessionId, null, {
      kind: "notice",
      level: "warning",
      text: PERMISSION_RESTART_NOTE,
    });
  }
  for (const question of listPendingRequests(db, "question")) {
    trackQuestion(
      question.agentWaiting ? saveItem({ ...question, agentWaiting: false }) : question,
      null,
    );
  }
  return service;
}

/** `POST /api/permissions/:id/answer` and `POST /api/questions/:id/answer`. */
export function sessionRoutes(deps: { sessions: SessionManager }): RouteModule {
  return [
    {
      method: "POST",
      path: "/api/permissions/:id/answer",
      async handler({ req, params }) {
        const body = await readBody(req, permissionAnswerSchema);
        deps.sessions.answerPermission(params.id ?? "", body.optionId, body);
        return json(OK);
      },
    },
    {
      method: "POST",
      path: "/api/questions/:id/answer",
      async handler({ req, params }) {
        const body = await readBody(req, questionAnswerSchema);
        deps.sessions.answerQuestion(params.id ?? "", body.answer);
        return json(OK);
      },
    },
  ];
}
