// Advisor metrics (docs/ARCHITECTURE.md, section 16): what the stored history says about how
// work went, for one project and period, or across projects for an agent's record. Reading
// only: nothing here calls a model or changes a row. Durations are medians, never means, and
// a number nobody reported stays unknown — the callers turn it into null with a reason.

import {
  type Agent,
  type Attention,
  attentionSchema,
  type Project,
  usageSchema,
} from "@shared/contracts";
import * as L from "@shared/limits";
import { z } from "zod";
import type { Db } from "../db/db";
import { getProject, type ItemRow, itemFromRow, listAgents } from "../db/rows";
import { ignoresCase } from "../platform/paths";
import { taskChangedPaths } from "../workspaces/git";

const DAY_MS = 24 * 60 * 60_000;

export type AttentionKind = Attention["kind"];

export interface Period {
  days: number;
  /** Start of the period, inclusive, epoch ms. */
  since: number;
  now: number;
}

export const periodOf = (days: number, now = Date.now()): Period => ({
  days,
  since: now - days * DAY_MS,
  now,
});

/** The middle value; the mean of the two middle ones for an even count; null for none. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid] ?? 0;
  return sorted.length % 2 === 1 ? upper : ((sorted[mid - 1] ?? 0) + upper) / 2;
}

/** `project: null` reads every project (an agent's record). */
type Scope = {
  project: string | null;
  since: number;
  now: number;
};

/** Validates query rows, naming the query when a row does not have the expected shape. */
function rows<T>(schema: z.ZodType<T>, values: unknown[], query: string): T[] {
  return values.map((value) => {
    const result = schema.safeParse(value);
    if (!result.success) {
      throw new Error(
        `Advisor query "${query}" read an unexpected row: ${z.prettifyError(result.error)}`,
      );
    }
    return result.data;
  });
}

function groupBy<T, K>(list: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of list) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

const agentIdSchema = z.string().nullable();

/**
 * The scope's tasks that can have history in the period. Every status, check, turn and
 * permission write bumps a task's `updated_at`, so older tasks are left out before any of
 * their events, turns or items is read.
 */
// CROSS JOIN below keeps that order: SQLite never moves a CROSS JOIN's right table outward.
// Turns are read by session (INDEXED BY): left to itself SQLite picks the index on status,
// which reads every completed turn once per session.
const tasksIn = (scope: Scope) =>
  `${scope.project === null ? "" : "t.project_id = $project AND "}t.updated_at >= $since`;
const statusTo = (status: string) =>
  `(SELECT MAX(e.created_at) FROM task_events e WHERE e.task_id = t.id AND e.kind = 'status' AND json_extract(e.data, '$.to') = '${status}')`;

// ─── Waiting for the user ────────────────────────────────────────────────────────────────

/**
 * Every working or needs_you stretch that overlaps the period, clipped to it. A stretch ends
 * at the task's next status change, at its archiving, or — still going — now.
 */
/** Spans of tasks touched in the period, or waiting or working since before it. */
const spansSql = (scope: Scope) => `
WITH scoped AS (
  SELECT id, agent_id, archived_at FROM tasks t
  WHERE ${scope.project === null ? "" : "t.project_id = $project AND "}(t.updated_at >= $since
    OR (t.status IN ('working', 'needs_you') AND t.archived_at IS NULL))
), spans AS (
  SELECT e.task_id AS taskId, t.agent_id AS agentId,
    json_extract(e.data, '$.to') AS status,
    json_extract(e.data, '$.attention') AS attention,
    e.created_at AS startAt,
    COALESCE(LEAD(e.created_at) OVER (PARTITION BY e.task_id ORDER BY e.id), t.archived_at, $now) AS endAt
  FROM scoped t JOIN task_events e ON e.task_id = t.id
  WHERE e.kind = 'status'
)
SELECT taskId, agentId, status, attention,
  MAX(startAt, $since) AS startAt, MIN(endAt, $now) AS endAt
FROM spans
WHERE status IN ('working', 'needs_you') AND MIN(endAt, $now) > MAX(startAt, $since)`;

