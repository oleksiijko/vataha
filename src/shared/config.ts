// Shapes of section 19 (docs/ARCHITECTURE.md): project configuration, permission rules,
// per-project limits, per-agent launch settings, connection access, export and import.
// Like contracts.ts, request schemas trim and enforce caps; read schemas are lenient.

import { z } from "zod";
import {
  agentColorSchema,
  autonomySchema,
  commandInput,
  engineIdSchema,
  flowGraphSchema,
  idSchema,
  nameInput,
  timestampSchema,
  visibleAs,
} from "./contracts";
import { findHiddenChar } from "./hidden-chars";
import * as L from "./limits";
import { revisionSchema } from "./revision";

// ─── Limits ──────────────────────────────────────────────────────────────────────────────

export type Limits = typeof L.DEFAULT_LIMITS;
export type LimitKey = keyof Limits;
export const LIMIT_KEYS = Object.keys(L.DEFAULT_LIMITS) as LimitKey[];

/** How the UI and the review card name each limit. */
export const LIMIT_LABELS: Record<LimitKey, string> = {
  maxWorkingTasks: "Tasks working at once",
  taskTokenBudget: "Token budget per task",
  checkRounds: "Check rounds",
  checkTimeoutMs: "Check time limit",
  roomMaxDepth: "Room wake depth",
  roomWakesPerHour: "Room wakes per hour",
  flowMaxSteps: "Flow steps",
};

const limitInput = (key: LimitKey) =>
  z.number().int().min(L.LIMIT_RANGES[key][0]).max(L.LIMIT_RANGES[key][1]);

/** Limits a project sets; the ones it leaves out keep their default. */
export const limitsInputSchema = z
  .object({
    maxWorkingTasks: limitInput("maxWorkingTasks").optional(),
    /** null turns the budget off. */
    taskTokenBudget: limitInput("taskTokenBudget").nullable().optional(),
    checkRounds: limitInput("checkRounds").optional(),
    checkTimeoutMs: limitInput("checkTimeoutMs").optional(),
    roomMaxDepth: limitInput("roomMaxDepth").optional(),
    roomWakesPerHour: limitInput("roomWakesPerHour").optional(),
    flowMaxSteps: limitInput("flowMaxSteps").optional(),
  })
  .strict();
export type LimitsInput = z.infer<typeof limitsInputSchema>;

export const limitsSchema = z.object({
  maxWorkingTasks: z.number(),
  taskTokenBudget: z.number().nullable(),
  checkRounds: z.number(),
  checkTimeoutMs: z.number(),
  roomMaxDepth: z.number(),
  roomWakesPerHour: z.number(),
  flowMaxSteps: z.number(),
});

// ─── Globs and branch names ──────────────────────────────────────────────────────────────

/** A glob relative to the project: "/" separators, no "..", nothing absolute. */
export const projectGlobInput = z
  .string()
  .trim()
  .min(1)
  .max(L.PATH_MAX)
  .refine((g) => !g.includes("\\"), "Use / as the separator")
  .superRefine(visibleAs("line"))
  .refine((g) => !/^\/|^[A-Za-z]:/.test(g), "Use a path relative to the project")
  .refine((g) => !g.split("/").includes(".."), "Stay inside the project: no ..");

/**
 * git check-ref-format's rules for a branch name, checked without git: no "..", "@{", "//",
 * spaces or ~^:?*[\; no part starting with "." or ending with ".lock". Stricter than git: no
 * character a branch list would not show (hidden-chars.ts, kind `command`).
 */
export function isSafeBranchName(name: string): boolean {
  if (name === "" || name.length > 200 || name === "@") return false;
  if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/") || name.endsWith(".")) {
    return false;
  }
  if (/[ ~^:?*[\\]|\.\.|@\{|\/\//.test(name) || findHiddenChar(name, "command")) return false;
  return name.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".lock"));
}

