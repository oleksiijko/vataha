// The one definition of every shape that crosses a boundary: HTTP bodies, WebSocket
// frames, MCP tool input, and the JSON columns of the database.
//
// Entity schemas (read side) are lenient about lengths so that lowering a cap never makes
// stored data unreadable. Request schemas (write side) trim and enforce the caps in limits.ts.

import { z } from "zod";
import { findHiddenChar, type HiddenCharKind, hiddenCharMessage } from "./hidden-chars";
import { ID_PATTERN } from "./ids";
import * as L from "./limits";

// ─── Building blocks ─────────────────────────────────────────────────────────────────────

export const idSchema = z.string().regex(ID_PATTERN, "Not a valid id");
/** Milliseconds since the Unix epoch. */
export const timestampSchema = z.number().int().nonnegative();
const count = z.number().int().nonnegative();

/** Engine ids: built-in ("claude-code") or user-chosen for custom engines. */
export const engineIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "Use lowercase letters, digits and dashes");

/** Refuses characters that make the field read differently from what it is (hidden-chars.ts). */
const visibleAs = (kind: HiddenCharKind) => (text: string, ctx: z.RefinementCtx) => {
  const hit = findHiddenChar(text, kind);
  if (hit) ctx.addIssue({ code: "custom", message: hiddenCharMessage(hit) });
};

const nameInput = z
  .string()
  .trim()
  .min(1, "Required")
  .max(L.NAME_MAX)
  .superRefine(visibleAs("line"));
const titleInput = z
  .string()
  .trim()
  .min(1, "Required")
  .max(L.TITLE_MAX)
  .superRefine(visibleAs("line"));
const promptInput = z
  .string()
  .trim()
  .min(1, "Required")
  .max(L.PROMPT_MAX)
  .superRefine(visibleAs("text"));
/** One line on every platform: `cmd /c` runs only the first line of a longer one. */
const commandInput = z
  .string()
  .trim()
  .min(1)
  .max(L.COMMAND_MAX)
  .refine((c) => !/[\r\n\u0085\u2028\u2029]/.test(c), { message: "Use one line", abort: true })
  .superRefine(visibleAs("command"));
/**
 * Absolute on macOS, Linux or Windows ("/…", "C:\…", "\\server\…"), or under the home folder
 * ("~/…"). The projects service expands "~" and then applies `path.isAbsolute` of the
 * platform the core runs on.
 */
const pathInput = z
  .string()
  .trim()
  .min(1)
  .max(L.PATH_MAX)
  .refine((p) => /^(?:[\\/]|[A-Za-z]:[\\/]|~[\\/])/.test(p), "Use an absolute path")
  // The user's own folder: a name with an emoji or a Persian word is ordinary.
  .superRefine(visibleAs("line"));
/** A git ref; a leading "-" would be read by git as an option. */
const gitRefInput = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^-\s]\S*$/, "Not a valid git ref")
  .superRefine(visibleAs("command"));
const handleInput = z
  .string()
  .trim()
  .regex(/^[\p{L}\p{N}_-]{1,40}$/u, "Use letters, digits, dashes or underscores");

const hasAnyField = (value: object) => Object.values(value).some((v) => v !== undefined);
const NOTHING_TO_UPDATE = "Nothing to update";

/** Ids of flow blocks and edges come from the canvas, not from newId(). */
const canvasIdSchema = z.string().min(1).max(64);

// ─── Projects ────────────────────────────────────────────────────────────────────────────

export const projectSchema = z.object({
  id: idSchema,
  name: z.string(),
  path: z.string(),
  setupCommand: z.string().nullable(),
  checkCommand: z.string().nullable(),
  createdAt: timestampSchema,
});
export type Project = z.infer<typeof projectSchema>;

// ─── Agents ──────────────────────────────────────────────────────────────────────────────

export const autonomySchema = z.enum(["ask", "free"]);
export type Autonomy = z.infer<typeof autonomySchema>;

/** The eight identity hues of docs/DESIGN.md; the design system maps each to a token. */
export const agentColorSchema = z.enum([
  "red",
  "orange",
  "amber",
  "green",
  "teal",
  "blue",
  "violet",
  "pink",
]);
export type AgentColor = z.infer<typeof agentColorSchema>;