const spanSchema = z.object({
  taskId: z.string(),
  agentId: agentIdSchema,
  status: z.enum(["working", "needs_you"]),
  attention: attentionSchema.shape.kind.nullable(),
  startAt: z.number(),
  endAt: z.number(),
});

export interface WaitingMetric {
  /** Milliseconds tasks spent in needs_you during the period. */
  totalMs: number;
  /** needs_you stretches that overlap the period. */
  waits: number;
  /** Tasks that waited. */
  tasks: number;
  /** Tasks that were working or waiting at any point in the period. */
  activeTasks: number;
  /** Most waiting first; `kind` null when the change was recorded without one. */
  byReason: Array<{ kind: AttentionKind | null; ms: number; waits: number }>;
  byAgent: Array<{ agentId: string | null; ms: number; waits: number }>;
}

export function waitingMetric(db: Db, scope: Scope): WaitingMetric {
  const spans = rows(spanSchema, db.query(spansSql(scope)).all(scope), "status spans");
  const waits = spans.filter((s) => s.status === "needs_you");
  const sum = <K>(key: (s: (typeof waits)[number]) => K) =>
    [...groupBy(waits, key)]
      .map(([k, list]) => ({
        key: k,
        ms: list.reduce((total, s) => total + (s.endAt - s.startAt), 0),
        waits: list.length,
      }))
      .sort((a, b) => b.ms - a.ms);
  return {
    totalMs: waits.reduce((total, s) => total + (s.endAt - s.startAt), 0),
    waits: waits.length,
    tasks: new Set(waits.map((s) => s.taskId)).size,
    activeTasks: new Set(spans.map((s) => s.taskId)).size,
    byReason: sum((s) => s.attention).map(({ key, ...rest }) => ({ kind: key, ...rest })),
    byAgent: sum((s) => s.agentId).map(({ key, ...rest }) => ({ agentId: key, ...rest })),
  };
}

// ─── Review ──────────────────────────────────────────────────────────────────────────────

const reviewSchema = z.object({
  taskId: z.string(),
  title: z.string(),
  since: z.number().nullable(),
});

export interface ReviewMetric {
  /** Tasks in Review now; a flow's hidden block tasks are left out. */
  count: number;
  /** How long the tasks in Review now have been there; null when none has a recorded entry. */
  medianMs: number | null;
  longestMs: number | null;
  longest: { taskId: string; title: string } | null;
  /**
   * Tasks in Review that cannot be timed: their entry was not recorded (made before the history
   * existed) or is stamped after now (a clock that went back). Left out, never counted as zero.
   */
  untimed: number;
}

export function reviewMetric(db: Db, projectId: string, now: number): ReviewMetric {
  const inReview = rows(
    reviewSchema,
    db
      .query(
        `SELECT t.id AS taskId, t.title AS title, ${statusTo("review")} AS since
         FROM tasks t
         WHERE t.project_id = $project AND t.status = 'review' AND t.archived_at IS NULL
           AND (t.parent_task_id IS NULL OR EXISTS (SELECT 1 FROM assembly_parts p WHERE p.task_id=t.id))`,
      )
      .all({ project: projectId }),
    "tasks in review",
  );
  const timed = inReview.flatMap((t) =>
    t.since === null || t.since > now ? [] : [{ ...t, ms: now - t.since }],
  );
  const longest = timed.reduce<(typeof timed)[number] | null>(
    (best, t) => (best === null || t.ms > best.ms ? t : best),
    null,
  );
  return {
    count: inReview.length,
    medianMs: median(timed.map((t) => t.ms)),
    longestMs: longest?.ms ?? null,
    longest: longest ? { taskId: longest.taskId, title: longest.title } : null,
    untimed: inReview.length - timed.length,
  };
}

// ─── Checks ──────────────────────────────────────────────────────────────────────────────

const firstCheckSchema = z.object({
  taskId: z.string(),
  agentId: agentIdSchema,
  passed: z.union([z.literal(0), z.literal(1)]),
});

