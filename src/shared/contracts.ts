import { hostingProviderSchema, repositoryPathSchema } from "./git-hosting";
import { issueUrlSchema, taskTypeSchema } from "./issue";
import { autoResumeSchema, providerLimitSchema } from "./provider-limit";
// The one definition of every shape that crosses a boundary: HTTP bodies, WebSocket
// frames, MCP tool input, and the JSON columns of the database.
//
// Entity schemas (read side) are lenient about lengths so that lowering a cap never makes
// stored data unreadable. Request schemas (write side) trim and enforce the caps in limits.ts.

import { z } from "zod";
import { adapterProgressSchema } from "./adapter-install";
import { dependencyCycle } from "./assembly";
import { findHiddenChar, type HiddenCharKind, hiddenCharMessage } from "./hidden-chars";
import { ID_PATTERN } from "./ids";
import * as L from "./limits";
import { engineQuotaSchema } from "./quota";
import { revisionInputSchema, revisionSchema } from "./revision";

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
export const visibleAs = (kind: HiddenCharKind) => (text: string, ctx: z.RefinementCtx) => {
  const hit = findHiddenChar(text, kind);
  if (hit) ctx.addIssue({ code: "custom", message: hiddenCharMessage(hit) });
};

export const nameInput = z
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
export const commandInput = z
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

export const autonomySchema = z.enum(["ask", "workspace", "free"]);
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

export const skillNameInput = z
  .string()
  .transform((value) =>
    value
      .replace(/^[\s/]+/, "")
      .trim()
      .replace(/\s+/g, " "),
  )
  .pipe(z.string().min(1).max(L.SKILL_NAME_MAX).superRefine(visibleAs("command")));
export const agentSkillsInput = z
  .array(skillNameInput)
  .max(L.AGENT_SKILLS_MAX)
  .transform((skills) => [...new Set(skills)]);
export const discoveredSkillsSchema = z.object({
  supported: z.boolean(),
  skills: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      source: z.enum(["user", "project", "builtin"]),
    }),
  ),
  warnings: z.array(z.string()),
});
export type DiscoveredSkills = z.infer<typeof discoveredSkillsSchema>;