export const agentSchema = z.object({
  id: idSchema,
  name: z.string(),
  engineId: z.string(),
  /** null when the engine reports no models; the picker is hidden then. */
  model: z.string().nullable(),
  engineMode: z.string().nullable(),
  autonomy: autonomySchema,
  instructions: z.string(),
  color: agentColorSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Agent = z.infer<typeof agentSchema>;

// ─── Usage ───────────────────────────────────────────────────────────────────────────────

/** Token usage as an engine reports it for a turn (ACP `Usage`, without `_meta`). */
export const usageSchema = z.object({
  inputTokens: count,
  outputTokens: count,
  totalTokens: count,
  thoughtTokens: count.optional(),
  cachedReadTokens: count.optional(),
  cachedWriteTokens: count.optional(),
});
export type Usage = z.infer<typeof usageSchema>;

// ─── Tasks ───────────────────────────────────────────────────────────────────────────────

export const taskKindSchema = z.enum(["single", "flow"]);
export type TaskKind = z.infer<typeof taskKindSchema>;

export const taskStatusSchema = z.enum(["todo", "working", "needs_you", "review", "done"]);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

export const isolationSchema = z.enum(["worktree", "none"]);
export type Isolation = z.infer<typeof isolationSchema>;

export const attentionSchema = z.object({
  kind: z.enum(["permission", "question", "failed", "interrupted", "room_paused", "gate"]),
  detail: z.string(),
});
export type Attention = z.infer<typeof attentionSchema>;

/** Result of the project's check gate; null when the project has no check command. */
export const checksSchema = z.object({
  status: z.enum(["passed", "failed"]),
  summary: z.string().optional(),
  rounds: count,
});
export type Checks = z.infer<typeof checksSchema>;

const taskEventBase = z.object({
  id: z.number().int().positive(),
  taskId: idSchema,
  createdAt: timestampSchema,
});

/** Task history (for the Advisor), appended in the same transaction as the change it records. */
export const taskEventSchema = z.discriminatedUnion("kind", [
  taskEventBase.extend({
    kind: z.literal("status"),
    /** `from` is null on creation; `attention` is the attention kind when `to` is needs_you. */
    data: z.object({
      from: taskStatusSchema.nullable(),
      to: taskStatusSchema,
      attention: attentionSchema.shape.kind.nullable(),
    }),
  }),
  taskEventBase.extend({
    kind: z.literal("check"),
    /** `round` counts the fix rounds sent before this check ran: 0 for the first check. */
    data: z.object({ round: count, passed: z.boolean(), durationMs: count }),
  }),
]);
export type TaskEvent = z.infer<typeof taskEventSchema>;

export const taskSchema = z.object({
  id: idSchema,
  kind: taskKindSchema,
  parentTaskId: idSchema.nullable(),
  projectId: idSchema,
  /** null for flow cards, and when the agent was deleted. */
  agentId: idSchema.nullable(),
  title: z.string(),
  prompt: z.string(),
  status: taskStatusSchema,
  attention: attentionSchema.nullable(),
  activity: z.string().nullable(),
  checks: checksSchema.nullable(),
  /** Order within a board column; fractional so a card can be dropped between two others. */
  position: z.number(),
  isolation: isolationSchema,
  baseRef: z.string().nullable(),
  baseSha: z.string().nullable(),
  branch: z.string().nullable(),
  worktreePath: z.string().nullable(),
  roomId: idSchema.nullable(),
  flowBlockId: z.string().nullable(),
  /** Summed over every turn of the task's sessions; null when the engine reports none. Not a column. */
  usage: usageSchema.nullable(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  archivedAt: timestampSchema.nullable(),
});
export type Task = z.infer<typeof taskSchema>;

// ─── Sessions and turns ──────────────────────────────────────────────────────────────────

export const sessionKindSchema = z.enum(["task", "setup"]);
export type SessionKind = z.infer<typeof sessionKindSchema>;

/** A session as the API shows it. Its MCP key is a secret and never leaves the core. */
export const sessionSchema = z.object({
  id: idSchema,
  kind: sessionKindSchema,
  taskId: idSchema.nullable(),
  engineId: z.string(),
  engineSessionId: z.string().nullable(),
  cwd: z.string(),
  createdAt: timestampSchema,
});
export type Session = z.infer<typeof sessionSchema>;

/** `outcome`: the setup chat telling its agent how a plan it proposed was answered. */
export const turnOriginSchema = z.enum(["user", "wake", "flow", "reminder", "check", "outcome"]);
export type TurnOrigin = z.infer<typeof turnOriginSchema>;

export const turnStatusSchema = z.enum([
  "running",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
export type TurnStatus = z.infer<typeof turnStatusSchema>;

/** ACP `StopReason`. */
export const stopReasonSchema = z.enum([
  "end_turn",
  "max_tokens",
  "max_turn_requests",
  "refusal",
  "cancelled",
]);
export type StopReason = z.infer<typeof stopReasonSchema>;

export const turnSchema = z.object({
  id: idSchema,
  sessionId: idSchema,
  origin: turnOriginSchema,
  status: turnStatusSchema,
  stopReason: stopReasonSchema.nullable(),
  wakeDepth: count,
  usage: usageSchema.nullable(),
  startedAt: timestampSchema,
  endedAt: timestampSchema.nullable(),
});
export type Turn = z.infer<typeof turnSchema>;

// ─── Items ───────────────────────────────────────────────────────────────────────────────
// Content shapes mirror the ACP SDK's ContentBlock and ToolCallContent (without `_meta`
// and `annotations`), so an engine payload parses straight into an item.

export const contentBlockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({
    type: z.literal("image"),
    data: z.string(),
    mimeType: z.string(),
    uri: z.string().nullish(),
  }),
  z.object({ type: z.literal("audio"), data: z.string(), mimeType: z.string() }),
  z.object({
    type: z.literal("resource_link"),
    uri: z.string(),
    name: z.string(),
    title: z.string().nullish(),
    description: z.string().nullish(),
    mimeType: z.string().nullish(),
    size: z.number().nullish(),
  }),
  z.object({
    type: z.literal("resource"),
    resource: z.union([
      z.object({ uri: z.string(), mimeType: z.string().nullish(), text: z.string() }),
      z.object({ uri: z.string(), mimeType: z.string().nullish(), blob: z.string() }),
    ]),
  }),
]);
export type ContentBlock = z.infer<typeof contentBlockSchema>;

export const toolContentSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("content"), content: contentBlockSchema }),
  z.object({
    type: z.literal("diff"),
    path: z.string(),
    oldText: z.string().nullish(),
    newText: z.string(),
  }),
  z.object({ type: z.literal("terminal"), terminalId: z.string() }),
  z.object({ type: z.literal("session"), sessionId: z.string() }),
]);
export type ToolContent = z.infer<typeof toolContentSchema>;

export const toolKindSchema = z.enum([
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
]);
export const toolCallStatusSchema = z.enum(["pending", "in_progress", "completed", "failed"]);
export const planEntryStatusSchema = z.enum(["pending", "in_progress", "completed"]);
export const permissionOptionKindSchema = z.enum([
  "allow_once",
  "allow_always",
  "reject_once",
  "reject_always",
]);
export const requestStatusSchema = z.enum(["pending", "answered", "cancelled"]);

// ─── Setup proposals (the propose_setup tool, section 8) ─────────────────────────────────

/** A local name an operation gives its result, so later operations can point at it. */
export const setupRefSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,31}$/, "Use a short lowercase ref");
/**
 * Either the ref of an earlier operation in the same proposal or the id of an existing
 * object. A matching earlier ref wins.
 */
const refOrId = z.string().min(1).max(64).superRefine(visibleAs("command"));

const agentFields = {
  name: nameInput,
  engineId: engineIdSchema,
  model: z.string().trim().min(1).max(200).superRefine(visibleAs("command")).nullable(),
  engineMode: z.string().trim().min(1).max(200).superRefine(visibleAs("command")).nullable(),
  autonomy: autonomySchema,
  instructions: z.string().trim().max(L.INSTRUCTIONS_MAX).superRefine(visibleAs("text")),
  color: agentColorSchema,
};

const flowEdgeSchema = z.object({
  id: canvasIdSchema,
  from: canvasIdSchema,
  to: canvasIdSchema,
  label: z.string().optional(),
});

const blockBase = {
  id: canvasIdSchema,
  name: z.string(),
  position: z.object({ x: z.number(), y: z.number() }),
};
export const blockAccessSchema = z.enum(["write", "read"]);
export type BlockAccess = z.infer<typeof blockAccessSchema>;

export const blockSchema = z.discriminatedUnion("type", [
  z.object({
    ...blockBase,
    type: z.literal("agent"),
    /** An agent id; inside a setup proposal it may also be a ref. */
    agentId: refOrId,
    instructions: z.string(),
    access: blockAccessSchema,
  }),
  z.object({
    ...blockBase,
    type: z.literal("team"),
    instructions: z.string(),
    members: z.array(z.object({ agentId: refOrId, role: z.string(), access: blockAccessSchema })),
  }),
  z.object({ ...blockBase, type: z.literal("gate"), prompt: z.string() }),
]);
export type Block = z.infer<typeof blockSchema>;