export const DEFAULT_BRANCH_TEMPLATE = "vataha/{slug}-{id}";

/** `{slug}` and `{id}` filled in. */
export function renderBranchTemplate(template: string, slug: string, id: string): string {
  return template.replaceAll("{slug}", slug).replaceAll("{id}", id);
}

export const branchTemplateInput = z
  .string()
  .trim()
  .min(1)
  .max(L.BRANCH_TEMPLATE_MAX)
  .refine((t) => t.includes("{id}"), "Include {id}, so every task gets its own branch")
  .refine(
    (t) => t.replaceAll("{slug}", "").replaceAll("{id}", "").match(/[{}]/) === null,
    "The only placeholders are {slug} and {id}",
  )
  .refine(
    (t) => isSafeBranchName(renderBranchTemplate(t, "fix-login", "a1b2c3")),
    "This would not be a valid git branch name",
  );

// ─── Permission rules ────────────────────────────────────────────────────────────────────

export const ruleKindSchema = z.enum(["read", "edit", "execute", "fetch", "other"]);
export type RuleKind = z.infer<typeof ruleKindSchema>;
export const ruleDecisionSchema = z.enum(["allow", "deny", "ask"]);
export type RuleDecision = z.infer<typeof ruleDecisionSchema>;

/**
 * Section 19. The first matching rule wins. `command` is compared word for word with the
 * whole command; a last word `*` allows any arguments after the words before it (an allow
 * rule `["bun", "test", "*"]` reads "allows any arguments after `bun test`"). `path` is a
 * glob inside the project. The core refuses rules that could never match as written or would
 * allow more than they say (see `ruleProblem` in core/policy).
 */
export const permissionRuleSchema = z
  .object({
    /** No agent: every agent in the project. Matched by name, ignoring case. */
    scope: z.object({ agent: nameInput.optional() }).strict().default({}),
    match: z
      .object({
        kind: ruleKindSchema.optional(),
        command: z
          .array(z.string().min(1).max(L.COMMAND_MAX).superRefine(visibleAs("command")))
          .min(1)
          .max(L.RULE_ARGV_MAX)
          .optional(),
        path: projectGlobInput.optional(),
      })
      .strict(),
    decision: ruleDecisionSchema,
  })
  .strict();
export type PermissionRule = z.infer<typeof permissionRuleSchema>;

// ─── The project file and the project's configuration ────────────────────────────────────

export const PROJECT_FILE_PATH = ".vataha/project.json";

/** `.vataha/project.json`. Unknown keys are refused so a typo is never silently ignored. */
export const projectFileSchema = z
  .object({
    setupCommand: commandInput.optional(),
    checkCommand: commandInput.optional(),
    /** Globs of untracked files copied into each new worktree, e.g. ".env*". */
    copyFiles: z.array(projectGlobInput).max(L.COPY_FILES_PATTERNS_MAX).optional(),
    /** Default "vataha/{slug}-{id}". */
    branchTemplate: branchTemplateInput.optional(),
    /** An agent's name: the agent a new task in this project gets when none was chosen. */
    defaultAgent: nameInput.optional(),
    /** Added to the prompt of every task in the project. */
    instructions: z
      .string()
      .trim()
      .max(L.INSTRUCTIONS_MAX)
      .superRefine(visibleAs("text"))
      .optional(),
    limits: limitsInputSchema.optional(),
    rules: z.array(permissionRuleSchema).max(L.RULES_MAX).optional(),
  })
  .strict();
export type ProjectFile = z.infer<typeof projectFileSchema>;

/** Body of `PUT /api/projects/:id/config`: the whole configuration except the rules. */
export const projectConfigInputSchema = projectFileSchema.omit({ rules: true }).strict();
export type ProjectConfigInput = z.infer<typeof projectConfigInputSchema>;
export const projectConfigWriteSchema = projectConfigInputSchema.extend({
  expectedRevision: revisionSchema,
});