export interface CheckCounts {
  /** Tasks whose first check gate result falls in the period. */
  checked: number;
  /** Of those, the ones whose first round failed. */
  failedFirst: number;
}

export interface ChecksMetric extends CheckCounts {
  byAgent: Array<CheckCounts & { agentId: string | null }>;
}

/** Each task's first check result ever, counted when it falls in the period. */
export function checksMetric(db: Db, scope: Scope): ChecksMetric {
  const firsts = rows(
    firstCheckSchema,
    db
      .query(
        `SELECT t.id AS taskId, t.agent_id AS agentId, json_extract(c.data, '$.passed') AS passed
         FROM tasks t JOIN task_events c
           ON c.id = (SELECT MIN(f.id) FROM task_events f WHERE f.task_id = t.id AND f.kind = 'check')
         WHERE ${tasksIn(scope)} AND c.created_at BETWEEN $since AND $now`,
      )
      .all(scope),
    "first checks",
  );
  const count = (list: typeof firsts): CheckCounts => ({
    checked: list.length,
    failedFirst: list.filter((c) => c.passed === 0).length,
  });
  return {
    ...count(firsts),
    byAgent: [...groupBy(firsts, (c) => c.agentId)].map(([agentId, list]) => ({
      agentId,
      ...count(list),
    })),
  };
}

// ─── Finished tasks: tokens and rework ───────────────────────────────────────────────────

/** Tasks marked done in the period, with what happened after they first reached Review. */
const finishedSql = (scope: Scope) => `
WITH finished AS (
  SELECT t.id AS taskId, t.agent_id AS agentId,
    ${statusTo("done")} AS doneAt,
    (SELECT MIN(e.created_at) FROM task_events e WHERE e.task_id = t.id AND e.kind = 'status'
      AND json_extract(e.data, '$.to') = 'review') AS firstReviewAt
  FROM tasks t
  WHERE t.status = 'done' AND ${tasksIn(scope)}
)
SELECT f.taskId, f.agentId, f.firstReviewAt,
  (SELECT COUNT(*) FROM turns tu JOIN sessions s ON s.id = tu.session_id
    WHERE s.task_id = f.taskId AND tu.origin = 'user' AND tu.started_at > f.firstReviewAt) AS reworkTurns
FROM finished f
WHERE f.doneAt BETWEEN $since AND $now`;

const finishedSchema = z.object({
  taskId: z.string(),
  agentId: agentIdSchema,
  firstReviewAt: z.number().nullable(),
  reworkTurns: z.number().int(),
});

/** Every ended turn of those tasks, with the usage its engine reported (or null). */
const finishedTurnsSql = (scope: Scope) => `
SELECT s.task_id AS taskId, tu.id AS turnId, tu.usage AS usage
FROM tasks t CROSS JOIN sessions s ON s.task_id = t.id CROSS JOIN turns tu ON tu.session_id = s.id
WHERE t.status = 'done' AND ${tasksIn(scope)}
  AND tu.status != 'running'
  AND ${statusTo("done")} BETWEEN $since AND $now`;

const finishedTurnSchema = z.object({
  taskId: z.string(),
  turnId: z.string(),
  usage: z.string().nullable(),
});

export interface FinishedTask {
  taskId: string;
  agentId: string | null;
  /** Total tokens over the turns that reported usage; null when none did. */
  tokens: number | null;
  /** Some turns reported usage and some did not: `tokens` is a lower bound. */
  partialUsage: boolean;
  /** User turns sent after the task first reached Review; null when it never did. */
  reworkTurns: number | null;
}

export interface FinishedSummary {
  finished: number;
  withUsage: number;
  withoutUsage: number;
  partialUsage: number;
  /** Median over the tasks that reported usage. */
  medianTokens: number | null;
  /** Tasks that reached Review before they were done, and the user turns sent after that. */
  reworkTasks: number;
  reworkTurns: number;
}