export const flowGraphSchema = z.object({
  blocks: z.array(blockSchema),
  edges: z.array(flowEdgeSchema),
  /** "" only while the graph has no blocks. */
  startBlockId: z.string(),
  maxSteps: z.number().int().min(1),
});
export type FlowGraph = z.infer<typeof flowGraphSchema>;
export type FlowEdge = z.infer<typeof flowEdgeSchema>;

/** A graph as the API accepts it: caps, team rules and references between blocks checked. */
export const flowGraphInputSchema = z
  .object({
    blocks: z.array(blockSchema).max(L.FLOW_MAX_BLOCKS),
    edges: z.array(
      flowEdgeSchema.extend({ label: z.string().trim().max(L.EDGE_LABEL_MAX).optional() }),
    ),
    startBlockId: z.string(),
    maxSteps: z.number().int().min(1).max(L.FLOW_MAX_STEPS_LIMIT).default(L.FLOW_DEFAULT_MAX_STEPS),
  })
  .superRefine((graph, ctx) => {
    const ids = new Set<string>();
    for (const block of graph.blocks) {
      if (ids.has(block.id))
        ctx.addIssue({ code: "custom", message: `Duplicate block id "${block.id}"` });
      ids.add(block.id);
      if (block.name.trim() === "" || block.name.length > L.NAME_MAX) {
        ctx.addIssue({
          code: "custom",
          message: `Block "${block.id}" needs a name of at most ${L.NAME_MAX} characters`,
        });
      }
      if (block.type === "team") {
        const size = block.members.length;
        if (size < L.TEAM_MIN_MEMBERS || size > L.TEAM_MAX_MEMBERS) {
          ctx.addIssue({
            code: "custom",
            message: `Team "${block.name}" needs ${L.TEAM_MIN_MEMBERS}–${L.TEAM_MAX_MEMBERS} members`,
          });
        }
        if (block.members.filter((m) => m.access === "write").length > 1) {
          ctx.addIssue({
            code: "custom",
            message: `Team "${block.name}" can have only one writer`,
          });
        }
      }
    }
    for (const edge of graph.edges) {
      if (!ids.has(edge.from) || !ids.has(edge.to)) {
        ctx.addIssue({ code: "custom", message: `Edge "${edge.id}" points at a missing block` });
      }
    }
    const startValid =
      graph.blocks.length === 0 ? graph.startBlockId === "" : ids.has(graph.startBlockId);
    if (!startValid) ctx.addIssue({ code: "custom", message: "The start block does not exist" });
  });

/** Names of environment variables or headers a connection needs; the user fills in the values. */
const secretNamesInput = z
  .array(z.string().trim().min(1).max(200).superRefine(visibleAs("command")))
  .max(50)
  .default([]);

export const setupOperationSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add_project"),
    ref: setupRefSchema,
    path: pathInput,
    name: nameInput.optional(),
    setupCommand: commandInput.optional(),
    checkCommand: commandInput.optional(),
  }),
  z
    .object({
      op: z.literal("set_project_commands"),
      ref: setupRefSchema,
      project: refOrId,
      /** null removes the command. */
      setupCommand: commandInput.nullable().optional(),
      checkCommand: commandInput.nullable().optional(),
    })
    .refine(
      (op) => op.setupCommand !== undefined || op.checkCommand !== undefined,
      "Set setupCommand, checkCommand or both",
    ),
  z.object({
    op: z.literal("create_agent"),
    ref: setupRefSchema,
    name: agentFields.name,
    engineId: agentFields.engineId,
    model: agentFields.model.optional(),
    engineMode: agentFields.engineMode.optional(),
    autonomy: agentFields.autonomy.optional(),
    instructions: agentFields.instructions.optional(),
    color: agentFields.color.optional(),
  }),
  z.object({
    op: z.literal("create_task"),
    ref: setupRefSchema,
    project: refOrId,
    agent: refOrId.optional(),
    prompt: promptInput,
    title: titleInput.optional(),
    isolation: isolationSchema.optional(),
    baseRef: gitRefInput.optional(),
    start: z.boolean().default(false),
  }),
  z
    .object({
      op: z.literal("create_flow"),
      ref: setupRefSchema,
      name: nameInput,
      /** A whole graph; block agents may be refs. Give this or `template`. */
      graph: flowGraphInputSchema.optional(),
      /** A flow template id, with an agent (ref or id) for each of the template's roles. */
      template: z.string().trim().min(1).max(64).superRefine(visibleAs("command")).optional(),
      roles: z
        .record(z.string().trim().min(1).max(64).superRefine(visibleAs("command")), refOrId)
        .optional(),
    })
    .refine(
      (op) => (op.graph === undefined) !== (op.template === undefined),
      "Give either graph or template",
    ),
  z.object({
    op: z.literal("create_room"),
    ref: setupRefSchema,
    name: nameInput,
    tasks: z.array(refOrId).max(20),
  }),
  /** Created disabled when it needs values: secrets never pass through the setup chat. */
  z.object({
    op: z.literal("add_connection"),
    ref: setupRefSchema,
    name: nameInput,
    connection: z.discriminatedUnion("transport", [
      z.object({
        transport: z.literal("stdio"),
        command: commandInput,
        args: z
          .array(z.string().max(L.COMMAND_MAX).superRefine(visibleAs("command")))
          .max(50)
          .default([]),
        envKeys: secretNamesInput,
      }),
      z.object({
        transport: z.literal("http"),
        url: z.url({ protocol: /^https?$/ }).superRefine(visibleAs("command")),
        headerNames: secretNamesInput,
      }),
    ]),
  }),
]);
export type SetupOperation = z.infer<typeof setupOperationSchema>;
export type SetupOperationKind = SetupOperation["op"];

/** Refs name items within one plan, so two items may not share one. */
function uniqueRefs(items: readonly SetupOperation[], ctx: z.RefinementCtx): void {
  const refs = new Set<string>();
  for (const item of items) {
    if (refs.has(item.ref))
      ctx.addIssue({ code: "custom", message: `Duplicate ref "${item.ref}"` });
    refs.add(item.ref);
  }
}

/** A plan that splits a task, or a goal typed in the setup chat, into smaller tasks (section 11). */
export const breakDownSchema = z.object({
  /** The task in To do being split; null for a goal typed in the chat. */
  taskId: idSchema.nullable().default(null),
  /** Create the parts as one linear flow instead of separate tasks. The user can change it. */
  runInOrder: z.boolean().default(false),
});
export type BreakDown = z.infer<typeof breakDownSchema>;

const setupItemsInput = z.array(setupOperationSchema).min(1).max(30);