/** Body of `PUT /api/projects/:id/rules`. */
export const rulesInputSchema = z
  .object({
    rules: z.array(permissionRuleSchema).max(L.RULES_MAX),
    expectedRevision: revisionSchema,
  })
  .strict();
export type RulesInput = z.infer<typeof rulesInputSchema>;

/** What the core uses for a project: its configuration with every default filled in. */
export const projectSettingsSchema = z.object({
  setupCommand: z.string().nullable(),
  checkCommand: z.string().nullable(),
  copyFiles: z.array(z.string()),
  /** null: the default template. */
  branchTemplate: z.string().nullable(),
  defaultAgent: z.string().nullable(),
  instructions: z.string(),
  limits: limitsSchema,
  rules: z.array(permissionRuleSchema),
});
export type ProjectSettings = z.infer<typeof projectSettingsSchema>;

export const configSourceSchema = z.enum(["database", "file"]);
export type ConfigSource = z.infer<typeof configSourceSchema>;

/**
 * The file on disk: missing; approved (in use); pending (new or changed, waiting for review);
 * dismissed (this version was rejected); invalid (cannot be read; it can only be dismissed);
 * deleted (the approved file is gone; its version stays in force until the user confirms
 * the deletion).
 */
export const projectFileStateSchema = z.enum([
  "missing",
  "approved",
  "pending",
  "dismissed",
  "invalid",
  "deleted",
]);
export type ProjectFileState = z.infer<typeof projectFileStateSchema>;

/** One plain row of a review: what a field is now and what it becomes when approved. */
export const configChangeSchema = z.object({
  field: z.string(),
  /** null: not set (the UI shows "none" or the default). */
  was: z.string().nullable(),
  willBe: z.string().nullable(),
});
export type ConfigChange = z.infer<typeof configChangeSchema>;

/** The Inbox card for a new or changed project file. */
export const configReviewSchema = z.object({
  projectId: idSchema,
  projectName: z.string(),
  /** Absolute path of the file. */
  path: z.string(),
  /**
   * sha256 of the file; approving names it, so a file changed meanwhile is not approved. For
   * a deletion, `DELETED_FILE_HASH`.
   */
  hash: z.string(),
  /** Effective configuration used to compute this review. */
  baselineRevision: revisionSchema,
  /**
   * The approved file was deleted: approving confirms the deletion and the database
   * configuration takes over (`changes` says how); dismissing keeps the approved version.
   */
  deleted: z.boolean(),
  /** Rule order and decisions that change for an existing rule's own pattern. */
  summary: z.string().nullable(),
  changes: z.array(configChangeSchema),
  /** Set when the file cannot be used; it can then only be dismissed. */
  problem: z.string().nullable(),
});
export type ConfigReview = z.infer<typeof configReviewSchema>;

/** `GET /api/projects/:id/config` and the answer of every config route. */
export const projectConfigViewSchema = z.object({
  projectId: idSchema,
  revision: revisionSchema,
  /** Where Settings edits go: the approved file, or the database row. Never both. */
  source: configSourceSchema,
  /** What the source holds; PUT replaces it (rules through /rules). */
  stored: projectFileSchema,
  effective: projectSettingsSchema,
  file: z.object({
    path: z.string(),
    state: projectFileStateSchema,
    hash: z.string().nullable(),
  }),
  review: configReviewSchema.nullable(),
});
export type ProjectConfigView = z.infer<typeof projectConfigViewSchema>;

/** The hash a review of a deleted file carries: sha256 of nothing. */
export const DELETED_FILE_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/** Body of `POST /api/projects/:id/config/approve`. */
export const configDecisionSchema = z.object({
  expectedRevision: revisionSchema,
  hash: z.string().regex(/^[0-9a-f]{64}$/, "Not a file hash"),
  decision: z.enum(["approve", "dismiss"]),
});
export type ConfigDecision = z.infer<typeof configDecisionSchema>;