export interface FinishedMetric extends FinishedSummary {
  byAgent: Array<FinishedSummary & { agentId: string | null }>;
}

export function finishedTasks(db: Db, scope: Scope): FinishedTask[] {
  const tasks = rows(finishedSchema, db.query(finishedSql(scope)).all(scope), "finished tasks");
  const turns = rows(
    finishedTurnSchema,
    db.query(finishedTurnsSql(scope)).all(scope),
    "finished turns",
  );
  const byTask = groupBy(turns, (t) => t.taskId);
  return tasks.map((task) => {
    const reported = (byTask.get(task.taskId) ?? []).flatMap((turn) => {
      if (turn.usage === null) return [];
      const usage = usageSchema.safeParse(JSON.parse(turn.usage));
      if (!usage.success) throw new Error(`Turn ${turn.turnId} holds invalid usage`);
      return [usage.data.totalTokens];
    });
    const all = byTask.get(task.taskId)?.length ?? 0;
    return {
      taskId: task.taskId,
      agentId: task.agentId,
      tokens: reported.length === 0 ? null : reported.reduce((a, b) => a + b, 0),
      partialUsage: reported.length > 0 && reported.length < all,
      reworkTurns: task.firstReviewAt === null ? null : task.reworkTurns,
    };
  });
}

export function summarizeFinished(tasks: readonly FinishedTask[]): FinishedSummary {
  const tokens = tasks.flatMap((t) => (t.tokens === null ? [] : [t.tokens]));
  const rework = tasks.flatMap((t) => (t.reworkTurns === null ? [] : [t.reworkTurns]));
  return {
    finished: tasks.length,
    withUsage: tokens.length,
    withoutUsage: tasks.length - tokens.length,
    partialUsage: tasks.filter((t) => t.partialUsage).length,
    medianTokens: median(tokens),
    reworkTasks: rework.length,
    reworkTurns: rework.reduce((a, b) => a + b, 0),
  };
}

export function finishedMetric(db: Db, scope: Scope): FinishedMetric {
  const tasks = finishedTasks(db, scope);
  return {
    ...summarizeFinished(tasks),
    byAgent: [...groupBy(tasks, (t) => t.agentId)].map(([agentId, list]) => ({
      agentId,
      ...summarizeFinished(list),
    })),
  };
}

// ─── Files changed by more than one active task ──────────────────────────────────────────

export interface OverlapPair {
  /** The task created first. Both are top-level tasks: what the board shows. */
  a: { taskId: string; title: string };
  b: { taskId: string; title: string };
  files: string[];
}

export interface OverlapMetric {
  pairs: OverlapPair[];
  /** Workspaces whose changes were read. */
  compared: number;
  /** Active workspaces not read: over the cap, too slow, or git failed. */
  unread: number;
}

const workspaceRowSchema = z.object({
  worktreePath: z.string(),
  baseSha: z.string(),
  verifiedTip: z.string().nullable(),
  updatedAt: z.number(),
  topId: z.string(),
  topTitle: z.string(),
  topCreatedAt: z.number(),
});

interface Workspace {
  path: string;
  baseSha: string;
  verifiedTip: string | null;
  /** The top-level task the board shows for this worktree. */
  owner: { taskId: string; title: string; createdAt: number };
  updatedAt: number;
}

interface Read {
  controller: AbortController;
  done: Promise<string[]>;
}

/** One read per worktree at a time; a caller that arrives while it runs shares it. */
const reads = new Map<string, Read>();

function readChanges(workspace: Workspace): Read {
  const key = `${workspace.path}\0${workspace.verifiedTip ?? workspace.baseSha}`;
  const running = reads.get(key);
  if (running && !running.controller.signal.aborted) return running;
  const controller = new AbortController();
  const done = taskChangedPaths(
    {
      isolation: "worktree",
      worktreePath: workspace.path,
      baseSha: workspace.baseSha,
      verifiedTip: workspace.verifiedTip,
    },
    controller.signal,
  );
  const read = { controller, done };
  reads.set(key, read);
  const forget = () => {
    if (reads.get(key) === read) reads.delete(key);
  };
  done.then(forget, forget);
  return read;
}

