// The Advisor (docs/ARCHITECTURE.md, section 16): computes on request, caches each answer for
// ADVISOR_CACHE_MS per project and period, and changes something only when the user applies
// a tip. A task's status change, an agent edit or a project edit drops the cached answers.

import {
  type AdvisorDays,
  type AdvisorView,
  type AgentRecord,
  type ApplyTipResult,
  type DismissTipResult,
  type Figure,
  type Tip,
  timestampSchema,
  tipIdSchema,
} from "@shared/contracts";
import * as L from "@shared/limits";
import { z } from "zod";
import type { Bus } from "../bus";
import type { Db } from "../db/db";
import { getAgent, getSetting } from "../db/rows";
import { HttpError } from "../http/server";
import { updateAgent } from "../tasks/agents";
import {
  type AgentRecordMetric,
  agentRecordMetrics,
  type ProjectMetrics,
  periodOf,
  projectMetrics,
} from "./metrics";
import { earnedAutonomy, projectTips } from "./rules";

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
  dismiss(tipId: string): DismissTipResult;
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
        ? known(r.medianTurnMs, r.completedTurns)
        : unknown("No turn was completed."),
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

export function createAdvisor(deps: { db: Db; bus: Bus; now?: () => number }): Advisor {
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
        dropProject(task.projectId);
      }
    }),
    bus.on("task.removed", ({ taskId }) => {
      lastSeen.delete(taskId);
      dropAll();
    }),
    bus.on("agent.updated", dropAll),
    bus.on("agent.removed", dropAll),
    bus.on("project.updated", ({ project }) => dropProject(project.id)),
    bus.on("project.removed", ({ projectId }) => dropProject(projectId)),
  ];

  const computeRecords = () =>
    new Map(
      agentRecordMetrics(db, periodOf(L.ADVISOR_RECORD_DAYS, now())).map((r) => [r.agent.id, r]),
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
    const metrics = await projectMetrics(db, projectId, periodOf(days, now()));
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

  const parseTipId = (id: string) => {
    const parsed = tipIdSchema.safeParse(id);
    if (!parsed.success) throw new HttpError(400, `"${id}" is not a tip id.`);
    const [rule = "", kind = "", subject = ""] = parsed.data.split(":");
    return { id: parsed.data, rule, kind, subject };
  };

  return {
    async view(projectId, days) {
      const key = `${projectId}:${days}`;
      let entry = projects.get(key);
      if (!fresh(entry)) {
        const value = computeProject(projectId, days);
        entry = { at: now(), value };
        projects.set(key, entry);
        // A failed computation is not cached; the next request tries again.
        value.catch(() => {
          if (projects.get(key) === entry) projects.delete(key);
        });
      }
      const answer = await entry.value;
      const dismissed = readDismissed();
      return { ...answer.view, tips: answer.tips.filter((tip) => !dismissed.has(tip.id)) };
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
      const current = record ? earnedAutonomy(record) : null;
      if (!record || !current || current.action.type !== "set_agent_autonomy") {
        throw new HttpError(409, "This tip no longer holds; the agent's record has changed.");
      }
      const agent = updateAgent({ db, bus }, record.agent, { autonomy: "free" });
      return {
        agent,
        undo: {
          method: "PATCH",
          path: `/api/agents/${agent.id}`,
          body: { autonomy: record.agent.autonomy },
        },
      };
    },

    dismiss(id) {
      const tip = parseTipId(id);
      const until = now() + L.ADVISOR_DISMISS_MS;
      // readDismissed drops the expired entries, so the setting does not grow without end.
      const dismissed = Object.fromEntries(readDismissed());
      dismissed[tip.id] = until;
      db.query(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      ).run(DISMISSED_SETTING, JSON.stringify(dismissed));
      return { id: tip.id, until };
    },

    dispose() {
      for (const off of unsubscribe) off();
      dropAll();
    },
  };
}