/** Input of the `propose_setup` MCP tool. */
export const proposeSetupInputSchema = z
  .object({
    summary: z
      .string()
      .trim()
      .min(1)
      .max(2_000)
      .describe("One or two sentences for the user: what the plan sets up and why."),
    items: setupItemsInput.describe(
      "The operations in the order they run. Each has a short lowercase ref; a later item points at an earlier one by its ref, or at an existing object by its id.",
    ),
    breakDown: breakDownSchema
      .optional()
      .describe(
        "Set only when splitting a task or a goal into smaller tasks: then every item is a create_task without start.",
      ),
  })
  .superRefine((input, ctx) => uniqueRefs(input.items, ctx));
export type ProposeSetupInput = z.infer<typeof proposeSetupInputSchema>;

/** What a result's `id` names, so the plan card can link to it. */
export const setupTargetSchema = z.enum(["project", "agent", "task", "flow", "room", "connection"]);
export type SetupTarget = z.infer<typeof setupTargetSchema>;

export const setupResultSchema = z.object({
  ref: z.string(),
  op: z.string(),
  /** "updated" for set_project_commands; "skipped" for items after a failed one. */
  status: z.enum(["created", "updated", "failed", "skipped"]),
  /** Id of the created or updated object (for a part of a run-in-order break down, the flow). */
  id: z.string().nullable(),
  target: setupTargetSchema.nullable(),
  /** Why the item failed, or what went wrong after it was created (a task that did not start). */
  error: z.string().nullable(),
});
export type SetupResult = z.infer<typeof setupResultSchema>;

export const proposalStatusSchema = z.enum([
  "pending",
  "applying",
  /** Every item was created. */
  "applied",
  /** Applying stopped at a failed item; the items before it exist. */
  "failed",
  "dismissed",
  /** Replaced by a newer plan, or the chat was reset. */
  "cancelled",
  /** The app stopped while it was applied; `results` holds the items done before that. */
  "interrupted",
]);
export type ProposalStatus = z.infer<typeof proposalStatusSchema>;

// ─── Item union ──────────────────────────────────────────────────────────────────────────