/** Runs `stop` after `ms`; returns what cancels it. */
const afterTimeout = (stop: () => void, ms: number) => {
  const timer = setTimeout(stop, ms);
  return () => clearTimeout(timer);
};

const byAge = (x: Workspace["owner"], y: Workspace["owner"]) =>
  x.createdAt - y.createdAt || x.taskId.localeCompare(y.taskId);

/**
 * Pairs of active tasks (working, needs_you, review) in the project whose worktrees changed
 * the same files, read live through git without writing to it. A worktree counts once, under
 * its top-level task (a flow's card; the oldest when several), and the worktrees of one card
 * (a race's contenders) count as that card, never as a pair. At most `maxTasks` worktrees, the most recently
 * active, within `timeoutMs`: at the deadline the reads still running are stopped, git and its
 * children with them, so nothing of this call outlives it; with no time left none starts.
 */
export async function overlapMetric(
  db: Db,
  projectId: string,
  options: {
    maxTasks?: number;
    timeoutMs?: number;
    /** Restrict the scan before its worktree limit, for one assembly's active parts. */
    taskIds?: ReadonlySet<string>;
    /** Schedules the deadline (a timer by default); tests fire it themselves. */
    atDeadline?: (stop: () => void, ms: number) => () => void;
  } = {},
): Promise<OverlapMetric> {
  const {
    maxTasks = L.OVERLAP_MAX_TASKS,
    timeoutMs = L.OVERLAP_TIMEOUT_MS,
    atDeadline = afterTimeout,
  } = options;
  const project = getProject(db, projectId);
  if (!project) return { pairs: [], compared: 0, unread: 0 };
  const rowsRead = rows(
    workspaceRowSchema,
    db
      .query(
        `SELECT t.worktree_path AS worktreePath, t.base_sha AS baseSha, t.updated_at AS updatedAt, a.verified_tip AS verifiedTip,
           top.id AS topId, top.title AS topTitle, top.created_at AS topCreatedAt
         FROM tasks t LEFT JOIN assembly_parts p ON p.task_id=t.id
         LEFT JOIN assemblies a ON a.task_id=t.parent_task_id AND p.task_id IS NOT NULL
         JOIN tasks top ON top.id = CASE WHEN p.task_id IS NOT NULL THEN t.id ELSE COALESCE(t.parent_task_id, t.id) END
         WHERE t.project_id = $project AND t.archived_at IS NULL
           AND t.kind != 'assembly'
           AND t.status IN ('working', 'needs_you', 'review') AND t.isolation = 'worktree'
           AND t.worktree_path IS NOT NULL AND t.base_sha IS NOT NULL`,
      )
      .all({ project: projectId }),
    "active worktrees",
  );
  const byPath = new Map<string, Workspace>();
  for (const row of rowsRead) {
    if (options.taskIds && !options.taskIds.has(row.topId)) continue;
    const owner = { taskId: row.topId, title: row.topTitle, createdAt: row.topCreatedAt };
    const known = byPath.get(row.worktreePath);
    if (!known) {
      byPath.set(row.worktreePath, {
        path: row.worktreePath,
        baseSha: row.baseSha,
        verifiedTip: row.verifiedTip,
        owner,
        updatedAt: row.updatedAt,
      });
      continue;
    }
    if (byAge(owner, known.owner) < 0) known.owner = owner;
    known.updatedAt = Math.max(known.updatedAt, row.updatedAt);
  }
  const workspaces = [...byPath.values()].sort((x, y) => y.updatedAt - x.updatedAt);
  // A deadline that has already passed starts no read: git would be stopped at once, or
  // would race the timer and sometimes win.
  if (timeoutMs <= 0) return { pairs: [], compared: 0, unread: workspaces.length };
  const chosen = workspaces.slice(0, maxTasks).map((w) => ({ workspace: w, read: readChanges(w) }));

  const cancelDeadline = atDeadline(() => {
    for (const { read } of chosen) read.controller.abort();
  }, timeoutMs);
  const read = await Promise.all(
    chosen.map(async ({ workspace, read }) => {
      try {
        return { workspace, paths: await read.done };
      } catch (error) {
        if (!read.controller.signal.aborted) {
          console.error(`[advisor] reading the changes of ${workspace.path} failed:`, error);
        }
        return null;
      }
    }),
  ).finally(cancelDeadline);
  const done = read.flatMap((r) => (r ? [r] : []));

  // Names that differ only by case are one file where the repository's volume ignores case.
  // A card with several worktrees (a race's contenders) is one task with all their files.
  const fold = ignoresCase(project.path);
  const owners = new Map<string, { owner: Workspace["owner"]; files: Map<string, string> }>();
  for (const { workspace, paths } of done) {
    const entry = owners.get(workspace.owner.taskId) ?? {
      owner: workspace.owner,
      files: new Map(),
    };
    for (const path of paths) entry.files.set(fold ? path.toLowerCase() : path, path);
    owners.set(workspace.owner.taskId, entry);
  }
  const ordered = [...owners.values()].sort((x, y) => byAge(x.owner, y.owner));
  const pairs: OverlapPair[] = [];
  for (const [i, a] of ordered.entries()) {
    for (const b of ordered.slice(i + 1)) {
      const files = [...a.files].flatMap(([key, name]) => (b.files.has(key) ? [name] : [])).sort();
      if (files.length === 0) continue;
      pairs.push({
        a: { taskId: a.owner.taskId, title: a.owner.title },
        b: { taskId: b.owner.taskId, title: b.owner.title },
        files,
      });
    }
  }
  pairs.sort((x, y) => y.files.length - x.files.length);
  return { pairs, compared: done.length, unread: workspaces.length - done.length };
}

