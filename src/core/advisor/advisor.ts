// The Advisor (docs/ARCHITECTURE.md, section 16): computes on request, caches each answer for
// ADVISOR_CACHE_MS per project and period, and changes something only when the user applies
// a tip. A task's status change, an agent edit or a project edit drops the cached answers.

import { rulesCannotStop as rulesCannotStopMessage } from "@shared/config-display";
import {
  type AdvisorDays,
  type AdvisorView,
  type Agent,
  type AgentRecord,
  type ApplyTipResult,
  type DismissTipResult,
  type Figure,
  idSchema,
  type Project,
  type Tip,
  timestampSchema,
  tipIdSchema,
  tipRuleSchema,
} from "@shared/contracts";
import * as L from "@shared/limits";
import { z } from "zod";
import type { Bus } from "../bus";
import type { Db } from "../db/db";
import { getAgent, getProject, getSetting, getTask } from "../db/rows";
import { HttpError } from "../http/server";
import { updateAgent } from "../tasks/agents";
import {
  type AgentRecordMetric,
  agentRecordMetrics,
  type ProjectMetrics,
  periodOf,
  projectMetrics,
} from "./metrics";
import { earnedAutonomy, projectTips, RULE_SUBJECT } from "./rules";

/** Setting that maps a dismissed tip's id to the time it comes back. */
export const DISMISSED_SETTING = "advisor.dismissed";
const dismissedSchema = z.record(z.string(), timestampSchema);

export interface Advisor {
  /** The Advisor screen for a project. 404 when the project does not exist. */
  view(projectId: string, days: AdvisorDays): Promise<AdvisorView>;
  /** Every agent's record over ADVISOR_RECORD_DAYS, across projects. */
  agentRecords(): AgentRecord[];
  /** Recomputes the tip and performs its action; 409 when it no longer holds. */
  apply(tipId: string): ApplyTipResult;
  /** Hides the tip for ADVISOR_DISMISS_MS. */
  dismiss(tipId: string): Promise<DismissTipResult>;
  dispose(): void;
}

const known = (value: number, sample: number, reason: string | null = null): Figure => ({
  value,
  reason,
  sample,
});
const unknown = (reason: string, sample = 0): Figure => ({ value: null, reason, sample });

/** The four numbers of the Advisor screen. */
export function headlineFigures(m: ProjectMetrics): AdvisorView["metrics"] {
  const { waiting, review, checks, finished } = m;
  const noUsage =
    finished.withoutUsage > 0
      ? `${finished.withoutUsage} finished ${finished.withoutUsage === 1 ? "task" : "tasks"} reported no usage.`
      : null;
  return {
    waitedForYou:
      waiting.activeTasks === 0
        ? unknown("No task was working in this period.")
        : known(waiting.totalMs, waiting.waits),
    inReviewNow: known(review.count, review.count),
    checksPassedFirstTime:
      checks.checked > 0
        ? known((checks.checked - checks.failedFirst) / checks.checked, checks.checked)
        : unknown(
            m.hasCheckCommand
              ? "No check ran in this period."
              : "This project has no check command.",
          ),
    tokensPerFinishedTask:
      finished.medianTokens !== null
        ? known(finished.medianTokens, finished.withUsage, noUsage)
        : unknown(
            finished.finished === 0
              ? "No task was marked done in this period."
              : "The engines reported no token usage for the finished tasks.",
            0,
          ),
    finishedTasks: finished.finished,
  };
}

const untimedNote = (count: number) =>
  count === 0
    ? null
    : `${count} ${count === 1 ? "turn is" : "turns are"} left out: ${count === 1 ? "it ends" : "they end"} before ${count === 1 ? "it starts" : "they start"}.`;

function toRecord(r: AgentRecordMetric, tip: Tip | null, earned: boolean): AgentRecord {
  const { finished, checks } = r;
  return {
    agentId: r.agent.id,
    days: r.period.days,
    finishedTasks: finished.finished,
    checksPassedFirstTime:
      checks.checked > 0
        ? known((checks.checked - checks.failedFirst) / checks.checked, checks.checked)
        : unknown("No check ran on this agent's tasks."),
    medianTurnMs:
      r.medianTurnMs !== null
        ? known(r.medianTurnMs, r.completedTurns, untimedNote(r.untimedTurns))
        : unknown(untimedNote(r.untimedTurns) ?? "No turn was completed."),
    tokensPerFinishedTask:
      finished.medianTokens !== null
        ? known(
            finished.medianTokens,
            finished.withUsage,
            finished.withoutUsage > 0
              ? `${finished.withoutUsage} finished tasks reported no usage.`
              : null,
          )
        : unknown(
            finished.finished === 0
              ? "No task was marked done."
              : "The engine reported no token usage.",
          ),
    permissionsAsked: r.permissionsAsked,
    permissionsRefused: r.permissionsRefused,
    earnedAutonomy: earned,
    tip,
  };
}

interface Cached<T> {
  at: number;
  value: T;
}