const itemBase = z.object({
  id: idSchema,
  sessionId: idSchema,
  /** null for items written outside a turn, such as setup-command output. */
  turnId: idSchema.nullable(),
  seq: count,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

/** A propose_setup call, shown as a plan card; answered through the proposals route. */
export const proposalItemSchema = itemBase.extend({
  kind: z.literal("proposal"),
  proposalId: idSchema,
  summary: z.string(),
  /** As proposed; once applied, as the user edited them. */
  items: z.array(setupOperationSchema),
  status: proposalStatusSchema,
  /** One per item, in order, written as each is applied. */
  results: z.array(setupResultSchema).nullable(),
  /**
   * Who runs each create_task, by its ref: the agent `items` names (filled in when the plan
   * left it out) and its autonomy.
   */
  agents: z.record(z.string(), z.object({ name: z.string(), autonomy: autonomySchema })).optional(),
  /** Set for a break down; `runInOrder` is the switch as the user left it. */
  breakDown: breakDownSchema.nullable().optional(),
});
export type ProposalItem = z.infer<typeof proposalItemSchema>;

export const itemSchema = z.discriminatedUnion("kind", [
  itemBase.extend({
    kind: z.literal("user_message"),
    text: z.string(),
    queued: z.boolean(),
    /** Set when the app wrote it (a check result, a plan's outcome): a system line, not the user. */
    origin: turnOriginSchema.exclude(["user"]).optional(),
  }),
  itemBase.extend({ kind: z.literal("agent_message"), text: z.string() }),
  itemBase.extend({ kind: z.literal("agent_thought"), text: z.string() }),
  itemBase.extend({
    kind: z.literal("tool_call"),
    toolCallId: z.string(),
    title: z.string(),
    toolKind: toolKindSchema,
    status: toolCallStatusSchema,
    input: z.unknown().optional(),
    content: z.array(toolContentSchema),
    locations: z.array(z.object({ path: z.string(), line: z.number().int().nullish() })),
  }),
  itemBase.extend({
    kind: z.literal("plan"),
    entries: z.array(z.object({ content: z.string(), status: planEntryStatusSchema })),
  }),
  itemBase.extend({
    kind: z.literal("permission"),
    requestId: z.string(),
    toolCallId: z.string(),
    options: z.array(
      z.object({ id: z.string(), name: z.string(), kind: permissionOptionKindSchema }),
    ),
    status: requestStatusSchema,
    selectedOptionId: z.string().nullable(),
  }),
  itemBase.extend({
    kind: z.literal("question"),
    requestId: z.string(),
    text: z.string(),
    options: z.array(z.string()),
    status: requestStatusSchema,
    answer: z.string().nullable(),
  }),
  itemBase.extend({
    kind: z.literal("room_digest"),
    roomId: idSchema,
    messageIds: z.array(z.number().int().positive()),
  }),
  itemBase.extend({
    kind: z.literal("notice"),
    level: z.enum(["info", "warning", "error"]),
    text: z.string(),
  }),
  proposalItemSchema,
]);
export type Item = z.infer<typeof itemSchema>;
export type ItemKind = Item["kind"];
export type ItemOfKind<K extends ItemKind> = Extract<Item, { kind: K }>;
export const ITEM_BASE_KEYS = [
  "id",
  "sessionId",
  "turnId",
  "seq",
  "createdAt",
  "updatedAt",
] as const;

// ─── Rooms ───────────────────────────────────────────────────────────────────────────────

export const roomSchema = z.object({
  id: idSchema,
  name: z.string(),
  paused: z.boolean(),
  pauseReason: z.string().nullable(),
  createdAt: timestampSchema,
});
export type Room = z.infer<typeof roomSchema>;

export const roomMemberSchema = z.object({
  roomId: idSchema,
  taskId: idSchema,
  handle: z.string(),
  joinedAt: timestampSchema,
  /** 0 until the member has read anything. */
  lastReadMessageId: count,
});
export type RoomMember = z.infer<typeof roomMemberSchema>;

export const roomWithMembersSchema = roomSchema.extend({ members: z.array(roomMemberSchema) });
export type RoomWithMembers = z.infer<typeof roomWithMembersSchema>;

export const roomSenderSchema = z.enum(["user", "agent", "system"]);

export const roomMessageSchema = z.object({
  id: z.number().int().positive(),
  roomId: idSchema,
  sender: roomSenderSchema,
  senderTaskId: idSchema.nullable(),
  text: z.string(),
  /** Task ids the message names; naming a member wakes it. */
  mentions: z.array(idSchema),
  depth: count,
  createdAt: timestampSchema,
});
export type RoomMessage = z.infer<typeof roomMessageSchema>;

// ─── Flows ───────────────────────────────────────────────────────────────────────────────

export const flowSchema = z.object({
  id: idSchema,
  name: z.string(),
  graph: flowGraphSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Flow = z.infer<typeof flowSchema>;

export const flowRunStatusSchema = z.enum([
  "running",
  "waiting", // a gate waits for the user
  "blocked", // a block did not finish; the user retries, skips or stops
  "completed",
  "stopped",
]);
export type FlowRunStatus = z.infer<typeof flowRunStatusSchema>;

/** What one finished block handed to the next ones. A gate's note has no task. */
export const flowHandoffSchema = z.object({
  blockId: z.string(),
  taskId: idSchema.nullable(),
  summary: z.string(),
  outcome: z.string().nullable(),
  next: z.string().nullable(),
  at: timestampSchema,
});
export type FlowHandoff = z.infer<typeof flowHandoffSchema>;

export const flowRunStateSchema = z.object({
  goal: z.string(),
  projectId: idSchema,
  /** Blocks executed so far; bounded by the snapshot's maxSteps. */
  steps: count,
  active: z.array(
    z.object({ blockId: z.string(), taskIds: z.array(idSchema), startedAt: timestampSchema }),
  ),
  handoffs: z.array(flowHandoffSchema),
  waiting: z.object({ blockId: z.string(), since: timestampSchema }).nullable(),
  blocked: z
    .object({
      blockId: z.string(),
      taskId: idSchema.nullable(),
      reason: z.string(),
      since: timestampSchema,
    })
    .nullable(),
});
export type FlowRunState = z.infer<typeof flowRunStateSchema>;

export const flowRunSchema = z.object({
  id: idSchema,
  /** null once the flow it came from is deleted; the snapshot keeps the run readable. */
  flowId: idSchema.nullable(),
  taskId: idSchema,
  snapshot: flowGraphSchema,
  state: flowRunStateSchema,
  status: flowRunStatusSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type FlowRun = z.infer<typeof flowRunSchema>;

const flowEventBase = z.object({
  id: z.number().int().positive(),
  flowRunId: idSchema,
  createdAt: timestampSchema,
});

/** One runner decision, appended in the same transaction as the state change. */
export const flowEventSchema = z.discriminatedUnion("kind", [
  flowEventBase.extend({ kind: z.literal("started"), data: z.object({ goal: z.string() }) }),
  flowEventBase.extend({
    kind: z.literal("block_started"),
    data: z.object({ blockId: z.string(), taskIds: z.array(idSchema) }),
  }),
  flowEventBase.extend({
    kind: z.literal("block_finished"),
    data: z.object({
      blockId: z.string(),
      taskId: idSchema,
      summary: z.string(),
      next: z.string().nullable(),
    }),
  }),
  flowEventBase.extend({
    kind: z.literal("reminded"),
    data: z.object({ blockId: z.string(), taskId: idSchema }),
  }),
  flowEventBase.extend({
    kind: z.literal("blocked"),
    data: z.object({ blockId: z.string(), reason: z.string() }),
  }),
  flowEventBase.extend({
    kind: z.literal("gate_waiting"),
    data: z.object({ blockId: z.string() }),
  }),
  flowEventBase.extend({
    kind: z.literal("approved"),
    data: z.object({ blockId: z.string(), note: z.string().nullable() }),
  }),
  flowEventBase.extend({ kind: z.literal("retried"), data: z.object({ blockId: z.string() }) }),
  flowEventBase.extend({ kind: z.literal("skipped"), data: z.object({ blockId: z.string() }) }),
  flowEventBase.extend({
    kind: z.literal("stopped"),
    data: z.object({ reason: z.string().nullable() }),
  }),
  flowEventBase.extend({ kind: z.literal("completed"), data: z.object({}) }),
]);
export type FlowEvent = z.infer<typeof flowEventSchema>;

// ─── Connections ─────────────────────────────────────────────────────────────────────────

export const stdioConfigSchema = z.object({
  command: z.string(),
  args: z.array(z.string()),
  env: z.record(z.string(), z.string()),
});
export const httpConfigSchema = z.object({
  url: z.string(),
  headers: z.record(z.string(), z.string()),
});

const connectionBase = z.object({
  id: idSchema,
  name: z.string(),
  enabled: z.boolean(),
  createdAt: timestampSchema,
});

/** A connection with its secrets (env values, header values). Never sent to the UI. */
export const connectionSchema = z.discriminatedUnion("transport", [
  connectionBase.extend({ transport: z.literal("stdio"), config: stdioConfigSchema }),
  connectionBase.extend({ transport: z.literal("http"), config: httpConfigSchema }),
]);
export type Connection = z.infer<typeof connectionSchema>;

/** A connection as the UI sees it: secret values replaced by the names that are set. */
export const publicConnectionSchema = z.discriminatedUnion("transport", [
  connectionBase.extend({
    transport: z.literal("stdio"),
    config: z.object({
      command: z.string(),
      args: z.array(z.string()),
      envKeys: z.array(z.string()),
    }),
  }),
  connectionBase.extend({
    transport: z.literal("http"),
    config: z.object({ url: z.string(), headerNames: z.array(z.string()) }),
  }),
]);
export type PublicConnection = z.infer<typeof publicConnectionSchema>;

// ─── Engines ─────────────────────────────────────────────────────────────────────────────

/**
 * How Vataha talks to an engine: `acp` keeps one Agent Client Protocol process per session;
 * `exec` runs the engine's command line once per turn and reads its JSON-lines output.
 */
export const engineDriverSchema = z.enum(["acp", "exec"]);
export type EngineDriver = z.infer<typeof engineDriverSchema>;

/** The JSON-lines dialect an `exec` engine speaks; picks the adapter. */
export const execAdapterIdSchema = z.enum(["codex", "gemini", "cursor", "antigravity"]);
export type ExecAdapterId = z.infer<typeof execAdapterIdSchema>;

const launchSchema = z.object({
  command: z.string(),
  args: z.array(z.string()),
  env: z.record(z.string(), z.string()).optional(),
});

export const engineDefinitionSchema = z.object({
  id: engineIdSchema,
  label: z.string(),
  /** The ACP launch line (unused by an exec-only engine). */
  launch: launchSchema,
  /** The command line run once per turn, and its adapter; null when the engine has none. */
  exec: launchSchema.extend({ adapter: execAdapterIdSchema }).nullable(),
  /** Drivers this engine has, the default first. */
  drivers: z.array(engineDriverSchema).min(1),
  /** Binary that must be on PATH. */
  requires: z.string(),
  /** One line shown when the binary is missing. */
  installHint: z.string(),
  builtin: z.boolean(),
  /**
   * The ACP `_meta` that opens a session with the engine's own tools turned off and no MCP
   * servers but the ones it is handed. Absent when the engine has no such option; only an
   * engine that has it can run the setup chat (section 11).
   */
  toolsOff: z.record(z.string(), z.json()).optional(),
});
export type EngineDefinition = z.infer<typeof engineDefinitionSchema>;

export const engineStatusSchema = z.object({
  installed: z.boolean(),
  version: z.string().nullable(),
  problem: z.string().nullable(),
  /** null when the engine has no way to ask (or it was not asked). */
  loggedIn: z.boolean().nullable(),
  /** Something to fix while installed (signed out, too old for a model), with the fix. */
  notice: z.string().nullable(),
  checkedAt: timestampSchema,
});
export type EngineStatus = z.infer<typeof engineStatusSchema>;

/** A model or mode as the engine reports it for a session. */
export const engineChoiceSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
});
export type EngineChoice = z.infer<typeof engineChoiceSchema>;

/** An engine as the UI sees it. */
export const engineSchema = engineDefinitionSchema.extend({
  /** True when the launch line could not be verified on this machine's build. */
  experimental: z.boolean(),
  /** null until detection has run. */
  status: engineStatusSchema.nullable(),
  models: z.array(engineChoiceSchema),
  /** For an `exec` engine these are reasoning efforts; `modeSupport` says which a model takes. */
  modes: z.array(engineChoiceSchema),
  /** The driver in use; a setting when `drivers` has more than one. */
  driver: engineDriverSchema,
  /** False when the engine never stops to ask: "Ask first" then runs it read-only. */
  asksPermission: z.boolean(),
  /** False when Vataha's built-in MCP server cannot be handed to the engine. */
  mcp: z.boolean(),
  /** Model id → the mode ids it accepts; a model not listed accepts every mode. */
  modeSupport: z.record(z.string(), z.array(z.string())),
});
export type Engine = z.infer<typeof engineSchema>;

export const engineDriverInputSchema = z.object({ driver: engineDriverSchema });
export type EngineDriverInput = z.infer<typeof engineDriverInputSchema>;

// ─── Settings ────────────────────────────────────────────────────────────────────────────

export const settingKeySchema = z.string().regex(/^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/);
export const settingsSchema = z.record(z.string(), z.json());
export type Settings = z.infer<typeof settingsSchema>;

// ─── API: meta ───────────────────────────────────────────────────────────────────────────

export const errorBodySchema = z.object({ error: z.string() });
export type ErrorBody = z.infer<typeof errorBodySchema>;

/*
 * What action routes answer (section 12). Every DELETE answers 204 with no body. Answers to
 * permissions and questions answer `{ ok: true }`. Task actions (start, continue, stop,
 * send, done, archive) answer the task as it is afterwards; room actions (members, pause,
 * resume) answer the room; `POST /api/engines/refresh` answers the engine list;
 * `PUT /api/settings/:key` answers all settings.
 */
export const okSchema = z.object({ ok: z.literal(true) });
export type Ok = z.infer<typeof okSchema>;
export const OK: Ok = { ok: true };
export const noContentSchema = z.null();

export const healthSchema = z.object({ name: z.literal("vataha"), version: z.string() });
export type Health = z.infer<typeof healthSchema>;

export const stateSchema = z.object({
  projects: z.array(projectSchema),
  agents: z.array(agentSchema),
  tasks: z.array(taskSchema),
  rooms: z.array(roomWithMembersSchema),
  flows: z.array(flowSchema),
  engines: z.array(engineSchema),
});
export type State = z.infer<typeof stateSchema>;

const pageQuery = <T extends z.ZodType>(cursor: T) =>
  z.object({
    before: cursor.optional(),
    limit: z.coerce.number().int().min(1).max(L.PAGE_MAX).default(L.PAGE_DEFAULT),
  });

// ─── API: projects ───────────────────────────────────────────────────────────────────────

export const newProjectSchema = z.object({
  path: pathInput,
  name: nameInput.optional(),
  setupCommand: commandInput.nullable().optional(),
  checkCommand: commandInput.nullable().optional(),
});
export type NewProject = z.infer<typeof newProjectSchema>;

export const projectPatchSchema = z
  .object({
    name: nameInput.optional(),
    setupCommand: commandInput.nullable().optional(),
    checkCommand: commandInput.nullable().optional(),
  })
  .refine(hasAnyField, NOTHING_TO_UPDATE);
export type ProjectPatch = z.infer<typeof projectPatchSchema>;

export const branchesSchema = z.object({
  branches: z.array(z.string()),
  current: z.string().nullable(),
});
export type Branches = z.infer<typeof branchesSchema>;

// ─── API: engines ────────────────────────────────────────────────────────────────────────

export const customEngineInputSchema = z.object({
  id: engineIdSchema,
  label: nameInput,
  command: commandInput,
  args: z.array(z.string().max(L.COMMAND_MAX)).max(50).default([]),
  env: z.record(z.string().min(1).max(200), z.string().max(L.COMMAND_MAX)).default({}),
});
export type CustomEngineInput = z.infer<typeof customEngineInputSchema>;

// ─── API: agents ─────────────────────────────────────────────────────────────────────────

export const newAgentSchema = z.object({
  ...agentFields,
  model: agentFields.model.default(null),
  engineMode: agentFields.engineMode.default(null),
  autonomy: agentFields.autonomy.default("ask"),
  instructions: agentFields.instructions.default(""),
  /** Picked by the core when omitted. */
  color: agentFields.color.optional(),
});
export type NewAgent = z.infer<typeof newAgentSchema>;

export const agentPatchSchema = z
  .object(agentFields)
  .partial()
  .refine(hasAnyField, NOTHING_TO_UPDATE);
export type AgentPatch = z.infer<typeof agentPatchSchema>;

// ─── API: tasks ──────────────────────────────────────────────────────────────────────────

export const newTaskSchema = z.object({
  prompt: promptInput,
  projectId: idSchema,
  /** Defaults to the last agent used. */
  agentId: idSchema.optional(),
  /** Derived from the prompt when omitted. */
  title: titleInput.optional(),
  /** Defaults to "worktree" in a git repository, otherwise "none". */
  isolation: isolationSchema.optional(),
  /** Defaults to HEAD. */
  baseRef: gitRefInput.optional(),
});
export type NewTask = z.infer<typeof newTaskSchema>;

export const taskPatchSchema = z
  .object({
    title: titleInput.optional(),
    prompt: promptInput.optional(),
    agentId: idSchema.optional(),
    position: z.number().finite().optional(),
  })
  .refine(hasAnyField, NOTHING_TO_UPDATE);
export type TaskPatch = z.infer<typeof taskPatchSchema>;

/** Query of `DELETE /api/tasks/:id`: `force=true` deletes even work that would be lost. */
export const deleteTaskQuerySchema = z.object({
  force: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});
export type DeleteTaskQuery = z.infer<typeof deleteTaskQuerySchema>;

export const commitSummarySchema = z.object({ sha: z.string(), subject: z.string() });
export type CommitSummary = z.infer<typeof commitSummarySchema>;

/**
 * The 409 body of `DELETE /api/tasks/:id` without `force`: what deleting the worktree and
 * the branch would destroy. `unmergedCommits` are commits no other local branch, remote
 * branch or tag contains; `uncommittedFiles` are changed or new (not ignored) files.
 */
export const unsavedWorkSchema = errorBodySchema.extend({
  unmergedCommits: z.array(commitSummarySchema),
  uncommittedFiles: z.array(z.string()),
});
export type UnsavedWork = z.infer<typeof unsavedWorkSchema>;

/** Body of /api/tasks/:id/send and /api/setup/send. */
export const sendMessageSchema = z.object({ text: z.string().trim().min(1).max(L.MESSAGE_MAX) });
export type SendMessage = z.infer<typeof sendMessageSchema>;

/** `before` is an item seq; pages go backwards from the newest item. */
export const itemsQuerySchema = pageQuery(z.coerce.number().int().nonnegative());
export type ItemsQuery = z.infer<typeof itemsQuerySchema>;

export const itemsPageSchema = z.object({ items: z.array(itemSchema), hasMore: z.boolean() });
export type ItemsPage = z.infer<typeof itemsPageSchema>;

export const changedFileSchema = z.object({
  path: z.string(),
  /** Set for renames. */
  oldPath: z.string().nullable(),
  status: z.enum(["added", "modified", "deleted", "renamed"]),
  added: count,
  removed: count,
  binary: z.boolean(),
});
export type ChangedFile = z.infer<typeof changedFileSchema>;

export const changesSchema = z.object({
  /** false outside git or with isolation "none": there is nothing to compare against. */
  comparable: z.boolean(),
  baseSha: z.string().nullable(),
  files: z.array(changedFileSchema),
  /** Unified diff against baseSha, untracked files included. */
  diff: z.string(),
});
export type Changes = z.infer<typeof changesSchema>;

// ─── API: requests ───────────────────────────────────────────────────────────────────────

/** null rejects the request. */
export const permissionAnswerSchema = z.object({ optionId: z.string().min(1).nullable() });
export type PermissionAnswer = z.infer<typeof permissionAnswerSchema>;

export const questionAnswerSchema = z.object({
  answer: z.string().trim().min(1).max(L.MESSAGE_MAX),
});
export type QuestionAnswer = z.infer<typeof questionAnswerSchema>;

export const proposalAnswerSchema = z.discriminatedUnion("decision", [
  /** Performs the items in order; stops at the first one that fails. */
  z
    .object({
      decision: z.literal("apply"),
      /** The items as the user edited, removed and reordered them; the proposed ones when omitted. */
      items: setupItemsInput.optional(),
      /** For a break down: the run-in-order switch; the proposed value when omitted. */
      runInOrder: z.boolean().optional(),
    })
    .superRefine((answer, ctx) => uniqueRefs(answer.items ?? [], ctx)),
  /** Creates nothing. */
  z.object({ decision: z.literal("dismiss") }),
]);
export type ProposalAnswer = z.infer<typeof proposalAnswerSchema>;

/** What `POST /api/setup/proposals/:id/answer` answers: the plan card after the answer. */
export const proposalOutcomeSchema = okSchema.extend({ proposal: proposalItemSchema });
export type ProposalOutcome = z.infer<typeof proposalOutcomeSchema>;

/** `GET /api/tasks/:id/break-down`: what an applied break down of the task created. */
export const breakDownLinkSchema = z.object({
  proposalId: idSchema,
  /** The parts, when they were created as tasks. */
  taskIds: z.array(idSchema),
  /** The flow, when the parts were created to run in order. */
  flowId: z.string().nullable(),
});
export type BreakDownLink = z.infer<typeof breakDownLinkSchema>;

// ─── API: rooms ──────────────────────────────────────────────────────────────────────────

export const newRoomSchema = z.object({
  name: nameInput,
  taskIds: z.array(idSchema).max(20).default([]),
});
export type NewRoom = z.infer<typeof newRoomSchema>;

/** `before` is a message id. */
export const roomMessagesQuerySchema = pageQuery(z.coerce.number().int().positive());
export type RoomMessagesQuery = z.infer<typeof roomMessagesQuerySchema>;

export const roomMessagesPageSchema = z.object({
  messages: z.array(roomMessageSchema),
  hasMore: z.boolean(),
});
export type RoomMessagesPage = z.infer<typeof roomMessagesPageSchema>;

/** A user post; "@handle" in the text names a member. */
export const postRoomMessageSchema = z.object({
  text: z.string().trim().min(1).max(L.ROOM_MESSAGE_MAX),
});
export type PostRoomMessage = z.infer<typeof postRoomMessageSchema>;

export const addRoomMemberSchema = z.object({
  taskId: idSchema,
  /** Defaults to the agent's name, made unique within the room. */
  handle: handleInput.optional(),
});
export type AddRoomMember = z.infer<typeof addRoomMemberSchema>;

export const pauseRoomSchema = z.object({ reason: z.string().trim().max(200).optional() });
export type PauseRoom = z.infer<typeof pauseRoomSchema>;

// ─── API: flows ──────────────────────────────────────────────────────────────────────────

export const newFlowSchema = z.object({ name: nameInput, graph: flowGraphInputSchema });
export type NewFlow = z.infer<typeof newFlowSchema>;

export const flowPatchSchema = z
  .object({ name: nameInput.optional(), graph: flowGraphInputSchema.optional() })
  .refine(hasAnyField, NOTHING_TO_UPDATE);
export type FlowPatch = z.infer<typeof flowPatchSchema>;

export const runFlowSchema = z.object({
  projectId: idSchema,
  goal: promptInput,
  baseRef: gitRefInput.optional(),
});
export type RunFlow = z.infer<typeof runFlowSchema>;

/** Approving a gate; the note is passed to the next block. */
export const approveGateSchema = z.object({
  note: z.string().trim().max(L.SUMMARY_MAX).optional(),
});
export type ApproveGate = z.infer<typeof approveGateSchema>;

export const flowRunViewSchema = z.object({ run: flowRunSchema, events: z.array(flowEventSchema) });
export type FlowRunView = z.infer<typeof flowRunViewSchema>;

// ─── API: setup chat ─────────────────────────────────────────────────────────────────────

export const setupViewSchema = z.object({
  session: sessionSchema.nullable(),
  items: z.array(itemSchema),
});
export type SetupView = z.infer<typeof setupViewSchema>;

// ─── API: connections ────────────────────────────────────────────────────────────────────

const stdioConfigInput = z.object({
  command: commandInput,
  args: z.array(z.string().max(L.COMMAND_MAX)).max(50).default([]),
  env: z.record(z.string().min(1).max(200), z.string().max(L.COMMAND_MAX)).default({}),
});
const httpConfigInput = z.object({
  url: z.url({ protocol: /^https?$/ }),
  headers: z.record(z.string().min(1).max(200), z.string().max(L.COMMAND_MAX)).default({}),
});

export const newConnectionSchema = z.discriminatedUnion("transport", [
  z.object({
    name: nameInput,
    transport: z.literal("stdio"),
    config: stdioConfigInput,
    enabled: z.boolean().default(true),
  }),
  z.object({
    name: nameInput,
    transport: z.literal("http"),
    config: httpConfigInput,
    enabled: z.boolean().default(true),
  }),
]);
export type NewConnection = z.infer<typeof newConnectionSchema>;

/** In a patch: a key with a string sets it, a key with null removes it, others are kept. */
const secretMapPatch = z.record(
  z.string().min(1).max(200),
  z.string().max(L.COMMAND_MAX).nullable(),
);

/**
 * A config patch is merged into the stored config: omitted fields are kept. Its fields must
 * belong to the connection's transport (command, args, env or url, headers).
 */
export const connectionPatchSchema = z
  .object({
    name: nameInput.optional(),
    enabled: z.boolean().optional(),
    config: z
      .object({
        command: commandInput.optional(),
        args: z.array(z.string().max(L.COMMAND_MAX)).max(50).optional(),
        env: secretMapPatch.optional(),
        url: z.url({ protocol: /^https?$/ }).optional(),
        headers: secretMapPatch.optional(),
      })
      .strict()
      .optional(),
  })
  .refine(hasAnyField, NOTHING_TO_UPDATE);
export type ConnectionPatch = z.infer<typeof connectionPatchSchema>;

// ─── MCP: crew tools ─────────────────────────────────────────────────────────────────────
// Input of the built-in MCP server's tools for task sessions (section 8). The descriptions
// reach the engine as JSON Schema, so they are written for the agent.

export const roomPostInputSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, "Write the message in text")
    .max(L.ROOM_MESSAGE_MAX)
    .describe("The message for the room."),
  to: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(L.HANDLE_MAX + 1),
    )
    .max(L.ROOM_POST_RECIPIENTS_MAX)
    .optional()
    .describe(
      "Handles of the teammates who must act on this message; each one is woken. Leave it out to post without waking anyone.",
    ),
});
export type RoomPostInput = z.infer<typeof roomPostInputSchema>;