/** `GET/PUT /api/projects/:id/rules`. */
export const rulesViewSchema = z.object({
  projectId: idSchema,
  revision: revisionSchema,
  source: configSourceSchema,
  rules: z.array(permissionRuleSchema),
});
export type RulesView = z.infer<typeof rulesViewSchema>;

// ─── Per agent ───────────────────────────────────────────────────────────────────────────

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,199}$/;
/** Variables the core sets for its own children; an agent may not replace them. */
export const RESERVED_ENV_PREFIX = "VATAHA_";

const envKeyInput = z
  .string()
  .regex(ENV_KEY, "Use letters, digits and underscores, not starting with a digit")
  .refine((k) => !k.toUpperCase().startsWith(RESERVED_ENV_PREFIX), "VATAHA_ names are reserved");
const launchArgInput = z.string().min(1).max(L.COMMAND_MAX).superRefine(visibleAs("command"));

/** `GET /api/agents/:id/launch`. Variable values never leave the core once saved. */
/** Private persisted launch values; never part of an HTTP or WebSocket response. */
export const launchExtrasSchema = z.object({
  args: z.array(z.string()),
  env: z.record(z.string(), z.string()),
});
export type LaunchExtras = z.infer<typeof launchExtrasSchema>;

export const agentLaunchSchema = z.object({
  revision: revisionSchema,
  /** Added after the engine's own arguments. */
  args: z.array(z.string()),
  envKeys: z.array(z.string()),
});
export type AgentLaunch = z.infer<typeof agentLaunchSchema>;

/** `PATCH /api/agents/:id/launch`: `args` replaces the list; in `env` a string sets a variable, null removes it. */
export const agentLaunchPatchSchema = z
  .object({
    expectedRevision: revisionSchema,
    args: z.array(launchArgInput).max(L.AGENT_ARGS_MAX).optional(),
    env: z
      .record(
        z.string(),
        z
          .string()
          .max(L.COMMAND_MAX)
          .refine((v) => !v.includes("\u0000"), "No NUL characters")
          .nullable(),
      )
      // Checked here rather than as the record's key schema, whose error names no reason.
      .superRefine((env, ctx) => {
        for (const key of Object.keys(env)) {
          const parsed = envKeyInput.safeParse(key);
          if (!parsed.success) {
            ctx.addIssue({
              code: "custom",
              path: [key],
              message: parsed.error.issues[0]?.message ?? "Not a variable name",
            });
          }
        }
      })
      .optional(),
  })
  .strict()
  .refine((p) => p.args !== undefined || p.env !== undefined, "Nothing to update");
export type AgentLaunchPatch = z.infer<typeof agentLaunchPatchSchema>;

/** `GET/PUT /api/connections/:id/agents`: the agents that get the connection; null is every agent. */
export const connectionAgentsSchema = z.object({
  agentIds: z.array(idSchema).max(L.IMPORT_AGENTS_MAX).nullable(),
});
export type ConnectionAgents = z.infer<typeof connectionAgentsSchema>;

// ─── Settings ────────────────────────────────────────────────────────────────────────────

/** Body of `POST /api/tasks/:id/continue`; optional. */
export const continueTaskSchema = z
  .object({
    /** Continue past a reached token budget: the task gets a fresh budget from here. */
    overrideBudget: z.boolean().default(false),
  })
  .strict();
export type ContinueTask = z.infer<typeof continueTaskSchema>;

// ─── Export and import ───────────────────────────────────────────────────────────────────

export const EXPORT_FORMAT = "vataha";
export const EXPORT_VERSION = 1;