interface ProjectAnswer {
  view: Omit<AdvisorView, "tips">;
  tips: Tip[];
}

export function createAdvisor(deps: {
  db: Db;
  bus: Bus;
  now?: () => number;
  /** The check command in force for a project (section 19); the projects row when omitted. */
  checkCommandOf?: (project: Project) => string | null;
  /** Whether the agent's engine, with its driver in use, follows project rules; yes when omitted. */
  followsRules?: (agent: Agent) => boolean;
  /** The engine name for a refusal when its driver changed after the tip was shown. */
  engineLabelOf?: (agent: Agent) => string;
  /** Whether a project's rules in force refuse anything; no when omitted. */
  hasDenyRule?: (projectId: string) => boolean;
}): Advisor {
  const { db, bus } = deps;
  const now = deps.now ?? Date.now;
  const projects = new Map<string, Cached<Promise<ProjectAnswer>>>();
  let records: Cached<Map<string, AgentRecordMetric>> | null = null;
  /** What each task looked like when last announced, to tell a real change from activity. */
  const lastSeen = new Map<string, { status: string; checks: string; archivedAt: number | null }>();

  const fresh = <T>(entry: Cached<T> | null | undefined): entry is Cached<T> =>
    entry !== null && entry !== undefined && now() - entry.at < L.ADVISOR_CACHE_MS;

  const dropProject = (projectId: string) => {
    for (const key of [...projects.keys()])
      if (key.startsWith(`${projectId}:`)) projects.delete(key);
  };
  const dropAll = () => {
    projects.clear();
    records = null;
  };

  const unsubscribe = [
    bus.on("task.updated", ({ task }) => {
      const seen = {
        status: task.status,
        checks: JSON.stringify(task.checks),
        archivedAt: task.archivedAt,
      };
      const before = lastSeen.get(task.id);
      lastSeen.set(task.id, seen);
      // A status or a check result feeds the agents' records, which every project's tips read.
      if (before === undefined || before.status !== seen.status || before.checks !== seen.checks) {
        dropAll();
      } else if (before.archivedAt !== seen.archivedAt) {
        // For an agent whose engine does not follow rules, where it has open tasks feeds its
        // record (rulesCannotStop), which every project's tips read.
        const agent = task.agentId ? getAgent(db, task.agentId) : null;
        if (agent && !(deps.followsRules?.(agent) ?? true)) dropAll();
        else dropProject(task.projectId);
      }
    }),
    bus.on("task.removed", ({ taskId }) => {
      lastSeen.delete(taskId);
      dropAll();
    }),
    bus.on("agent.updated", dropAll),
    bus.on("agent.removed", dropAll),
    // A project's rules feed the agents' records (rulesCannotStop), which every project reads.
    bus.on("project.updated", dropAll),
    bus.on("engine.updated", dropAll),
    bus.on("project.removed", ({ projectId }) => dropProject(projectId)),
  ];

  const agentProjectIds = (agentId: string) =>
    db
      .query<{ projectId: string }, [string]>(
        "SELECT DISTINCT project_id AS projectId FROM tasks WHERE agent_id = ?1",
      )
      .all(agentId)
      .map((r) => r.projectId);

  /** Projects where the agent has tasks that are not archived: where it may still work. */
  const activeProjectIds = (agentId: string) =>
    db
      .query<{ projectId: string }, [string]>(
        "SELECT DISTINCT project_id AS projectId FROM tasks WHERE agent_id = ?1 AND archived_at IS NULL",
      )
      .all(agentId)
      .map((r) => r.projectId);

  const rulesCannotStop = (agent: Agent) =>
    !(deps.followsRules?.(agent) ?? true) &&
    activeProjectIds(agent.id).some((id) => deps.hasDenyRule?.(id) ?? false);

  const computeRecords = () =>
    new Map(
      agentRecordMetrics(db, periodOf(L.ADVISOR_RECORD_DAYS, now())).map((r) => [
        r.agent.id,
        { ...r, rulesCannotStop: rulesCannotStop(r.agent) },
      ]),
    );

  function cachedRecords(): Map<string, AgentRecordMetric> {
    if (!fresh(records)) records = { at: now(), value: computeRecords() };
    return records.value;
  }

  function readDismissed(): Map<string, number> {
    const stored = getSetting(db, DISMISSED_SETTING);
    if (stored === undefined) return new Map();
    const parsed = dismissedSchema.safeParse(stored);
    if (!parsed.success) {
      throw new Error(`Setting ${DISMISSED_SETTING} is invalid: ${z.prettifyError(parsed.error)}`);
    }
    const at = now();
    return new Map(Object.entries(parsed.data).filter(([, until]) => until > at));
  }

  async function computeProject(projectId: string, days: AdvisorDays): Promise<ProjectAnswer> {
    const metrics = await projectMetrics(db, projectId, periodOf(days, now()), deps.checkCommandOf);
    if (!metrics) throw new HttpError(404, "No such project.");
    return {
      view: {
        projectId,
        days,
        computedAt: metrics.period.now,
        metrics: headlineFigures(metrics),
        enoughData: metrics.finished.finished >= L.ADVISOR_ENOUGH_FINISHED,
      },
      tips: projectTips(metrics, cachedRecords()),
    };
  }

  function answer(projectId: string, days: AdvisorDays): Promise<ProjectAnswer> {
    const key = `${projectId}:${days}`;
    const cached = projects.get(key);
    if (fresh(cached)) return cached.value;
    const value = computeProject(projectId, days);
    const entry = { at: now(), value };
    projects.set(key, entry);
    // A failed computation is not cached; the next request tries again.
    value.catch(() => {
      if (projects.get(key) === entry) projects.delete(key);
    });
    return value;
  }

  /** Only an id the Advisor issues: a rule, the subject kind it names, and well-formed ids. */
  function parseTipId(id: string) {
    const parsed = tipIdSchema.safeParse(id);
    const [rulePart = "", kind = "", subject = ""] = parsed.success ? id.split(":") : [];
    const rule = tipRuleSchema.safeParse(rulePart);
    const ids = subject.split("+");
    const shape =
      rule.success && rule.data === "file_overlap"
        ? ids.length === 2 && (ids[0] ?? "") < (ids[1] ?? "")
        : ids.length === 1;
    if (
      !rule.success ||
      RULE_SUBJECT[rule.data] !== kind ||
      !shape ||
      !ids.every((part) => idSchema.safeParse(part).success)
    ) {
      throw new HttpError(400, `"${id}" is not a tip id.`);
    }
    return { id, rule: rule.data, kind, subject, ids };
  }

  /** Whether a tip with this id holds now, dismissed or not, in any period of its projects. */
  async function isCurrent(tip: ReturnType<typeof parseTipId>): Promise<boolean> {
    if (tip.rule === "earned_autonomy") {
      const record = cachedRecords().get(tip.subject);
      return record !== undefined && earnedAutonomy(record) !== null;
    }
    const projectIds =
      tip.kind === "project"
        ? [tip.subject]
        : tip.kind === "task"
          ? [getTask(db, tip.ids[0] ?? "")?.projectId ?? ""]
          : agentProjectIds(tip.subject);
    for (const projectId of projectIds) {
      if (!getProject(db, projectId)) continue;
      for (const days of [7, 30] as const) {
        if ((await answer(projectId, days)).tips.some((t) => t.id === tip.id)) return true;
      }
    }
    return false;
  }

  return {
    async view(projectId, days) {
      const { view, tips } = await answer(projectId, days);
      const dismissed = readDismissed();
      return { ...view, tips: tips.filter((tip) => !dismissed.has(tip.id)) };
    },

    agentRecords() {
      const all = cachedRecords();
      const dismissed = readDismissed();
      return [...all.values()].map((r) => {
        const tip = earnedAutonomy(r);
        return toRecord(r, tip && !dismissed.has(tip.id) ? tip : null, tip !== null);
      });
    },

    apply(id) {
      const tip = parseTipId(id);
      if (tip.rule !== "earned_autonomy") {
        throw new HttpError(400, "This tip opens a page in the app; there is nothing to apply.");
      }
      if (!getAgent(db, tip.subject)) throw new HttpError(404, "No such agent.");
      // Recomputed now, not read from the cache: the record may have changed since it was shown.
      const record = computeRecords().get(tip.subject);
      if (record?.rulesCannotStop) {
        throw new HttpError(
          409,
          rulesCannotStopMessage(deps.engineLabelOf?.(record.agent) ?? record.agent.engineId),
        );
      }
      const current = record ? earnedAutonomy(record) : null;
      if (!record || !current || current.action.type !== "set_agent_autonomy") {
        throw new HttpError(409, "This tip no longer holds; the agent's record has changed.");
      }
      const agent = updateAgent({ db, bus }, record.agent, {
        autonomy: "free",
        expectedRevision: record.agent.revision,
      });
      return {
        agent,
        undo: {
          method: "PATCH",
          path: `/api/agents/${agent.id}`,
          body: { autonomy: record.agent.autonomy, expectedRevision: agent.revision },
        },
      };
    },

    async dismiss(id) {
      const tip = parseTipId(id);
      if (!(await isCurrent(tip))) {
        throw new HttpError(404, "No such tip now; it may no longer hold.");
      }
      const until = now() + L.ADVISOR_DISMISS_MS;
      // readDismissed drops the expired entries; the cap keeps the newest dismissals.
      const kept = [...readDismissed()].filter(([key]) => key !== tip.id);
      kept.push([tip.id, until]);
      kept.sort((x, y) => y[1] - x[1]);
      db.query(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      ).run(
        DISMISSED_SETTING,
        JSON.stringify(Object.fromEntries(kept.slice(0, L.ADVISOR_DISMISSED_MAX))),
      );
      return { id: tip.id, until };
    },

    dispose() {
      for (const off of unsubscribe) off();
      dropAll();
    },
  };
}