export const askUserInputSchema = z.object({
  question: z
    .string()
    .trim()
    .min(1, "Write the question")
    .max(L.QUESTION_MAX)
    .describe("One clear question for the user."),
  options: z
    .array(z.string().trim().min(1).max(L.TITLE_MAX))
    .max(L.QUESTION_OPTIONS_MAX)
    .optional()
    .describe("Suggested answers; the user may still answer in their own words."),
});
export type AskUserInput = z.infer<typeof askUserInputSchema>;

export const setStatusInputSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, "Write the status line")
    .max(L.STATUS_TEXT_MAX)
    .describe(`What you are doing right now, in at most ${L.STATUS_TEXT_MAX} characters.`),
});
export type SetStatusInput = z.infer<typeof setStatusInputSchema>;

// ─── API: settings ───────────────────────────────────────────────────────────────────────

export const settingValueSchema = z.object({ value: z.json() });
export type SettingValue = z.infer<typeof settingValueSchema>;

// ─── WebSocket ───────────────────────────────────────────────────────────────────────────

/** Close code when the first frame is not a valid auth frame; clients must not reconnect. */
export const WS_UNAUTHORIZED = 4401;

export const clientFrameSchema = z.discriminatedUnion("t", [
  /** Must be the first frame; anything else closes the socket. */
  z.object({ t: z.literal("auth"), token: z.string() }),
  z.object({ t: z.literal("watch"), sessionId: idSchema }),
  z.object({ t: z.literal("unwatch"), sessionId: idSchema }),
]);
export type ClientFrame = z.infer<typeof clientFrameSchema>;