export const agentSchema = z.object({
  id: idSchema,
  revision: revisionSchema,
  name: z.string(),
  engineId: z.string(),
  /** null when the engine reports no models; the picker is hidden then. */
  model: z.string().nullable(),
  engineMode: z.string().nullable(),
  autonomy: autonomySchema,
  instructions: z.string(),
  skills: z.array(z.string()).default([]),
  color: agentColorSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Agent = z.infer<typeof agentSchema>;

/** Public launch facts, retained with the session even after its Agent is edited or deleted. */
export const launchSnapshotSchema = z.object({
  sessionId: idSchema,
  agentId: idSchema.nullable(),
  agentRevision: revisionSchema.nullable().default(null),
  skillsSupported: z.boolean().nullable().default(null),
  name: z.string().nullable(),
  color: agentColorSchema.nullable(),
  engineId: z.string(),
  engineLabel: z.string().nullable(),
  driver: z.enum(["acp", "exec"]).nullable(),
  /** Requested values remain separate from what the engine reports after opening. */
  effectiveModel: z.string().nullable().optional(),
  effectiveMode: z.string().nullable().optional(),
  model: z.string().nullable(),
  engineMode: z.string().nullable(),
  autonomy: autonomySchema,
  /** null means this field was not recorded by an earlier version. */
  instructions: z.string().nullable(),
  skills: z.array(z.string()).nullable(),
});
export type LaunchSnapshot = z.infer<typeof launchSnapshotSchema>;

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

/** "assembly": the card of parallel parts integrated continuously (section 22); it never runs an agent. */
export const taskKindSchema = z.enum(["single", "flow", "assembly"]);
export type TaskKind = z.infer<typeof taskKindSchema>;

export const taskStatusSchema = z.enum(["todo", "working", "needs_you", "review", "done"]);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

export const isolationSchema = z.enum(["worktree", "none"]);
export type Isolation = z.infer<typeof isolationSchema>;

export const attentionSchema = z.object({
  /**
   * "budget": the task's token budget is used up (section 19). "landing": an assembly part's
   * work cannot land without the user, or an assembly's checks fail on its base (section 22).
   */
  kind: z.enum([
    "permission",
    "question",
    "failed",
    "interrupted",
    "room_paused",
    "gate",
    "budget",
    "landing",
  ]),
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

// ─── Git and pull requests (section 21) ──────────────────────────────────────────────────

/** The hosts whose pull requests Vataha opens; others come later (section 14). */
export const gitProviderSchema = hostingProviderSchema;
export type GitProvider = z.infer<typeof gitProviderSchema>;

/** The repository's `origin`. */
export const gitRemoteSchema = z.object({
  /** origin's host, ssh aliases resolved; null when origin is a local path. */
  host: z.string().nullable(),
  /** null: pull requests for this host are not offered yet. */
  provider: gitProviderSchema.nullable(),
});
export type GitRemote = z.infer<typeof gitRemoteSchema>;

/**
 * Where a task's branch stands. A merged or closed pull request comes first, then work not
 * committed, then commits origin lacks, then an open pull request, then a pushed branch.
 */
export const taskGitStateSchema = z.enum([
  "no_changes",
  "uncommitted",
  "committed",
  /** origin's copy of the branch has commits the branch lost: history rewritten after a push. */
  "diverged",
  "pushed",
  "pr_open",
  "pr_merged",
  "pr_closed",
]);
export type TaskGitState = z.infer<typeof taskGitStateSchema>;

/** Read from git, never on every render: when a turn ends, after an action, on refresh. */
export const taskGitSchema = z.object({
  state: taskGitStateSchema,
  /** Changed or new (not ignored) files in the worktree. */
  uncommitted: count,
  /** Absent on git snapshots written before migration 115. */
  untracked: count.optional(),
  ahead: count.optional(),
  /** Commits on the branch that origin lacks, as far as this clone knows (no fetch). */
  unpushed: count,
  /** Commits origin's copy of the branch has that the branch lacks (`diverged` when > 0). */
  behind: count,
  /** Whether origin has the branch, as far as this clone knows. */
  pushed: z.boolean(),
  /** null without an `origin` remote. */
  remote: gitRemoteSchema.nullable(),
});
export type TaskGit = z.infer<typeof taskGitSchema>;

export const pullRequestStateSchema = z.enum(["open", "merged", "closed"]);
export type PullRequestState = z.infer<typeof pullRequestStateSchema>;

/** The pull request opened from a task; its state is read from the host while it is open. */
export const pullRequestSchema = z
  .object({
    provider: gitProviderSchema,
    number: z.number().int().positive(),
    url: z.url({ protocol: /^https$/ }),
    /** "owner/name" on the host. */
    repo: repositoryPathSchema,
    host: z.string().optional(),
    /** The branch it merges into. */
    base: z.string(),
    title: z.string(),
    state: pullRequestStateSchema,
  })
  .refine(
    (pull) => pull.provider === "gitlab" || pull.repo.split("/").length === 2,
    "This provider requires owner/name",
  );
export type PullRequest = z.infer<typeof pullRequestSchema>;

export const taskReadStateSchema = z.object({
  /** Logical output watermark, independent of item seq and task revision. */
  outputSeq: z.number().int().nonnegative(),
  seenSeq: z.number().int().nonnegative(),
  revision: revisionSchema,
});
export type TaskReadState = z.infer<typeof taskReadStateSchema>;
export const taskSeenSchema = z
  .object({ throughSeq: z.number().int().nonnegative(), expectedRevision: revisionSchema })
  .strict();

export const MAX_LINKED_PROJECTS = 5;
export const taskSchema = z.object({
  linkedTaskIds: z
    .array(idSchema)
    .max(MAX_LINKED_PROJECTS - 1)
    .optional(),
  autoResume: autoResumeSchema.nullable().optional(),
  issueUrl: issueUrlSchema.nullable().optional(),
  taskType: taskTypeSchema.optional(),
  id: idSchema,
  revision: revisionSchema.default(0),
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
  /** Latest core activity, persisted and published at most every five seconds. */
  activityAt: timestampSchema,
  checks: checksSchema.nullable(),
  /** Order within a board column; fractional so a card can be dropped between two others. */
  position: z.number(),
  isolation: isolationSchema,
  baseRef: z.string().nullable(),
  baseSha: z.string().nullable(),
  branch: z.string().nullable(),
  existingBranch: z.string().nullable().optional(),
  issueNumber: z.number().int().positive().nullable().optional(),
  worktreePath: z.string().nullable(),
  roomId: idSchema.nullable(),
  flowBlockId: z.string().nullable(),
  /** null until read for a task with a branch, and when the branch is gone. */
  git: taskGitSchema.nullable(),
  pullRequest: pullRequestSchema.nullable(),
  /** Summed over every turn of the task's sessions; null when the engine reports none. Not a column. */
  usage: usageSchema.nullable(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  archivedAt: timestampSchema.nullable(),
  /** Latest session that actually began a turn; absent only on older cached payloads. */
  launch: launchSnapshotSchema.nullable().optional(),
  /** An explicit request to start a fresh session using the live Agent on the next turn. */
  refreshLaunch: z.boolean().optional(),
  readState: taskReadStateSchema.default({ outputSeq: 0, seenSeq: 0, revision: 0 }),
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
  launch: launchSnapshotSchema.nullable().optional(),
});
export type Session = z.infer<typeof sessionSchema>;

/** `outcome`: the setup chat telling its agent how a plan it proposed was answered. */
/** "landing": a conflict, a failed combined check or a commit request from integration (section 22). */
export const turnOriginSchema = z.enum([
  "user",
  "wake",
  "flow",
  "reminder",
  "check",
  "outcome",
  "landing",
]);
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

/** Shown with a pending question whose `agentWaiting` is false. */
export const QUESTION_NOT_WAITING_NOTE =
  "The agent stopped waiting; your answer will be sent to it as a message.";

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

export const agentFields = {
  name: nameInput,
  engineId: engineIdSchema,
  model: z.string().trim().min(1).max(200).superRefine(visibleAs("command")).nullable(),
  engineMode: z.string().trim().min(1).max(200).superRefine(visibleAs("command")).nullable(),
  autonomy: autonomySchema,
  instructions: z.string().trim().max(L.INSTRUCTIONS_MAX).superRefine(visibleAs("text")),
  skills: agentSkillsInput,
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

/** A value a predicate compares with: what `finish.data` may hold. */
export const flatValueSchema = z.union([
  z.string().max(L.FINISH_DATA_MAX_BYTES),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
export type FlatValue = z.infer<typeof flatValueSchema>;

export const predicateOpSchema = z.enum(["==", "!=", "<", ">", "contains"]);
export type PredicateOp = z.infer<typeof predicateOpSchema>;

/**
 * Section 10: compares a value of the block before — its `outcome`, a field of its `finish`
 * data ("data.<key>"), or a command's `exitCode` — combined with `all` or `any`.
 */
export type Predicate =
  | { all: Predicate[] }
  | { any: Predicate[] }
  | { field: string; op: PredicateOp; value: FlatValue };
export const predicateSchema: z.ZodType<Predicate> = z.lazy(() =>
  z.union([
    z.object({ all: z.array(predicateSchema).min(1).max(L.PREDICATE_MAX_ITEMS) }),
    z.object({ any: z.array(predicateSchema).min(1).max(L.PREDICATE_MAX_ITEMS) }),
    z.object({
      field: z
        .string()
        .regex(
          /^(?:outcome|exitCode|data\.[^\r\n]{1,64})$/,
          'Use "outcome", "exitCode" or "data.<key>"',
        ),
      op: predicateOpSchema,
      value: flatValueSchema,
    }),
  ]),
);

export const outputFieldSchema = z.object({
  name: z
    .string()
    .regex(
      /^[A-Za-z_][A-Za-z0-9_]{0,63}$/,
      "Use a field name with letters, numbers or underscores",
    ),
  type: z.enum(["string", "number", "boolean", "null"]),
});
export const outputSchemaSchema = z
  .array(outputFieldSchema)
  .max(L.FLOW_OUTPUT_MAX_FIELDS)
  .refine(
    (fields) => new Set(fields.map((field) => field.name)).size === fields.length,
    "Output field names must be unique",
  );
export type OutputSchema = z.infer<typeof outputSchemaSchema>;

export const blockSchema = z.discriminatedUnion("type", [
  z.object({
    ...blockBase,
    type: z.literal("agent"),
    outputSchema: outputSchemaSchema.optional(),
    /** An agent id; inside a setup proposal it may also be a ref. */
    agentId: refOrId,
    instructions: z.string(),
    access: blockAccessSchema,
  }),
  z.object({
    ...blockBase,
    type: z.literal("team"),
    outputSchema: outputSchemaSchema.optional(),
    instructions: z.string(),
    members: z.array(z.object({ agentId: refOrId, role: z.string(), access: blockAccessSchema })),
  }),
  z.object({ ...blockBase, type: z.literal("gate"), prompt: z.string() }),
  /** The same job for 2–3 contenders, each in its own worktree; the judge picks one. */
  z.object({
    ...blockBase,
    type: z.literal("race"),
    outputSchema: outputSchemaSchema.optional(),
    instructions: z.string(),
    contenders: z.array(z.object({ agentId: refOrId })),
    judge: z.union([z.literal("user"), z.object({ agentId: refOrId })]),
  }),
  /** An author (write) works; a critic (read) approves or objects, at most `maxRounds` times. */
  z.object({
    ...blockBase,
    type: z.literal("debate"),
    outputSchema: outputSchemaSchema.optional(),
    instructions: z.string(),
    authorAgentId: refOrId,
    criticAgentId: refOrId,
    maxRounds: z.number().int().default(L.DEBATE_DEFAULT_ROUNDS),
  }),
  z.object({ ...blockBase, type: z.literal("subflow"), flowId: z.string() }),
  z.object({
    ...blockBase,
    type: z.literal("switch"),
    cases: z
      .array(z.object({ label: nameInput.max(L.EDGE_LABEL_MAX), when: predicateSchema }))
      .min(1)
      .max(L.FLOW_SWITCH_MAX_CASES),
  }),
  /** Follows the edge labelled "yes" or "no". */
  z.object({ ...blockBase, type: z.literal("condition"), when: predicateSchema }),
  /** Follows "again" until `until` holds or `maxRounds` is reached, then "done". */
  z.object({
    ...blockBase,
    type: z.literal("loop"),
    until: predicateSchema,
    maxRounds: z.number().int(),
  }),
  /** Runs one command line in the flow's workspace; follows "ok" (exit 0) or "failed". */
  z.object({
    ...blockBase,
    type: z.literal("command"),
    command: z.string(),
    timeoutMs: z.number().int().default(L.FLOW_COMMAND_DEFAULT_TIMEOUT_MS),
  }),
]);
export type Block = z.infer<typeof blockSchema>;
export type BlockType = Block["type"];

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
    edges: z
      .array(flowEdgeSchema.extend({ label: z.string().trim().max(L.EDGE_LABEL_MAX).optional() }))
      .max(L.FLOW_MAX_EDGES),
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
    // Workspace editing is selected explicitly in the Codex agent editor.
    autonomy: autonomySchema.exclude(["workspace"]).optional(),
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
  nativeSessionId: z.string().optional(),
});

/** A propose_setup call, shown as a plan card; answered through the proposals route. */
export const proposalItemSchema = itemBase.extend({
  kind: z.literal("proposal"),
  proposalId: idSchema,
  revision: revisionSchema.default(0),
  /** Configuration revisions captured when project-command changes were proposed. */
  projectRevisions: z.record(idSchema, revisionSchema).optional(),
  /** Existing agent configurations shown by this consent, keyed by id. */
  agentSnapshots: z.record(idSchema, agentSchema).optional(),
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
    revision: revisionSchema.optional(),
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
    planReview: z.object({ text: z.string(), revision: revisionSchema }).optional(),
  }),
  itemBase.extend({
    kind: z.literal("question"),
    purpose: z.literal("delivery_review").optional(),
    requestId: z.string(),
    text: z.string(),
    options: z.array(z.string()),
    status: requestStatusSchema,
    answer: z.string().nullable(),
    /**
     * False once the agent's ask_user call gave up (its engine timed out or cancelled it). A
     * pending question stays pending, and its answer goes to the agent as a message; show
     * QUESTION_NOT_WAITING_NOTE with it.
     */
    agentWaiting: z.boolean().default(true),
  }),
  itemBase.extend({
    kind: z.literal("room_digest"),
    roomId: idSchema,
    messageIds: z.array(z.number().int().positive()),
  }),
  itemBase.extend({
    kind: z.literal("notice"),
    compaction: z
      .object({
        id: z.string(),
        status: z.string(),
        summary: z.string(),
        error: z.string().nullable(),
      })
      .optional(),
    providerLimit: providerLimitSchema.nullable().optional(),
    level: z.enum(["info", "warning", "error"]),
    text: z.string(),
    subagent: z
      .object({
        id: z.string(),
        title: z.string().nullable().optional(),
        state: z.string().nullable().optional(),
      })
      .optional(),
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

/** Who paused a room: someone, the room itself at a wake limit, or anything else. */
export const roomPauseKindSchema = z.enum(["user", "wake-limit", "other"]);
export type RoomPauseKind = z.infer<typeof roomPauseKindSchema>;

export const roomSchema = z.object({
  revision: revisionSchema,
  id: idSchema,
  name: z.string(),
  paused: z.boolean(),
  pauseReason: z.string().nullable(),
  /** null while the room is not paused. */
  pauseKind: roomPauseKindSchema.nullable(),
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
  revision: revisionSchema,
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

export const verdictSchema = z.enum(["approve", "object"]);
export type Verdict = z.infer<typeof verdictSchema>;

/** A flat JSON object: what `finish.data` holds and predicates read. */
export const flatDataSchema = z.record(z.string(), flatValueSchema);
export type FlatData = z.infer<typeof flatDataSchema>;

/** What a block task reported with `finish` (the tool or the `<finish>` text block). */
export const finishResultSchema = z.object({
  summary: z.string(),
  outcome: z.string().nullable(),
  next: z.string().nullable(),
  verdict: verdictSchema.nullable(),
  data: flatDataSchema.nullable(),
});
export type FinishResult = z.infer<typeof finishResultSchema>;

/** What one finished block handed to the next ones. A gate's note has no task. */
export const flowHandoffSchema = z.object({
  blockId: z.string(),
  taskId: idSchema.nullable(),
  summary: z.string(),
  outcome: z.string().nullable(),
  next: z.string().nullable(),
  at: timestampSchema,
  /** Who produced it; predicates read the newest handoffs that are not gate notes. */
  source: z.enum(["agent", "command", "gate"]).optional(),
  /** The step that produced it; the handoffs of one step are read together. */
  step: count.optional(),
  verdict: verdictSchema.nullable().optional(),
  data: flatDataSchema.nullable().optional(),
  /** A command block's exit code; null when it timed out or could not run. */
  exitCode: z.number().int().nullable().optional(),
});
export type FlowHandoff = z.infer<typeof flowHandoffSchema>;

/** A block in progress. A run executes one block at a time. */
export const flowActiveSchema = z.object({
  blockId: z.string(),
  taskIds: z.array(idSchema),
  startedAt: timestampSchema,
  /** Tasks that got their one reminder turn since their last prompt. */
  reminded: z.array(idSchema).optional(),
  accepted: z.array(idSchema).optional(),
  outputProblems: z.record(z.string(), z.string()).optional(),
  /** Results reported so far, one per task. */
  results: z.array(z.object({ taskId: idSchema, result: finishResultSchema })).optional(),
  /** Race contenders that ended without a result; the judge picks among the others. */
  failed: z.array(idSchema).optional(),
  /**
   * Race: its contenders, the judge agent's task once judging started, and the results the
   * judge was shown under each letter; its answer is read against that list only.
   */
  race: z
    .object({
      contenders: z.array(idSchema),
      judgeTaskId: idSchema.nullable(),
      shown: z.array(z.object({ letter: z.string(), taskId: idSchema })).optional(),
    })
    .optional(),
  /** Debate: whose turn it is, the round, and the objections so far. */
  debate: z
    .object({
      authorTaskId: idSchema,
      criticTaskId: idSchema.nullable(),
      phase: z.enum(["author", "critic"]),
      round: z.number().int().positive(),
      /** HEAD of the flow's workspace when the block started; the critic sees the diff since. */
      baseSha: z.string().nullable(),
      objections: z.array(z.string()),
    })
    .optional(),
  /** A command block: the command line while it runs. */
  command: z.string().optional(),
  /** The project's setup command runs in the flow's workspace; the block starts after it. */
  preparing: z.boolean().optional(),
});
export type FlowActive = z.infer<typeof flowActiveSchema>;

export const flowBudgetSchema = z.object({
  maxTokens: z.number().int().positive().optional(),
  maxMinutes: z.number().positive().optional(),
});
export type FlowBudget = z.infer<typeof flowBudgetSchema>;

const roomBriefSchema = z.object({
  roomId: idSchema,
  messageIds: z
    .array(roomMessageSchema.shape.id)
    .min(1)
    .max(L.FLOW_BRIEF_MAX_MESSAGES)
    .refine((ids) => new Set(ids).size === ids.length, "Choose each message only once."),
});

export const flowRunStateSchema = z.object({
  whatIf: z
    .object({
      sourceRunId: idSchema,
      question: z.string(),
      decision: z.string(),
      acceptanceTest: z.string(),
    })
    .optional(),
  roomBrief: roomBriefSchema.extend({ text: z.string() }).optional(),
  budget: flowBudgetSchema.optional(),
  budgetLimit: flowBudgetSchema.optional(),
  reportedUsage: z.record(z.string(), count.nullable()).optional(),
  pauseAfterBlock: z.boolean().optional(),
  budgetResume: z.enum(["enter", "settle", "restart", "waiting"]).optional(),
  goal: z.string(),
  projectId: idSchema,
  /** Blocks executed so far; bounded by `stepLimit` (the snapshot's maxSteps unless raised). */
  steps: count,
  active: z.array(flowActiveSchema),
  handoffs: z.array(flowHandoffSchema),
  /**
   * The user decides: approve a gate (`gate`), pick a race's winner (`pick`, options are
   * contender task ids), or choose the way on (`branch`, options are edge labels or block
   * names) when a predicate cannot be decided or an agent's `next` matches no edge.
   */
  waiting: z
    .object({
      blockId: z.string(),
      since: timestampSchema,
      kind: z.enum(["gate", "pick", "branch", "pause"]).optional(),
      reason: z.string().optional(),
      options: z.array(z.string()).optional(),
    })
    .nullable(),
  /**
   * The run cannot go on by itself; the user retries, skips or stops. `kind` says what retry
   * does: run the block again (`failed`), send the debate back once more (`debate`, with
   * its `objections`), or allow `maxSteps` more steps (`max_steps`).
   */
  blocked: z
    .object({
      blockId: z.string(),
      taskId: idSchema.nullable(),
      reason: z.string(),
      since: timestampSchema,
      kind: z.enum(["failed", "debate", "max_steps", "budget"]).optional(),
      objections: z.array(z.string()).optional(),
    })
    .nullable(),
  /** The step limit; starts at the snapshot's maxSteps and grows when the user retries past it. */
  stepLimit: count.optional(),
  /** Rounds a loop block has taken since it last went "done", by block id. */
  loops: z.record(z.string(), count).optional(),
  /** Race contenders whose worktrees and branches are removed when the run ends. */
  contenders: z.array(idSchema).optional(),
  /**
   * The block a condition or loop reads: the last block that did work (or was skipped, then
   * it handed on nothing), at the step it ran. Gates and control blocks pass it through.
   */
  inputsFrom: z.object({ blockId: z.string(), step: count }).nullable().optional(),
});
export type FlowRunState = z.infer<typeof flowRunStateSchema>;

export const flowRunSchema = z.object({
  revision: revisionSchema,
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
    /** One per result; a command block has no task. */
    data: z.object({
      blockId: z.string(),
      taskId: idSchema.nullable(),
      summary: z.string(),
      next: z.string().nullable(),
    }),
  }),
  /** The project's setup command ran in the flow's workspace before a block. */
  flowEventBase.extend({
    kind: z.literal("setup"),
    data: z.object({ blockId: z.string(), outcome: z.enum(["done", "failed", "stopped"]) }),
  }),
  /** A control block decided (or an agent's `next` chose) the way on. */
  flowEventBase.extend({
    kind: z.literal("decided"),
    data: z.object({ blockId: z.string(), label: z.string(), detail: z.string() }),
  }),
  /** The user must pick a race's winner or the way on. */
  flowEventBase.extend({
    kind: z.literal("waiting"),
    data: z.object({
      blockId: z.string(),
      kind: z.enum(["pick", "branch", "pause"]),
      reason: z.string(),
    }),
  }),
  flowEventBase.extend({
    kind: z.literal("picked"),
    data: z.object({ blockId: z.string(), choice: z.string(), by: z.enum(["user", "judge"]) }),
  }),
  /** A debate's critic objected in this round. */
  flowEventBase.extend({
    kind: z.literal("objected"),
    data: z.object({ blockId: z.string(), taskId: idSchema, round: z.number().int().positive() }),
  }),
  flowEventBase.extend({
    kind: z.literal("reminded"),
    data: z.object({ blockId: z.string(), taskId: idSchema }),
  }),
  flowEventBase.extend({
    kind: z.literal("blocked"),
    data: z.object({
      blockId: z.string(),
      reason: z.string(),
      kind: z.enum(["failed", "debate", "max_steps", "budget"]).optional(),
    }),
  }),
  flowEventBase.extend({
    kind: z.literal("gate_waiting"),
    data: z.object({ blockId: z.string() }),
  }),
  flowEventBase.extend({
    kind: z.literal("approved"),
    data: z.object({ blockId: z.string(), note: z.string().nullable() }),
  }),
  flowEventBase.extend({
    kind: z.literal("changes_requested"),
    data: z.object({ blockId: z.string(), targetId: z.string(), note: z.string() }),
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

// ─── Assemblies (section 22) ─────────────────────────────────────────────────────────────
// An assembly card's own task holds its integration branch (`branch`), its integration
// folder (`worktreePath`), its base branch (`baseRef`) and the base commit integrated last
// (`baseSha`). Its parts are tasks whose `parentTaskId` is the card.

/** "none": landings merge and advance without running the check (the user chose so). */
export const checksModeSchema = z.enum(["combined", "none"]);
export type ChecksMode = z.infer<typeof checksModeSchema>;

/** Persisted worker checkpoints; not part of the public assembly payload. */
export const assemblyWorkspaceSchema = z.object({
  merging: z.string().nullable(),
  checkOutputs: z.array(z.string()),
  startRequested: z.boolean(),
});
export const landingProgressSchema = z.object({
  checkStatus: z.enum(["passed", "none"]).nullable(),
  finalizedAt: timestampSchema.nullable(),
  baseSha: z.string().nullable(),
});

/**
 * The check of the verified tip. Every landing and base update advances only after its check
 * passed, so a "failed" tip was checked at creation (the base already fails) or re-checked.
 * "none": the tip was not checked (no check command, or `checksMode` "none").
 */
export const tipCheckSchema = z.object({
  status: z.enum(["running", "passed", "failed", "none"]),
  /** The commit checked. */
  sha: z.string(),
  /** The tail of the output of a failed check. */
  summary: z.string().nullable(),
  at: timestampSchema,
});
export type TipCheck = z.infer<typeof tipCheckSchema>;

export const landingStatusSchema = z.enum([
  "queued",
  "running",
  /** The integration branch advanced. */
  "landed",
  /** Merging the verified tip conflicted; handed to the part's agent (a base update: aborted). */
  "conflict",
  /** The combined check failed; handed to the part's agent (a base update: aborted). */
  "checks_failed",
  /** A conflict resolution dropped integrated lines, or needs approval: waits for the user. */
  "held_resolution",
  /** A precondition failed (`detail` says which); not an attempt. */
  "refused",
  /** Vataha stopped while it ran; queued again. */
  "interrupted",
  /** Did not run: its part started a turn (queued again after it), or was excluded or removed. */
  "skipped",
]);
export type LandingStatus = z.infer<typeof landingStatusSchema>;

/** Lines of the integration side a conflict resolution removed, in one file. */
export const droppedLinesSchema = z.object({
  path: z.string(),
  lines: z.array(z.string()),
  /** The part whose landing brought these lines; null when it could not be told. */
  landedBy: z.object({ taskId: idSchema.nullable(), title: z.string() }).nullable(),
});
export type DroppedLines = z.infer<typeof droppedLinesSchema>;

/** One entry of the landing log: a part's landing, or an "Update from <base>". */
export const landingSchema = z.object({
  /** Monotonic: the log's order and its page cursor. */
  id: z.number().int().positive(),
  /** Strictly increases on every change, stamped by the core in the same transaction. */
  revision: revisionSchema,
  assemblyId: idSchema,
  kind: z.enum(["part", "base"]),
  /** null for a base update, and once the part is deleted (`partTitle` stays). */
  partId: idSchema.nullable(),
  /** The part's title when it was queued; "" for a base update. */
  partTitle: z.string(),
  status: landingStatusSchema,
  /** Whether this failure counts toward the part's attempts. */
  counted: z.boolean(),
  tipBefore: z.string().nullable(),
  /** The new verified tip once landed. */
  tipAfter: z.string().nullable(),
  /** The part's HEAD that was checked (and landed). */
  partHead: z.string().nullable(),
  /** Files the landing changed on the integration branch. */
  files: z.array(z.string()),
  conflictFiles: z.array(z.string()),
  droppedLines: z.array(droppedLinesSchema),
  droppedLinesTruncated: z.boolean(),
  droppedLinesOmitted: count,
  /** The tail of the output of a failed check. */
  checkTail: z.string().nullable(),
  /** One sentence: why it was refused, held, skipped or interrupted. */
  detail: z.string().nullable(),
  refusalReason: z
    .enum([
      "branch_drift",
      "rewritten_history",
      "dirty",
      "operation_in_progress",
      "conflict_markers",
      "other",
    ])
    .nullable(),
  createdAt: timestampSchema,
  startedAt: timestampSchema.nullable(),
  endedAt: timestampSchema.nullable(),
});
export type Landing = z.infer<typeof landingSchema>;

/**
 * Where a part stands, in this order of precedence: excluded; its landing runs or is queued;
 * held for the user (attention "landing"); not started (blocked by a removed dependency,
 * waiting for dependencies to land, or todo); its last landing conflicted or failed the
 * combined check (also while its agent works on that); working; everything it committed
 * landed; or it has commits not landed.
 */
export const partStateSchema = z.enum([
  "excluded",
  "landing",
  "queued",
  "held",
  "blocked",
  "waiting",
  "todo",
  "conflict",
  "checks_failed",
  "working",
  "landed",
  "unlanded",
]);
export type PartState = z.infer<typeof partStateSchema>;

export const assemblyPartSchema = z.object({
  taskId: idSchema,
  /** Parts of the same assembly that must land before this one starts. */
  dependsOn: z.array(idSchema),
  state: partStateSchema,
  /** Dependencies that have not landed yet ("Waiting for …"). */
  waitingFor: z.array(idSchema),
  /** Dependencies deleted, archived or excluded ("Blocked: … was removed"). */
  removedDependencies: z.array(z.object({ taskId: idSchema, title: z.string() })),
  /** The part's HEAD at its last landing. */
  landedSha: z.string().nullable(),
  /** The verified tip it last merged into its branch. */
  lastSyncedTip: z.string().nullable(),
  /** Commits on its branch the verified tip lacks, including merges ("N commits not landed"). */
  pendingCommits: count,
  /** Counted landing failures in a row; at LANDING_ATTEMPTS it waits for the user. */
  attempts: count,
  excluded: z.boolean(),
  /** Untracked paths its check left behind: never committed, never counted as uncommitted. */
  checkOutputs: z.array(z.string()),
  /** Its newest landing. */
  lastLanding: landingSchema.nullable(),
});
export type AssemblyPart = z.infer<typeof assemblyPartSchema>;

/** Two running parts changed the same file; reported once per pair and file. */
export const partOverlapSchema = z.object({
  partA: idSchema,
  partB: idSchema,
  path: z.string(),
  at: timestampSchema,
});
export type PartOverlap = z.infer<typeof partOverlapSchema>;

export const assemblySchema = z.object({
  /** Strictly increases on every change, stamped by the core in the same transaction. */
  revision: revisionSchema,
  /** The assembly card. */
  taskId: idSchema,
  /** `vataha/<short-id>-<slug>`; it only ever points at a verified commit. */
  integrationBranch: z.string(),
  /** A local branch of the project. */
  baseBranch: z.string(),
  verifiedTip: z.string(),
  /** Vataha's integration folder, detached at the verified tip ("Open integration folder"). */
  folder: z.string(),
  /** Plain text every part's agent gets; the user edits it. */
  contract: z.string(),
  /** Landings wait and syncs stop; the parts keep working. */
  paused: z.boolean(),
  checksMode: checksModeSchema,
  tipCheck: tipCheckSchema,
  /** In creation order. */
  parts: z.array(assemblyPartSchema),
  overlaps: z.array(partOverlapSchema),
  /** When it changed; ordering uses revision. */
  updatedAt: timestampSchema,
});
export type Assembly = z.infer<typeof assemblySchema>;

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
  /** Inherited credentials/config that an isolated account must not reuse. */
  unsetEnv: z.array(z.string()).optional(),
});

export const engineAccountSchema = z.object({
  engineId: engineIdSchema,
  name: nameInput,
  directory: z.string(),
  command: z.string().nullable(),
});
/** Non-secret fields from `claude auth status`; unknown fields are discarded. */
export const claudeAuthStatusSchema = z.object({
  authMethod: z.enum([
    "none",
    "claude.ai",
    "oauth_token",
    "api_key",
    "api_key_helper",
    "third_party",
  ]),
});
export type EngineAccount = z.infer<typeof engineAccountSchema>;

export const newEngineAccountSchema = z
  .object({
    engineId: engineIdSchema,
    name: nameInput,
    command: z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .superRefine(visibleAs("command"))
      .nullable()
      .default(null),
  })
  .strict();
export type NewEngineAccount = z.infer<typeof newEngineAccountSchema>;
export const engineAccountPatchSchema = z
  .object({
    name: nameInput.optional(),
    command: newEngineAccountSchema.shape.command.removeDefault().optional(),
    expectedRevision: revisionSchema,
  })
  .strict()
  .refine(({ expectedRevision: _revision, ...patch }) => hasAnyField(patch), NOTHING_TO_UPDATE);
export type EngineAccountPatch = z.infer<typeof engineAccountPatchSchema>;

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
  account: engineAccountSchema.optional(),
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

/**
 * Which agents get the user's connections: every agent, only agents set to "Work freely"
 * (the engine refuses their tools under "Ask first"), or none (Vataha can't hand it MCP).
 */
export const connectionReachSchema = z.enum(["always", "free-only", "never"]);
export type ConnectionReach = z.infer<typeof connectionReachSchema>;

/** What one driver of an engine does with project rules and the user's connections. */
export const driverCapabilitiesSchema = z.object({
  /** False when the driver never stops to ask, so project rules never reach the engine. */
  followsRules: z.boolean(),
  connections: connectionReachSchema,
});
export type DriverCapabilities = z.infer<typeof driverCapabilitiesSchema>;

/** An engine as the UI sees it. */
export const engineSchema = engineDefinitionSchema.extend({
  enabled: z.boolean().optional(),
  quota: engineQuotaSchema.optional(),
  adapter: adapterProgressSchema.optional(),
  revision: revisionSchema.default(1),
  setup: z
    .object({
      loginCommand: z.string().nullable(),
      shell: z.enum(["posix", "powershell"]),
    })
    .optional(),
  modelDiscovery: z
    .object({
      source: z.enum(["unknown", "curated", "reported"]),
      checkedAt: timestampSchema.nullable(),
      problem: z.string().nullable(),
    })
    .optional(),
  /** True when the launch line could not be verified on this machine's build. */
  experimental: z.boolean(),
  /** null until detection has run. */
  status: engineStatusSchema.nullable(),
  models: z.array(engineChoiceSchema),
  /** For an `exec` engine these are reasoning efforts; `modeSupport` says which a model takes. */
  modes: z.array(engineChoiceSchema),
  /** The driver in use; a setting when `drivers` has more than one. */
  driver: engineDriverSchema,
  /**
   * False when the driver in use (a command line) never stops to ask: Vataha gets no
   * permission requests to decide, so project rules (section 19) never reach the engine under
   * either autonomy, and "Ask first" runs it read-only.
   */
  followsRules: z.boolean(),
  /** False when Vataha's built-in MCP server cannot be handed to the engine. */
  mcp: z.boolean(),
  /** Each of `drivers` with what it does; the UI's sentences read these, never an adapter id. */
  capabilities: z.partialRecord(engineDriverSchema, driverCapabilitiesSchema),
  /** Model id → the mode ids it accepts; a model not listed accepts every mode. */
  modeSupport: z.record(z.string(), z.array(z.string())),
});
export type Engine = z.infer<typeof engineSchema>;

export const engineDriverInputSchema = z.object({
  driver: engineDriverSchema,
  expectedRevision: revisionSchema,
});
export const engineEnabledInputSchema = z
  .object({ enabled: z.boolean(), expectedRevision: revisionSchema })
  .strict();
export const disabledEnginesSchema = z.array(engineIdSchema);
export type EngineDriverInput = z.infer<typeof engineDriverInputSchema>;

// ─── Settings ────────────────────────────────────────────────────────────────────────────

export const settingKeySchema = z.string().regex(/^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/);
export const settingsSchema = z.record(z.string(), z.json());
export const settingsViewSchema = z.object({ revision: revisionSchema }).catchall(z.json());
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

export const browserSessionSchema = z.object({ token: z.string().regex(/^[0-9a-f]{64}$/) });

export const stateSchema = z.object({
  /** The folder this core keeps its data in (VATAHA_DATA_DIR, or its default). */
  dataDir: z.string(),
  projects: z.array(projectSchema),
  agents: z.array(agentSchema),
  tasks: z.array(taskSchema),
  rooms: z.array(roomWithMembersSchema),
  flows: z.array(flowSchema),
  engines: z.array(engineSchema),
  /** Assemblies whose card is not archived (section 22). */
  assemblies: z.array(assemblySchema),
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
    expectedRevision: revisionSchema.optional(),
  })
  .refine(({ expectedRevision: _revision, ...patch }) => hasAnyField(patch), NOTHING_TO_UPDATE);
export const projectPatchRequestSchema = projectPatchSchema.refine(
  (patch) =>
    (patch.setupCommand === undefined && patch.checkCommand === undefined) ||
    patch.expectedRevision !== undefined,
  {
    path: ["expectedRevision"],
    message: "Read the project configuration and send its revision.",
  },
);
export type ProjectPatch = z.infer<typeof projectPatchSchema>;

export const branchesSchema = z.object({
  branches: z.array(z.string()),
  current: z.string().nullable(),
});
export type Branches = z.infer<typeof branchesSchema>;

// ─── API: engines ────────────────────────────────────────────────────────────────────────

const customEngineEnv = z
  .record(z.string().min(1).max(200), z.string().max(L.COMMAND_MAX))
  .default({});

/** A new custom engine: each argument is checked like a command. */
export const customEngineInputSchema = z.object({
  id: engineIdSchema,
  label: nameInput,
  command: commandInput,
  args: z
    .array(z.string().max(L.COMMAND_MAX).superRefine(visibleAs("command")))
    .max(50)
    .default([]),
  env: customEngineEnv,
});
export type CustomEngineInput = z.infer<typeof customEngineInputSchema>;

/**
 * A custom engine as stored. It was checked when it was added, by the rules of that day:
 * read back without the checks added since, so a saved engine is never dropped. Settings
 * warns about an argument today's check would refuse.
 */
export const storedCustomEngineSchema = z.object({
  id: engineIdSchema,
  label: z.string().min(1),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: customEngineEnv,
});

// ─── API: agents ─────────────────────────────────────────────────────────────────────────

export const newAgentSchema = z.object({
  ...agentFields,
  model: agentFields.model.default(null),
  engineMode: agentFields.engineMode.default(null),
  autonomy: agentFields.autonomy.default("ask"),
  instructions: agentFields.instructions.default(""),
  skills: agentSkillsInput.default([]),
  /** Picked by the core when omitted. */
  color: agentFields.color.optional(),
});
export type NewAgent = z.infer<typeof newAgentSchema>;

export const agentPatchSchema = z
  .object(agentFields)
  .partial()
  .extend({ expectedRevision: revisionSchema })
  .refine(({ expectedRevision: _revision, ...fields }) => hasAnyField(fields), NOTHING_TO_UPDATE);
export type AgentPatch = z.infer<typeof agentPatchSchema>;

// ─── API: tasks ──────────────────────────────────────────────────────────────────────────

export const chatImportConflictSchema = z.object({ existingTaskId: idSchema });
export const importedChatSchema = z
  .object({
    source: z.enum(["claude-code", "codex"]),
    sessionId: z.uuid(),
    context: z.string().trim().min(1).max(L.SUMMARY_MAX).superRefine(visibleAs("text")),
  })
  .strict();
export type ImportedChat = z.infer<typeof importedChatSchema>;

export const newTaskSchema = z.object({
  /** Stable for retries of a single creation, including after a lost response. */
  creationKey: idSchema.optional(),
  additionalProjectIds: z
    .array(idSchema)
    .min(1)
    .max(MAX_LINKED_PROJECTS - 1)
    .optional(),
  importedChat: importedChatSchema.optional(),
  issueImportId: idSchema.optional(),
  taskType: taskTypeSchema.optional(),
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
  existingBranch: gitRefInput.optional(),
  issueNumber: z.number().int().positive().optional(),
});
export type NewTask = z.infer<typeof newTaskSchema>;

/** Browser-local draft; empty choices and whitespace are valid while it is being written. */
export const newTaskDraftSchema = z
  .object({
    issueImport: z.object({ id: idSchema, projectId: idSchema }).nullable().optional(),
    issueUrl: z.string().optional(),
    title: z.string().optional(),
    taskType: taskTypeSchema.optional(),
    prompt: z.string().max(L.PROMPT_MAX),
    projectId: idSchema.or(z.literal("")),
    agentId: idSchema.or(z.literal("")),
    isolate: z.boolean(),
    startNow: z.boolean(),
    baseRef: z.string().optional(),
    existingBranch: z.string().optional(),
    reuseBranch: z.boolean().optional(),
    issueNumber: z.string().optional(),
  })
  .strict();
export type NewTaskDraft = z.infer<typeof newTaskDraftSchema>;

export const taskPatchSchema = z
  .object({
    title: titleInput.optional(),
    prompt: promptInput.optional(),
    agentId: idSchema.optional(),
    position: z.number().finite().optional(),
  })
  .refine(hasAnyField, NOTHING_TO_UPDATE);
export type TaskPatch = z.infer<typeof taskPatchSchema>;

export const refreshTaskLaunchSchema = z
  .object({
    handoff: z.string().trim().min(1).max(L.SUMMARY_MAX).optional(),
    expectedSessionId: idSchema,
    agentId: idSchema,
    expectedRevision: revisionSchema,
  })
  .strict();
export type RefreshTaskLaunch = z.infer<typeof refreshTaskLaunchSchema>;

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
export const sendMessageSchema = z.object({
  text: z.string().trim().min(1).max(L.MESSAGE_MAX).superRefine(visibleAs("text")),
});
export type SendMessage = z.infer<typeof sendMessageSchema>;

/**
 * Body of `POST /api/tasks/:id/pull-request`. Omitted fields take `pullRequestDraft(task)`
 * (`src/shared/pull-request.ts`), which the dialog also shows.
 */
export const newPullRequestSchema = z.object({
  expectedRevision: revisionSchema,
  expectedTarget: z.string().optional(),
  title: titleInput.optional(),
  body: z.string().trim().max(L.PULL_REQUEST_BODY_MAX).superRefine(visibleAs("text")).optional(),
  /** The branch to merge into; the draft's base when left out. */
  base: gitRefInput.optional(),
});
export type NewPullRequest = z.infer<typeof newPullRequestSchema>;

/** `GET /api/tasks/:id/pull-request/draft`: what the pull request dialog starts from. */
export const pullRequestDraftSchema = z.object({
  target: z.string().optional(),
  title: z.string(),
  body: z.string(),
  base: z.string(),
});
export type PullRequestDraft = z.infer<typeof pullRequestDraftSchema>;

/**
 * `POST /api/tasks/:id/git/refresh`: the task as saved, and why its pull request could not be
 * read from GitHub (null when it was, or when there is none). Local state is saved either way.
 */
export const gitRefreshSchema = taskSchema.extend({ github: z.string().nullable() });
export type GitRefresh = z.infer<typeof gitRefreshSchema>;

/** Body of `PUT /api/github/token`. Write-only: no route returns it. */
export const githubTokenInputSchema = z.object({
  expectedRevision: revisionSchema,
  token: z
    .string()
    .trim()
    .min(1, "Required")
    .max(L.GITHUB_TOKEN_MAX)
    .regex(/^[\x21-\x7e]+$/, "A token is printable ASCII without spaces"),
});
export type GitHubTokenInput = z.infer<typeof githubTokenInputSchema>;

/** `GET /api/github`, and what the token routes answer. Never the token itself. */
export const githubAuthSchema = z.object({
  revision: revisionSchema,
  /** Where the next GitHub call takes its token from; null when there is none. */
  source: z.enum(["gh", "saved"]).nullable(),
  /** Whether a token is saved in Settings. */
  saved: z.boolean(),
  /** Whether the GitHub CLI is installed. */
  ghInstalled: z.boolean(),
});
export type GitHubAuth = z.infer<typeof githubAuthSchema>;

/** `before` is an item seq; pages go backwards from the newest item. */
export const itemsQuerySchema = pageQuery(z.coerce.number().int().nonnegative());
export type ItemsQuery = z.infer<typeof itemsQuerySchema>;

export const itemsPageSchema = z.object({ items: z.array(itemSchema), hasMore: z.boolean() });
export type ItemsPage = z.infer<typeof itemsPageSchema>;

export const taskSearchQuerySchema = z
  .object({
    query: z.string().trim().min(1).max(256),
    before: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();
export type TaskSearchQuery = z.infer<typeof taskSearchQuerySchema>;
export const taskSearchPageSchema = z.object({
  matches: z.array(z.object({ itemId: idSchema, seq: count, snippet: z.string().max(440) })),
  nextBefore: count.nullable(),
});
export type TaskSearchPage = z.infer<typeof taskSearchPageSchema>;
export const itemContextSchema = itemsPageSchema.extend({ hasLater: z.boolean() });
export type ItemContext = z.infer<typeof itemContextSchema>;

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
  /** The commit displayed; null before a workspace exists. Race diffs use this exact commit. */
  headSha: z.string().nullable(),
  /** false outside git or with isolation "none": there is nothing to compare against. */
  comparable: z.boolean(),
  baseSha: z.string().nullable(),
  files: z.array(changedFileSchema),
  /** Unified diff against baseSha, untracked files included. */
  diff: z.string(),
});
export type Changes = z.infer<typeof changesSchema>;

// ─── API: requests ───────────────────────────────────────────────────────────────────────

export const exitPlanInputSchema = z.object({ plan: z.string().trim().min(1) });

/** null rejects the request. */
export const permissionAnswerSchema = z.object({
  optionId: z.string().min(1).nullable(),
  expectedRevision: revisionSchema.optional(),
  expectedPlanText: z.string().optional(),
});
export type PermissionAnswer = z.infer<typeof permissionAnswerSchema>;

export const questionAnswerSchema = z.object({
  answer: z.string().trim().min(1).max(L.MESSAGE_MAX).superRefine(visibleAs("text")),
});
export type QuestionAnswer = z.infer<typeof questionAnswerSchema>;

export const proposalAnswerSchema = z.discriminatedUnion("decision", [
  /** Performs the items in order; stops at the first one that fails. */
  z
    .object({
      decision: z.literal("apply"),
      expectedRevision: revisionSchema,
      /** The items as the user edited, removed and reordered them; the proposed ones when omitted. */
      items: setupItemsInput.optional(),
      /** For a break down: the run-in-order switch; the proposed value when omitted. */
      runInOrder: z.boolean().optional(),
    })
    .superRefine((answer, ctx) => uniqueRefs(answer.items ?? [], ctx)),
  /** Creates nothing. */
  z.object({ decision: z.literal("dismiss"), expectedRevision: revisionSchema }),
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
export const postRoomMessageSchema = revisionInputSchema.extend({
  text: z.string().trim().min(1).max(L.ROOM_MESSAGE_MAX).superRefine(visibleAs("text")),
});
export type PostRoomMessage = z.infer<typeof postRoomMessageSchema>;

export const addRoomMemberSchema = revisionInputSchema.extend({
  taskId: idSchema,
  /** Defaults to the agent's name, made unique within the room. */
  handle: handleInput.optional(),
});
export type AddRoomMember = z.infer<typeof addRoomMemberSchema>;

export const pauseRoomSchema = revisionInputSchema.extend({
  reason: z.string().trim().max(200).optional(),
});
export type PauseRoom = z.infer<typeof pauseRoomSchema>;

// ─── API: flows ──────────────────────────────────────────────────────────────────────────

export const newFlowSchema = z.object({ name: nameInput, graph: flowGraphInputSchema });
export type NewFlow = z.infer<typeof newFlowSchema>;

export const flowPatchSchema = revisionInputSchema
  .extend({
    name: nameInput.optional(),
    graph: flowGraphInputSchema.optional(),
  })
  .refine((patch) => patch.name !== undefined || patch.graph !== undefined, NOTHING_TO_UPDATE);
export type FlowPatch = z.infer<typeof flowPatchSchema>;

export const runFlowSchema = z.object({
  whatIfOf: idSchema.optional(),
  roomBrief: roomBriefSchema.optional(),
  expectedRevision: revisionSchema.optional(),
  budget: flowBudgetSchema.optional(),
  projectId: idSchema,
  goal: promptInput,
  baseRef: gitRefInput.optional(),
});
export type RunFlow = z.infer<typeof runFlowSchema>;

/** Approving a gate; the note is passed to the next block. */
export const approveGateSchema = revisionInputSchema.extend({
  note: z.string().trim().max(L.SUMMARY_MAX).optional(),
});
export type ApproveGate = z.infer<typeof approveGateSchema>;
export const pauseFlowSchema = revisionInputSchema.extend({ paused: z.boolean() });
export type PauseFlow = z.infer<typeof pauseFlowSchema>;
export const requestChangesSchema = revisionInputSchema.extend({
  note: z.string().trim().min(1, "Describe the changes you want.").max(L.SUMMARY_MAX),
});
export type RequestChanges = z.infer<typeof requestChangesSchema>;

export const flowRunViewSchema = z.object({ run: flowRunSchema, events: z.array(flowEventSchema) });
export type FlowRunView = z.infer<typeof flowRunViewSchema>;

/** Saved run history, newest first; before is the last run id of the preceding page. */
export const flowRunListQuerySchema = z.object({
  flowId: idSchema.optional(),
  taskId: idSchema.optional(),
  before: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type FlowRunListQuery = z.infer<typeof flowRunListQuerySchema>;
export const flowRunListSchema = z.object({
  runs: z.array(flowRunSchema),
  before: idSchema.nullable(),
});
export type FlowRunList = z.infer<typeof flowRunListSchema>;

/** Structural graph refusals returned by save and run. */
export const flowProblemsSchema = z.object({ problems: z.array(z.string()) });

/** A race's winner (a contender task id), or the way on (an edge label or block name). */
export const pickFlowSchema = revisionInputSchema
  .extend({
    taskId: idSchema.optional(),
    headSha: z
      .string()
      .regex(/^[a-f0-9]{40,64}$/)
      .optional(),
    baseSha: z
      .string()
      .regex(/^[a-f0-9]{40,64}$/)
      .optional(),
    branch: z.string().trim().min(1).max(L.NAME_MAX).optional(),
  })
  .refine((p) => (p.taskId === undefined) !== (p.branch === undefined), "Give taskId or branch")
  .refine(
    (p) => p.taskId === undefined || (p.headSha !== undefined && p.baseSha !== undefined),
    "A contender needs the head and comparison base shown in Changes",
  );
export type PickFlow = z.infer<typeof pickFlowSchema>;

/**
 * Input of the `finish` tool, and of the `<finish>{json}</finish>` block an engine without
 * MCP ends its final message with (section 10).
 */
export const finishInputSchema = z.object({
  summary: z.string().trim().min(1).max(L.SUMMARY_MAX),
  outcome: z.string().trim().min(1).max(L.OUTCOME_MAX).optional(),
  next: z.string().trim().min(1).max(L.NAME_MAX).optional(),
  verdict: verdictSchema.optional(),
  data: flatDataSchema
    .refine(
      (d) => new TextEncoder().encode(JSON.stringify(d)).length <= L.FINISH_DATA_MAX_BYTES,
      `data must be at most ${L.FINISH_DATA_MAX_BYTES} bytes as JSON`,
    )
    .optional(),
});
export type FinishInput = z.infer<typeof finishInputSchema>;

/**
 * One moment of a run for the replay (section 17): a runner decision, a status change of
 * one of its hidden tasks, or a room message (who to whom, never its text).
 */
export const flowReplayEntrySchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("flow"), at: timestampSchema, event: flowEventSchema }),
  z.object({ source: z.literal("task"), at: timestampSchema, event: taskEventSchema }),
  z.object({
    source: z.literal("room"),
    at: timestampSchema,
    messageId: z.number().int().positive(),
    senderTaskId: idSchema.nullable(),
    mentions: z.array(idSchema),
  }),
]);
export type FlowReplayEntry = z.infer<typeof flowReplayEntrySchema>;

/** `before` is the cursor of the previous page; pages go backwards from the newest entry. */
export const flowReplayQuerySchema = z.object({
  before: z.string().max(100).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(L.FLOW_REPLAY_PAGE_MAX)
    .default(L.FLOW_REPLAY_PAGE_DEFAULT),
});
export type FlowReplayQuery = z.infer<typeof flowReplayQuerySchema>;

/** One page, oldest first; `before` fetches the page before it, null on the first page. */
export const flowReplayPageSchema = z.object({
  entries: z.array(flowReplayEntrySchema),
  before: z.string().nullable(),
});
export type FlowReplayPage = z.infer<typeof flowReplayPageSchema>;

// ─── API: assemblies (section 22) ────────────────────────────────────────────────────────

const contractInput = z.string().trim().max(L.CONTRACT_MAX).superRefine(visibleAs("text"));

/** One part of a new assembly; `ref` names it within the request, for `dependsOn`. */
export const newAssemblyPartSchema = z.object({
  ref: setupRefSchema,
  /** Derived from the prompt when omitted. */
  title: titleInput.optional(),
  prompt: promptInput,
  /** Defaults to the source task's agent. */
  agentId: idSchema.optional(),
  /** Refs of parts of this request that must land before this one starts. */
  dependsOn: z.array(setupRefSchema).max(L.ASSEMBLY_PARTS_MAX).default([]),
});
export type NewAssemblyPart = z.infer<typeof newAssemblyPartSchema>;

/**
 * `POST /api/assemblies`: a task becomes an assembly of parts. The source task's title and
 * prompt become the card's; the source task itself is left as it is.
 */
export const newAssemblySchema = z
  .object({
    sourceTaskId: idSchema,
    /** A local branch; defaults to the branch the project's folder has checked out. */
    baseBranch: gitRefInput.optional(),
    contract: contractInput.default(""),
    parts: z.array(newAssemblyPartSchema).min(1).max(L.ASSEMBLY_PARTS_MAX),
    /** Start every part without dependencies once the check on the base passed. */
    start: z.boolean().default(false),
  })
  .superRefine((input, ctx) => {
    const refs = new Set<string>();
    for (const [index, part] of input.parts.entries()) {
      if (refs.has(part.ref)) {
        ctx.addIssue({
          code: "custom",
          path: ["parts", index, "ref"],
          message: `Two parts are named "${part.ref}"`,
        });
      }
      refs.add(part.ref);
    }
    for (const [index, part] of input.parts.entries()) {
      for (const dep of part.dependsOn) {
        const problem =
          dep === part.ref
            ? "A part cannot depend on itself"
            : refs.has(dep)
              ? null
              : `No part is named "${dep}"`;
        if (problem)
          ctx.addIssue({ code: "custom", path: ["parts", index, "dependsOn"], message: problem });
      }
    }
    const cycle = dependencyCycle(input.parts.map((p) => ({ id: p.ref, dependsOn: p.dependsOn })));
    if (cycle) {
      ctx.addIssue({
        code: "custom",
        path: ["parts"],
        message: `These parts wait for each other: ${cycle.join(" → ")}`,
      });
    }
  });
export type NewAssembly = z.infer<typeof newAssemblySchema>;

/** `PATCH /api/assemblies/:id`. */
export const assemblyPatchSchema = z
  .object({
    /** Refused with 409 if the assembly changed since this revision was read. */
    expectedRevision: revisionSchema,
    contract: contractInput.optional(),
    /** Pause integration: landings wait and syncs stop; parts keep working. */
    paused: z.boolean().optional(),
    /** "none" is "Start without combined checks". */
    checksMode: checksModeSchema.optional(),
  })
  .refine(({ expectedRevision: _, ...patch }) => hasAnyField(patch), NOTHING_TO_UPDATE);
export type AssemblyPatch = z.infer<typeof assemblyPatchSchema>;

/** `POST /api/assemblies/:id/parts/:partId/approve`: 409 unless both still match. */
export const approveAssemblyPartSchema = z.object({
  landingId: z.number().int().positive(),
  partHead: z.string().min(1),
});
export type ApproveAssemblyPart = z.infer<typeof approveAssemblyPartSchema>;

/** `PATCH /api/assemblies/:id/parts/:partId`: "Remove dependency" sends the rest. */
export const assemblyPartPatchSchema = revisionInputSchema.extend({
  dependsOn: z.array(idSchema).max(L.ASSEMBLY_PARTS_MAX),
});
export type AssemblyPartPatch = z.infer<typeof assemblyPartPatchSchema>;

/** `POST /api/assemblies/:id/update-base`: the snapshot the user reviewed. */
export const updateAssemblyBaseSchema = revisionInputSchema.extend({
  expectedTip: z.string().min(1),
});
export type UpdateAssemblyBase = z.infer<typeof updateAssemblyBaseSchema>;

/** Part mutations use the same reviewed assembly snapshot as a base update. */
export const adoptAssemblyBranchSchema = updateAssemblyBaseSchema.extend({
  expectedBranch: z.string().min(1),
  partHead: z.string().min(1),
});
export type AdoptAssemblyBranch = z.infer<typeof adoptAssemblyBranchSchema>;

export const queuedAssemblyConsentSchema = updateAssemblyBaseSchema.extend({
  queuedRevision: revisionSchema,
  validated: z.boolean(),
});

/** `before` is a landing id; pages go backwards from the newest landing. */
export const landingsQuerySchema = pageQuery(z.coerce.number().int().positive());
export type LandingsQuery = z.infer<typeof landingsQuerySchema>;

export const landingsPageSchema = z.object({
  landings: z.array(landingSchema),
  hasMore: z.boolean(),
});
export type LandingsPage = z.infer<typeof landingsPageSchema>;

/**
 * `GET /api/assemblies/:id/finish`: whether each way of finishing is possible now, and what
 * its confirm and dialog show. `blocked` is null, or one sentence saying why not.
 */
export const finishPreviewSchema = z.object({
  /** Commits on the integration branch the base lacks. */
  commits: count,
  /** Merge into the base in the project's own folder (`git merge --ff-only`). */
  merge: z.object({ blocked: z.string().nullable() }),
  /** Push the integration branch and open a pull request; the title and body to start from. */
  pullRequest: z.object({ blocked: z.string().nullable(), title: z.string(), body: z.string() }),
});
export type FinishPreview = z.infer<typeof finishPreviewSchema>;

/** `POST /api/assemblies/:id/finish`. */
export const finishAssemblySchema = z.discriminatedUnion("way", [
  z.object({ way: z.literal("merge"), expectedTip: z.string().min(1) }),
  z.object({
    way: z.literal("pull_request"),
    expectedTip: z.string().min(1),
    title: titleInput.optional(),
    body: z.string().trim().max(L.PULL_REQUEST_BODY_MAX).superRefine(visibleAs("text")).optional(),
  }),
]);
export type FinishAssembly = z.infer<typeof finishAssemblySchema>;

// ─── API: setup chat ─────────────────────────────────────────────────────────────────────

export const setupViewSchema = z.object({
  session: sessionSchema.nullable(),
  items: z.array(itemSchema),
  hasMore: z.boolean().default(false),
  /** Latest turn, including a completed one; a notice-only session has none. */
  turn: turnSchema.nullable().default(null),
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

export const roomPostInputSchema = revisionInputSchema
  .extend({
    text: z
      .string()
      .trim()
      .min(1, "Write the message in text")
      .max(L.ROOM_MESSAGE_MAX)
      .superRefine(visibleAs("text"))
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
  })
  .strip();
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

// ─── Notes ───────────────────────────────────────────────────────────────────────────────
// Project notes (section 20): short facts about a project, tied to files. The same input
// schema serves the HTTP API and the note_add MCP tool, so its descriptions are written for
// the agent.

export const noteKindSchema = z.enum(["fact", "decision", "caution", "module"]);
export type NoteKind = z.infer<typeof noteKindSchema>;

export const noteAuthorSchema = z.enum(["agent", "user"]);
export type NoteAuthor = z.infer<typeof noteAuthorSchema>;

/**
 * Computed when notes are read, never stored: `fresh` when every file still has the hash it
 * was checked at, `stale` when one differs or is gone, `unchecked` when one cannot be read.
 */
export const noteFreshnessSchema = z.enum(["fresh", "stale", "unchecked"]);
export type NoteFreshness = z.infer<typeof noteFreshnessSchema>;

/**
 * A file a note is about: relative to the project folder, with `/` separators, and the
 * sha-256 (hex) of its bytes when the note was checked, CRLF read as LF.
 */
export const noteRefSchema = z.object({
  path: z.string(),
  line: z.number().int().positive().optional(),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type NoteRef = z.infer<typeof noteRefSchema>;

export const noteSchema = z.object({
  id: idSchema,
  revision: revisionSchema,
  projectId: idSchema,
  kind: noteKindSchema,
  title: z.string(),
  body: z.string(),
  refs: z.array(noteRefSchema),
  author: noteAuthorSchema,
  /** The task whose agent wrote it; null for the user's notes and once that task is deleted. */
  sourceTaskId: idSchema.nullable(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Note = z.infer<typeof noteSchema>;

/** A note as the API answers it. */
export const noteViewSchema = noteSchema.extend({ freshness: noteFreshnessSchema });
export type NoteView = z.infer<typeof noteViewSchema>;

/**
 * What makes two notes "the same": the title in NFC, trimmed, whitespace collapsed and case
 * folded through upper case, so "Straße" and "STRASSE" or "σοφος" and "σοφοσ" are one title.
 */
export const noteTitleKey = (title: string) =>
  title.normalize("NFC").trim().replace(/\s+/g, " ").toUpperCase().toLowerCase();

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

const noteTitleInput = z
  .string()
  .trim()
  .min(1, "Write a title")
  .max(L.TITLE_MAX)
  .refine((t) => !/[\r\n\t]/.test(t), "Write the title on one line")
  .superRefine(visibleAs("line"))
  .describe("One line that states the point, e.g. 'Task status is derived only in tasks.ts'.");

const noteBodyInput = z
  .string()
  .overwrite((t) => t.replace(/\r\n?/g, "\n"))
  .trim()
  .refine((t) => utf8Bytes(t) <= L.NOTE_BODY_MAX_BYTES, `Keep the text within 2 KB`)
  .superRefine(visibleAs("text"))
  .describe("The details the next agent needs, at most 2 KB.");

/** A ref as the user or an agent writes it; the core adds the hash. */
const noteRefInput = z.object({
  path: z
    .string()
    // Before trimming, so a tab or a line break anywhere is refused.
    .superRefine(visibleAs("line"))
    .trim()
    .min(1)
    .max(L.PATH_MAX)
    .describe("A file in the project, relative to the project folder."),
  line: z.number().int().min(1).optional().describe("A line in that file, when it matters."),
});

export type NoteRefInput = z.infer<typeof noteRefInput>;

const noteRefsInput = z
  .array(noteRefInput)
  .max(L.NOTE_REFS_MAX)
  .describe(`The files the note is about, at most ${L.NOTE_REFS_MAX}.`);

const FACT_NEEDS_REF = "A fact needs at least one file in refs";

/** Body of POST /api/projects/:id/notes and input of the note_add MCP tool. */
export const noteInputSchema = z
  .object({
    kind: noteKindSchema.describe(
      "fact: how the code works; decision: a choice made and why; caution: a trap to avoid; module: what a part of the project is for.",
    ),
    title: noteTitleInput,
    body: noteBodyInput.default(""),
    refs: noteRefsInput.default([]),
  })
  .refine((n) => n.kind !== "fact" || n.refs.length > 0, {
    message: FACT_NEEDS_REF,
    path: ["refs"],
  });
export type NoteInput = z.infer<typeof noteInputSchema>;

/** Body of PATCH /api/notes/:id. A fact still needs a file afterwards. */
export const notePatchSchema = z
  .object({
    expectedRevision: revisionSchema,
    kind: noteKindSchema.optional(),
    title: noteTitleInput.optional(),
    body: noteBodyInput.optional(),
    refs: noteRefsInput.optional(),
  })
  .refine(({ expectedRevision: _revision, ...patch }) => hasAnyField(patch), NOTHING_TO_UPDATE);
export type NotePatch = z.infer<typeof notePatchSchema>;
export const noteUpdateInputSchema = z
  .object({ ...notePatchSchema.shape, id: idSchema })
  .refine(
    ({ id: _id, expectedRevision: _revision, ...patch }) => hasAnyField(patch),
    NOTHING_TO_UPDATE,
  );

/** Query of GET /api/projects/:id/notes: words searched in titles, text and files. */
export const notesQuerySchema = z.object({ query: z.string().trim().max(L.TITLE_MAX).optional() });
export type NotesQuery = z.infer<typeof notesQuerySchema>;

/** Input of the note_list MCP tool. */
export const noteListInputSchema = z.object({
  paths: z
    .array(z.string().trim().min(1).max(L.PATH_MAX))
    .max(L.NOTE_REFS_MAX)
    .optional()
    .describe("Only notes about files at or under these paths, relative to the project folder."),
  query: z
    .string()
    .trim()
    .max(L.TITLE_MAX)
    .optional()
    .describe("Only notes whose title, text or files contain these words."),
});
export type NoteListInput = z.infer<typeof noteListInputSchema>;

// ─── API: settings ───────────────────────────────────────────────────────────────────────

export const settingValueSchema = z.object({ value: z.json(), expectedRevision: revisionSchema });
export type SettingValue = z.infer<typeof settingValueSchema>;

// ─── API: advisor (section 16) ───────────────────────────────────────────────────────────

export const advisorDaysSchema = z.union([z.literal(7), z.literal(30)]);
export type AdvisorDays = z.infer<typeof advisorDaysSchema>;

/** Query of `GET /api/advisor`. */
export const advisorQuerySchema = z.object({
  projectId: idSchema,
  days: z
    .enum(["7", "30"], "Use 7 or 30")
    .default("7")
    .transform((d) => (d === "30" ? 30 : 7) as AdvisorDays),
});
export type AdvisorQuery = z.infer<typeof advisorQuerySchema>;

/**
 * One measured number. `value` is null when it cannot be computed (no usage reported, no
 * checks configured, nothing happened yet) and `reason` then says why; it is never a zero
 * standing in for "unknown". With a value, `reason` may carry a caveat ("2 finished tasks
 * reported no usage"). `sample` is how many things the value is computed from.
 */
export const figureSchema = z.object({
  value: z.number().nullable(),
  reason: z.string().nullable(),
  sample: count,
});
export type Figure = z.infer<typeof figureSchema>;

export const tipRuleSchema = z.enum([
  "waiting_on_you",
  "review_backlog",
  "checks_fail_first",
  "rework",
  "cost_outlier",
  "file_overlap",
  "earned_autonomy",
]);
export type TipRule = z.infer<typeof tipRuleSchema>;

export const tipSubjectKindSchema = z.enum(["project", "agent", "task", "flow", "block"]);

/** `<rule>:<subject kind>:<subject>`; stable, so a dismissal sticks. */
export const tipIdSchema = z
  .string()
  .max(200)
  .regex(
    new RegExp(
      `^(${tipRuleSchema.options.join("|")}):(${tipSubjectKindSchema.options.join("|")}):[A-Za-z0-9+_-]{1,120}$`,
    ),
    "Not a tip id",
  );

export const tipActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("set_agent_autonomy"),
    agentId: idSchema,
    autonomy: z.literal("free"),
  }),
  /** Navigation in the UI; no route performs it. */
  z.object({ type: z.literal("open"), route: z.string(), label: z.string() }),
]);
export type TipAction = z.infer<typeof tipActionSchema>;

export const tipSchema = z.object({
  id: tipIdSchema,
  rule: tipRuleSchema,
  severity: z.enum(["info", "warning"]),
  /** One sentence that states the number. */
  title: z.string(),
  /** The raw numbers behind the title (durations in ms, shares 0–1). */
  evidence: z.record(z.string(), z.union([z.number(), z.string()])),
  subject: z.object({ kind: tipSubjectKindSchema, id: z.string() }),
  action: tipActionSchema,
});
export type Tip = z.infer<typeof tipSchema>;

/** `GET /api/advisor`: the four figures of the screen and the tips, most serious first. */
export const advisorViewSchema = z.object({
  projectId: idSchema,
  days: advisorDaysSchema,
  computedAt: timestampSchema,
  metrics: z.object({
    /** Milliseconds tasks spent in Needs you during the period. */
    waitedForYou: figureSchema,
    /** Tasks in Review now (flow blocks left out). */
    inReviewNow: figureSchema,
    /** Share (0–1) of checked tasks whose first check round passed. */
    checksPassedFirstTime: figureSchema,
    /** Median tokens of the tasks finished in the period that reported usage. */
    tokensPerFinishedTask: figureSchema,
    /** Tasks marked done in the period. */
    finishedTasks: count,
  }),
  /** Dismissed tips are left out. */
  tips: z.array(tipSchema),
  /** False below ADVISOR_ENOUGH_FINISHED finished tasks: "Not enough finished work yet". */
  enoughData: z.boolean(),
});
export type AdvisorView = z.infer<typeof advisorViewSchema>;

/** One agent's record over ADVISOR_RECORD_DAYS, across projects (`GET /api/advisor/agents`). */
export const agentRecordSchema = z.object({
  agentId: idSchema,
  days: count,
  finishedTasks: count,
  /** Share (0–1) of its checked tasks whose first check round passed. */
  checksPassedFirstTime: figureSchema,
  /** Median wall-clock time of its completed turns, in ms. */
  medianTurnMs: figureSchema,
  /** Median tokens per finished task, over the tasks that reported usage. */
  tokensPerFinishedTask: figureSchema,
  permissionsAsked: count,
  permissionsRefused: count,
  /** Whether `earned_autonomy` holds now. */
  earnedAutonomy: z.boolean(),
  /** The `earned_autonomy` tip, when it holds and was not dismissed. */
  tip: tipSchema.nullable(),
});
export type AgentRecord = z.infer<typeof agentRecordSchema>;

/** `POST /api/advisor/tips/:id/apply`: the changed agent and the request that undoes it. */
export const applyTipResultSchema = z.object({
  agent: agentSchema,
  undo: z.object({
    method: z.literal("PATCH"),
    path: z.string(),
    body: z.object({ autonomy: autonomySchema, expectedRevision: revisionSchema }),
  }),
});
export type ApplyTipResult = z.infer<typeof applyTipResultSchema>;

/** `POST /api/advisor/tips/:id/dismiss`: hidden until `until`. */
export const dismissTipResultSchema = z.object({ id: tipIdSchema, until: timestampSchema });
export type DismissTipResult = z.infer<typeof dismissTipResultSchema>;

// ─── WebSocket ───────────────────────────────────────────────────────────────────────────

/** Close code when the first frame is not a valid auth frame; clients must not reconnect. */
export const WS_UNAUTHORIZED = 4401;

export const clientFrameSchema = z.discriminatedUnion("t", [
  /** Must be the first frame; anything else closes the socket. */
  z.object({ t: z.literal("auth"), token: z.string() }),
  z.object({ t: z.literal("watch"), sessionId: idSchema }),
  z.object({ t: z.literal("unwatch"), sessionId: idSchema }),
  z.object({ t: z.literal("watch.task"), taskId: idSchema, watchId: idSchema }),
  z.object({ t: z.literal("unwatch.task"), taskId: idSchema }),
]);
export type ClientFrame = z.infer<typeof clientFrameSchema>;

/**
 * Bus events, sent to clients as frames. `item.upsert`, `item.delta` and `turn.updated`
 * belong to a session and go only to clients watching it; every other event goes to all.
 * An `item.upsert` for an item always precedes its deltas.
 */
export const busEventFrameSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("task.updated"), task: taskSchema }),
  z.object({
    t: z.literal("task.git.updated"),
    taskId: idSchema,
    git: taskGitSchema.nullable(),
    pullRequest: pullRequestSchema.nullable(),
  }),
  z.object({ t: z.literal("task.read"), taskId: idSchema, readState: taskReadStateSchema }),
  z.object({ t: z.literal("task.removed"), taskId: idSchema }),
  z.object({ t: z.literal("saved.messages.updated"), taskId: idSchema, revision: revisionSchema }),
  z.object({ t: z.literal("item.upsert"), item: itemSchema }),
  z.object({
    t: z.literal("item.delta"),
    sessionId: idSchema,
    itemId: idSchema,
    /** Text appended to an agent_message or agent_thought. */
    delta: z.string(),
  }),
  z.object({ t: z.literal("turn.updated"), turn: turnSchema }),
  /** The setup session was created or reset; read its new identity and history. */
  z.object({ t: z.literal("setup.changed") }),
  z.object({ t: z.literal("room.updated"), room: roomWithMembersSchema }),
  z.object({ t: z.literal("room.message"), message: roomMessageSchema }),
  z.object({ t: z.literal("room.removed"), roomId: idSchema }),
  z.object({ t: z.literal("flow.updated"), flow: flowSchema }),
  z.object({ t: z.literal("flow.removed"), flowId: idSchema }),
  z.object({ t: z.literal("flow_run.updated"), run: flowRunSchema }),
  /** An assembly, its parts or its check changed. It goes with its card's `task.removed`. */
  z.object({ t: z.literal("assembly.updated"), assembly: assemblySchema }),
  /** A landing was queued, started or ended (the landing log). */
  z.object({ t: z.literal("landing.updated"), landing: landingSchema }),
  z.object({ t: z.literal("engine.updated"), engine: engineSchema }),
  z.object({ t: z.literal("engine.removed"), engineId: z.string() }),
  z.object({ t: z.literal("project.updated"), project: projectSchema }),
  z.object({ t: z.literal("project.removed"), projectId: idSchema }),
  /** A note of this project was added, changed or deleted: fetch its notes again. */
  z.object({ t: z.literal("notes.updated"), projectId: idSchema }),
  z.object({ t: z.literal("agent.updated"), agent: agentSchema }),
  z.object({ t: z.literal("agent.removed"), agentId: idSchema }),
]);
export type BusEventFrame = z.infer<typeof busEventFrameSchema>;
export type BusEventName = BusEventFrame["t"];
export type BusEventPayload<E extends BusEventName> = Omit<Extract<BusEventFrame, { t: E }>, "t">;

export const serverFrameSchema = z.discriminatedUnion("t", [
  ...busEventFrameSchema.options,
  /** A task watch covers every session, including sessions created after subscribing. */
  z.object({ t: z.literal("task.watched"), taskId: idSchema, watchId: idSchema }),
  z.object({ t: z.literal("task.event"), taskId: idSchema, event: busEventFrameSchema }),
  /** Sent once the auth frame is accepted. */
  z.object({ t: z.literal("ready") }),
  /** Sent before the server closes the socket, or for a frame it could not read. */
  z.object({ t: z.literal("error"), error: z.string() }),
]);
export type ServerFrame = z.infer<typeof serverFrameSchema>;
