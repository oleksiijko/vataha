import type { LaunchExtras } from "@shared/config";
import type {
  Autonomy,
  ITEM_BASE_KEYS,
  Item,
  ItemOfKind,
  ItemsPage,
  LaunchSnapshot,
  ProposalItem,
  Session,
  SessionKind,
  TurnOrigin,
} from "@shared/contracts";

/**
 * An MCP server handed to the engine when its session is created. `http` servers go to
 * engines that advertise HTTP MCP support as they are; other engines get them through the
 * stdio shim `vataha mcp-shim <url>` (headers, if any, in `VATAHA_MCP_HEADERS` as JSON).
 */
export type McpServerSpec =
  | { name: string; transport: "http"; url: string; headers?: Record<string, string> }
  | {
      name: string;
      transport: "stdio";
      command: string;
      args: string[];
      env?: Record<string, string>;
    };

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
  /** The agent the session runs, for permission rules; null or omitted when there is none. */
  agentId?: string | null;
  launch?: Omit<LaunchSnapshot, "sessionId">;
  /** Private values captured with an approved start. */
  extras?: LaunchExtras;
}

/** A permission request as a permission policy sees it. */
export interface PermissionPolicyRequest {
  kind: ItemOfKind<"tool_call">["toolKind"];
  title: string;
  /**
   * The tool's name, for rules to match: the engine's own when it gives one (Claude Code's
   * `mcp__crew__propose_setup`, from `_meta.claudeCode.toolName`), otherwise the title.
   */
  name: string;
  /** The command the tool runs, as the engine gave it (text or argv); null when it gave none. */
  command: string | string[] | null;
  /** Files the tool call touches. */
  paths: string[];
}

/**
 * Consulted before a permission request reaches the user (section 19). "allow" and "deny"
 * are answered by the session manager with the engine's allow-once / reject-once option and
 * recorded as a notice; "ask" goes on as usual (autonomy `free` allows, otherwise the user
 * is asked). The default policy always answers "ask".
 */
export interface PermissionPolicy {
  decide(input: {
    sessionId: string;
    taskId: string | null;
    agentId: string | null;
    request: PermissionPolicyRequest;
  }): "allow" | "deny" | "ask";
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
  /**
   * What the chat shows when it differs from what the engine gets: the user's message in
   * place of `text`, or null for no message at all. Only for a prompt that starts a turn.
   */
  shown?: string | null;
}

/**
 * Owns engine sessions: one engine child per session, one turn at a time, a FIFO queue,
 * item persistence and the bus events `item.upsert`, `item.delta` and `turn.updated`.
 *
 * Events are the contract with the task service, which derives task status from them:
 * - a turn starts → `turn.updated` with status `running`;
 * - a permission request or question waits → `item.upsert` with status `pending`;
 * - a turn ends → `turn.updated` with its final status. At that moment `isBusy` already
 *   says whether a queued prompt follows or a question still waits for the user, so
 *   "completed and not busy" means the agent stopped.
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
  /**
   * Answers a pending question item. Throws when the request is unknown or answered. The
   * answer to a question the engine stopped waiting for goes to the session as a message,
   * `Answer to your question "<question>": <answer>`: it starts a turn, or is queued while
   * one runs.
   */
  answerQuestion(requestId: string, answer: string): void;
  /**
   * Adds a pending `question` item to the session and resolves with the user's answer
   * (the `ask_user` MCP tool). When `signal` aborts (the engine gave up on the call) or the
   * turn ends, the call rejects but the question stays pending with `agentWaiting: false`,
   * and its answer goes to the session as a message. Only `stop` (Stop, delete, archive)
   * withdraws a question.
   */
  askUser(
    sessionId: string,
    input: { text: string; options: string[] },
    signal?: AbortSignal,
  ): Promise<string>;
  /**
   * True while a turn runs, prompts are queued (prompts held by `stop` do not count) or a
   * permission request or question waits for the user, also a question the engine stopped
   * waiting for.
   */
  isBusy(sessionId: string): boolean;
  /**
   * Stops the engine child and cancels pending requests, questions included; history stays.
   * A running turn ends `cancelled`; queued prompts are held and sent first when the next
   * prompt arrives.
   */
  stop(sessionId: string): Promise<void>;
  /**
   * Sends the prompts held by `stop` without a new prompt. Returns false when none are
   * held. (Section 19: a task past its token budget continues this way.)
   */
  release(sessionId: string): boolean;
  /** Stops every child and keeps pending questions for the next start; called once at shutdown. */
  stopAll(): Promise<void>;
  /** The texts of the prompts the session still holds or queues, oldest first. */
  queuedTexts(sessionId: string): string[];
  /**
   * Takes the prompts the session still holds or queues, oldest first, once another session
   * has sent them: their items stay where they are and read as sent.
   */
  takeQueued(sessionId: string): string[];
  /** Appends a `notice` item outside any turn (setup-command output, check results). Throws for an unknown session. */
  addNotice(sessionId: string, input: { level: "info" | "warning" | "error"; text: string }): Item;
  /** Adds a `proposal` item (a plan card) to the running turn, or outside any turn. Throws for an unknown session. */
  addProposal(sessionId: string, fields: ProposalFields): ProposalItem;
  /** Changes a proposal item; throws 404 for an unknown one. */
  updateProposal(itemId: string, patch: Partial<ProposalFields>): ProposalItem;
}

/** A proposal item without the fields every item has. */
export type ProposalFields = Omit<ProposalItem, (typeof ITEM_BASE_KEYS)[number] | "kind">;

/** A page of a session's items, as `rows.ts` `listItems` returns it minus the database. */
export type ItemPager = (
  sessionId: string,
  page: { before?: number | undefined; limit: number },
) => ItemsPage;