/**
 * Bus events, sent to clients as frames. `item.upsert`, `item.delta` and `turn.updated`
 * belong to a session and go only to clients watching it; every other event goes to all.
 * An `item.upsert` for an item always precedes its deltas.
 */
export const busEventFrameSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("task.updated"), task: taskSchema }),
  z.object({ t: z.literal("task.removed"), taskId: idSchema }),
  z.object({ t: z.literal("item.upsert"), item: itemSchema }),
  z.object({
    t: z.literal("item.delta"),
    sessionId: idSchema,
    itemId: idSchema,
    /** Text appended to an agent_message or agent_thought. */
    delta: z.string(),
  }),
  z.object({ t: z.literal("turn.updated"), turn: turnSchema }),
  z.object({ t: z.literal("room.updated"), room: roomWithMembersSchema }),
  z.object({ t: z.literal("room.message"), message: roomMessageSchema }),
  z.object({ t: z.literal("flow.updated"), flow: flowSchema }),
  z.object({ t: z.literal("flow.removed"), flowId: idSchema }),
  z.object({ t: z.literal("flow_run.updated"), run: flowRunSchema }),
  z.object({ t: z.literal("engine.updated"), engine: engineSchema }),
  z.object({ t: z.literal("engine.removed"), engineId: z.string() }),
  z.object({ t: z.literal("project.updated"), project: projectSchema }),
  z.object({ t: z.literal("project.removed"), projectId: idSchema }),
  z.object({ t: z.literal("agent.updated"), agent: agentSchema }),
  z.object({ t: z.literal("agent.removed"), agentId: idSchema }),
]);
export type BusEventFrame = z.infer<typeof busEventFrameSchema>;
export type BusEventName = BusEventFrame["t"];
export type BusEventPayload<E extends BusEventName> = Omit<Extract<BusEventFrame, { t: E }>, "t">;

export const serverFrameSchema = z.discriminatedUnion("t", [
  ...busEventFrameSchema.options,
  /** Sent once the auth frame is accepted. */
  z.object({ t: z.literal("ready") }),
  /** Sent before the server closes the socket, or for a frame it could not read. */
  z.object({ t: z.literal("error"), error: z.string() }),
]);
export type ServerFrame = z.infer<typeof serverFrameSchema>;