// ─── One project ─────────────────────────────────────────────────────────────────────────

export interface ProjectMetrics {
  projectId: string;
  period: Period;
  hasCheckCommand: boolean;
  /** Every agent, by id, for names and autonomy. */
  agents: ReadonlyMap<string, Agent>;
  waiting: WaitingMetric;
  review: ReviewMetric;
  checks: ChecksMetric;
  finished: FinishedMetric;
  /** Agents with a task in the project that changed during the period. */
  activeAgentIds: string[];
  overlap: OverlapMetric;
}

/**
 * Everything the rules read for a project; null when the project does not exist.
 * `checkCommandOf` gives the check command in force: with section 19 it may come from the
 * approved project file rather than the projects row.
 */
export async function projectMetrics(
  db: Db,
  projectId: string,
  period: Period,
  checkCommandOf: (project: Project) => string | null = (project) => project.checkCommand,
): Promise<ProjectMetrics | null> {
  const project = getProject(db, projectId);
  if (!project) return null;
  const scope: Scope = { project: projectId, since: period.since, now: period.now };
  const activeAgentIds = rows(
    z.object({ agentId: z.string() }),
    db
      .query(
        `SELECT DISTINCT t.agent_id AS agentId FROM tasks t
         WHERE ${tasksIn(scope)} AND t.agent_id IS NOT NULL
           AND EXISTS (SELECT 1 FROM task_events e WHERE e.task_id = t.id
             AND e.created_at BETWEEN $since AND $now)`,
      )
      .all(scope),
    "active agents",
  ).map((r) => r.agentId);
  return {
    projectId,
    period,
    hasCheckCommand: checkCommandOf(project) !== null,
    agents: new Map(listAgents(db).map((a) => [a.id, a])),
    waiting: waitingMetric(db, scope),
    review: reviewMetric(db, projectId, period.now),
    checks: checksMetric(db, scope),
    finished: finishedMetric(db, scope),
    activeAgentIds,
    overlap: await overlapMetric(db, projectId),
  };
}

// ─── Agents' records, across projects ────────────────────────────────────────────────────

