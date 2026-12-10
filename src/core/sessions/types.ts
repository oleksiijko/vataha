import type { Autonomy, Session, SessionKind, TurnOrigin } from "@shared/contracts";

export interface CreateSessionInput {
  kind: SessionKind;
  /** null for the setup chat. */
  taskId: string | null;
  engineId: string;
  /** Working directory handed to the engine (the worktree, the project folder, or the setup folder). */
  cwd: string;
  model: string | null;
  engineMode: string | null;
  autonomy: Autonomy;
  /** Which built-in MCP tools the session gets (section 8). */
  role: "crew" | "setup";
  /** Sent ahead of the first prompt and never shown as an item; null for none. */
  preamble: string | null;
}

export interface PromptInput {
  text: string;
  origin: TurnOrigin;
  /** Wake depth of the turn (section 9); 0 when omitted. */
  wakeDepth?: number;
  /**
   * Set for wake prompts: the chat shows one `room_digest` item instead of a
   * `user_message`. Queued wake prompts are merged into one — texts joined, message ids
   * combined, the highest depth kept.
   */
  digest?: { roomId: string; messageIds: number[] };
}

/**
 * Owns engine sessions: one engine child per session, one turn at a time, a FIFO queue,
 * item persistence and the bus events `item.upsert`, `item.delta` and `turn.updated`.
 *
 * Events are the contract with the task service, which derives task status from them:
 * - a turn starts → `turn.updated` with status `running`;
 * - a permission request or question waits → `item.upsert` with status `pending`;
 * - a turn ends → `turn.updated` with its final status. At that moment `isBusy` already
 *   says whether a queued prompt follows, so "completed and not busy" means the agent stopped.
 *
 * The session row is written by `create`; the engine child starts on the first prompt and
 * stops after SESSION_IDLE_STOP_MS without a turn.
 */
export interface SessionManager {
  create(input: CreateSessionInput): Session;
  /** Starts a turn, or queues the prompt (shown as a queued user message) while one runs. */
  prompt(sessionId: string, input: PromptInput): Promise<{ turnId: string } | { queued: true }>;
  /** Cancels the running turn; queued prompts stay queued. */
  cancel(sessionId: string): Promise<void>;
  /** Answers a pending permission item; null rejects. Throws when the request is unknown or answered. */
  answerPermission(requestId: string, optionId: string | null): void;
  /** Answers a pending question item. Throws when the request is unknown or answered. */
  answerQuestion(requestId: string, answer: string): void;
  /**
   * Adds a pending `question` item to the session and resolves with the user's answer
   * (the `ask_user` MCP tool). Rejects when the session stops or the question is cancelled.
   */
  askUser(sessionId: string, input: { text: string; options: string[] }): Promise<string>;
  /** True while a turn runs or prompts are queued. */
  isBusy(sessionId: string): boolean;
  /** Stops the engine child and cancels pending requests; history stays. */
  stop(sessionId: string): Promise<void>;
  /** Stops every child; called once when the core shuts down. */
  stopAll(): Promise<void>;
}