export const exportedAgentSchema = z.object({
  /** File-local name flows use to point at the agent. */
  key: z.string().min(1).max(64),
  name: z.string(),
  engineId: z.string(),
  model: z.string().nullable(),
  engineMode: z.string().nullable(),
  autonomy: autonomySchema,
  instructions: z.string(),
  skills: z.array(z.string()).default([]),
  color: agentColorSchema,
  /** Extra engine arguments. Environment variables are secrets and never exported. */
  args: z.array(z.string()),
});
export type ExportedAgent = z.infer<typeof exportedAgentSchema>;

/** A flow whose blocks name agents by their `key` in the same document. */
export const exportedFlowSchema = z.object({ name: z.string(), graph: flowGraphSchema });
export type ExportedFlow = z.infer<typeof exportedFlowSchema>;

export const bundleEngineSchema = z.object({
  id: engineIdSchema,
  kind: z.string().min(1).max(100).superRefine(visibleAs("command")).nullable(),
  label: z.string().min(1).max(L.NAME_MAX).superRefine(visibleAs("line")),
});
export type BundleEngine = z.infer<typeof bundleEngineSchema>;
export const exportSelectionSchema = z
  .object({
    agentIds: z.array(idSchema).max(L.IMPORT_AGENTS_MAX),
    flowIds: z.array(idSchema).max(L.IMPORT_FLOWS_MAX),
  })
  .strict();
export type ExportSelection = z.infer<typeof exportSelectionSchema>;

/** `GET /api/export` or `POST /api/export` for a selected subset. */
export const exportDocumentSchema = z.object({
  format: z.literal(EXPORT_FORMAT),
  version: z.literal(EXPORT_VERSION),
  exportedAt: timestampSchema,
  engines: z.array(bundleEngineSchema).default([]),
  agents: z.array(exportedAgentSchema),
  flows: z.array(exportedFlowSchema),
});
export type ExportDocument = z.infer<typeof exportDocumentSchema>;

/** Body of `POST /api/import`. The document is checked item by item; see the plan's problems. */
export const importRequestSchema = z
  .object({
    document: z.unknown(),
    dryRun: z.boolean().default(false),
    engineMapping: z.record(engineIdSchema, engineIdSchema).default({}),
    fingerprint: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
export type ImportRequest = z.infer<typeof importRequestSchema>;

/** create: new; rename: its name is taken, so it gets `finalName`; skip: an identical one exists. */
export const importActionSchema = z.enum(["create", "rename", "skip"]);

export const importPlanSchema = z.object({
  engines: z.array(
    bundleEngineSchema.extend({
      targetId: engineIdSchema.nullable(),
      driver: z.enum(["acp", "exec"]).nullable(),
    }),
  ),
  agents: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      action: importActionSchema,
      finalName: z.string(),
      engineId: z.string(),
      sourceEngineId: z.string(),
      color: agentColorSchema,
      model: z.string().nullable(),
      engineMode: z.string().nullable(),
      autonomy: autonomySchema,
      /** Full text: confirmation covers everything that will be stored. */
      instructions: z.string(),
      skills: z.array(z.string()),
      /** Shown before anything is written: arguments reach the engine's command line. */
      args: z.array(z.string()),
    }),
  ),
  flows: z.array(
    z.object({
      name: z.string(),
      action: importActionSchema,
      finalName: z.string(),
      graph: flowGraphSchema,
    }),
  ),
  /** Items that cannot be imported, each in one sentence; they are left out. */
  problems: z.array(z.string()),
  /**
   * Agents that would act without asking (autonomy "free", or an engine mode or argument that
   * skips the engine's own permission prompts), each in one sentence. They are imported.
   */
  warnings: z.array(z.string()),
});
export type ImportPlan = z.infer<typeof importPlanSchema>;

export const importResultSchema = z.object({
  fingerprint: z.string(),
  applied: z.boolean(),
  plan: importPlanSchema,
  /** Agent key → the id it has now (created, or the identical one that was skipped). */
  agentIds: z.record(z.string(), idSchema),
  flowIds: z.array(idSchema),
});
export type ImportResult = z.infer<typeof importResultSchema>;