export interface AgentRecordMetric {
  agent: Agent;
  /**
   * The agent's engine does not follow project rules (section 19) and a project it works in
   * has a deny rule: working freely would get it past that rule. Set by the advisor.
   */
  rulesCannotStop?: boolean;
  period: Period;
  finished: FinishedSummary;
  checks: CheckCounts;
  /** Median wall-clock time of the agent's completed turns. */
  medianTurnMs: number | null;
  completedTurns: number;
  /** Completed turns stamped as ending before they started (a clock that went back): left out. */
  untimedTurns: number;
  /** Permission requests shown to the user, and how the user answered them. */
  permissionsAsked: number;
  permissionsAllowed: number;
  permissionsRefused: number;
}

const turnTimeSchema = z.object({ agentId: z.string(), ms: z.number() });

interface PermissionCounts {
  asked: number;
  allowed: number;
  refused: number;
}

function permissionCounts(db: Db, scope: Scope): Map<string, PermissionCounts> {
  const items = db
    .query<ItemRow & { agentId: string }, Scope>(
      `SELECT t.agent_id AS agentId, i.id, i.session_id, i.turn_id, i.seq, i.kind, i.data,
         i.created_at, i.updated_at
       FROM tasks t CROSS JOIN sessions s ON s.task_id = t.id CROSS JOIN items i ON i.session_id = s.id
       WHERE ${tasksIn(scope)} AND t.agent_id IS NOT NULL
         AND i.kind = 'permission' AND i.created_at BETWEEN $since AND $now`,
    )
    .all(scope);
  const counts = new Map<string, PermissionCounts>();
  for (const row of items) {
    const item = itemFromRow(row);
    if (item.kind !== "permission") continue;
    const chosen = item.options.find((o) => o.id === item.selectedOptionId);
    // An answer of "none" (null) is a refusal too; pending and cancelled ones were not answered.
    const answered = item.status === "answered";
    const allowed = answered && chosen?.kind.startsWith("allow") === true;
    const entry = counts.get(row.agentId) ?? { asked: 0, allowed: 0, refused: 0 };
    counts.set(row.agentId, {
      asked: entry.asked + 1,
      allowed: entry.allowed + (allowed ? 1 : 0),
      refused: entry.refused + (answered && !allowed ? 1 : 0),
    });
  }
  return counts;
}

/** Each agent's record over the period, across every project. */
export function agentRecordMetrics(db: Db, period: Period): AgentRecordMetric[] {
  const scope: Scope = { project: null, since: period.since, now: period.now };
  const finished = groupBy(finishedTasks(db, scope), (t) => t.agentId);
  const checks = new Map(checksMetric(db, scope).byAgent.map((c) => [c.agentId, c]));
  const turnTimes = groupBy(
    rows(
      turnTimeSchema,
      db
        .query(
          `SELECT t.agent_id AS agentId, tu.ended_at - tu.started_at AS ms
           FROM tasks t CROSS JOIN sessions s ON s.task_id = t.id
             CROSS JOIN turns tu INDEXED BY turns_session ON tu.session_id = s.id
           WHERE ${tasksIn(scope)} AND t.agent_id IS NOT NULL
             AND tu.status = 'completed' AND tu.ended_at BETWEEN $since AND $now`,
        )
        .all(scope),
      "turn times",
    ),
    (t) => t.agentId,
  );
  const permissions = permissionCounts(db, scope);
  return listAgents(db).map((agent) => {
    const all = (turnTimes.get(agent.id) ?? []).map((t) => t.ms);
    const times = all.filter((ms) => ms >= 0);
    const asked = permissions.get(agent.id);
    return {
      agent,
      period,
      finished: summarizeFinished(finished.get(agent.id) ?? []),
      checks: checks.get(agent.id) ?? { checked: 0, failedFirst: 0 },
      medianTurnMs: median(times),
      completedTurns: times.length,
      untimedTurns: all.length - times.length,
      permissionsAsked: asked?.asked ?? 0,
      permissionsAllowed: asked?.allowed ?? 0,
      permissionsRefused: asked?.refused ?? 0,
    };
  });
}
