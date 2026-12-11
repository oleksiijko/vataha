// Advisor rules (docs/ARCHITECTURE.md, section 16). Each rule reads measured numbers and
// returns one tip or null; below its sample size it stays silent. A title states what was
// measured and never names a cause the data does not show.

import type { Agent, Tip, TipRule } from "@shared/contracts";
import * as L from "@shared/limits";
import type {
  AgentRecordMetric,
  AttentionKind,
  CheckCounts,
  FinishedSummary,
  OverlapPair,
  ProjectMetrics,
  ReviewMetric,
  WaitingMetric,
} from "./metrics";

// ─── Wording ─────────────────────────────────────────────────────────────────────────────

/** "3 h 10 m", "2 d 4 h", "45 m". */
export function duration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "under a minute";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  if (days > 0) return hours > 0 ? `${days} d ${hours} h` : `${days} d`;
  if (hours > 0) return rest > 0 ? `${hours} h ${rest} m` : `${hours} h`;
  return `${rest} m`;
}

/** "410k", "1.2M", "950". */
export function tokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${Math.round(count / 1_000)}k`;
  return String(Math.round(count));
}

const REASON_WORDS: Record<AttentionKind, string> = {
  permission: "permission answers",
  question: "answers to questions",
  failed: "failed turns",
  interrupted: "interrupted turns",
  room_paused: "paused rooms",
  gate: "gate approvals",
  // Section 19: a task at its token budget needs the user to raise it or continue anyway.
  budget: "used-up token budgets",
  // Section 22: an assembly part's landing that only the user can settle.
  landing: "held landings",
};
const reasonWords = (kind: AttentionKind | null) =>
  kind === null ? "reasons that were not recorded" : REASON_WORDS[kind];

const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);
const agentRoute = (agentId: string) => `/agents?agent=${agentId}`;
/** The subject kind each rule's tips name: the middle part of their ids. */
export const RULE_SUBJECT: Record<TipRule, Tip["subject"]["kind"]> = {
  waiting_on_you: "project",
  review_backlog: "project",
  checks_fail_first: "agent",
  rework: "agent",
  cost_outlier: "agent",
  file_overlap: "task",
  earned_autonomy: "agent",
};
const tipId = (rule: TipRule, subject: string) => `${rule}:${RULE_SUBJECT[rule]}:${subject}`;

// ─── Rules ───────────────────────────────────────────────────────────────────────────────

export interface ProjectContext {
  projectId: string;
  days: number;
  agents: ReadonlyMap<string, Agent>;
}

/** Tasks waited for the user longer than the limit for the period. */
export function waitingOnYou(waiting: WaitingMetric, ctx: ProjectContext): Tip | null {
  if (waiting.waits < L.WAITING_MIN_WAITS || waiting.tasks < L.WAITING_MIN_TASKS) return null;
  const limitMs = L.WAITING_LIMIT_PER_DAY_MS * ctx.days;
  if (waiting.totalMs <= limitMs) return null;
  const reason = waiting.byReason[0];
  const top = waiting.byAgent[0];
  const agent = top?.agentId ? ctx.agents.get(top.agentId) : undefined;
  // One agent behind most of the waiting: its settings are the place to look; else the Inbox.
  const action: Tip["action"] =
    agent && top && top.ms * 2 >= waiting.totalMs
      ? { type: "open", route: agentRoute(agent.id), label: `Open ${agent.name}` }
      : { type: "open", route: "/inbox", label: "Open Inbox" };
  const evidence: Tip["evidence"] = {
    totalMs: waiting.totalMs,
    waits: waiting.waits,
    tasks: waiting.tasks,
    limitMs,
    days: ctx.days,
  };
  if (reason) {
    evidence.topReason = reason.kind ?? "unrecorded";
    evidence.topReasonMs = reason.ms;
  }
  if (agent && top) {
    evidence.topAgentId = agent.id;
    evidence.topAgentMs = top.ms;
  }
  return {
    id: tipId("waiting_on_you", ctx.projectId),
    rule: "waiting_on_you",
    severity: "warning",
    title:
      `Tasks waited for you ${duration(waiting.totalMs)} in the last ${ctx.days} days` +
      (reason
        ? `, the largest share for ${reasonWords(reason.kind)} (${duration(reason.ms)}).`
        : "."),
    evidence,
    subject: { kind: "project", id: ctx.projectId },
    action,
  };
}

/** Several tasks sit in Review now, or the ones there have sat too long. */
export function reviewBacklog(
  review: ReviewMetric,
  ctx: { projectId: string; hasCheckCommand: boolean },
): Tip | null {
  const timed = review.count - review.untimed;
  const backlog = review.count >= L.REVIEW_BACKLOG_MIN_TASKS;
  const stale =
    timed >= L.REVIEW_STALE_MIN_TASKS &&
    review.medianMs !== null &&
    review.medianMs >= L.REVIEW_STALE_MS;
  if (!backlog && !stale) return null;
  const longest =
    review.longestMs === null ? "" : `; the longest for ${duration(review.longestMs)}`;
  const title = backlog
    ? `${review.count} tasks are in Review now${longest}.`
    : `${timed} tasks in Review have waited a median of ${duration(review.medianMs ?? 0)}${longest}.`;
  const evidence: Tip["evidence"] = { inReview: review.count };
  if (review.medianMs !== null) evidence.medianMs = review.medianMs;
  if (review.longestMs !== null) evidence.longestMs = review.longestMs;
  if (review.longest) evidence.longestTaskId = review.longest.taskId;
  return {
    id: tipId("review_backlog", ctx.projectId),
    rule: "review_backlog",
    severity: "warning",
    title,
    evidence,
    subject: { kind: "project", id: ctx.projectId },
    action: ctx.hasCheckCommand
      ? { type: "open", route: "/flows", label: "Open flows" }
      : {
          type: "open",
          route: `/settings?section=projects&project=${ctx.projectId}`,
          label: "Add a check command",
        },
  };
}

/** An agent's first check round fails more often than not. */
export function checksFailFirst(checks: CheckCounts, agent: Agent): Tip | null {
  if (checks.checked < L.CHECKS_MIN_TASKS) return null;
  if (checks.failedFirst <= checks.checked * L.CHECKS_FAIL_FIRST_SHARE) return null;
  return {
    id: tipId("checks_fail_first", agent.id),
    rule: "checks_fail_first",
    severity: "warning",
    title: `${agent.name}'s first check round failed in ${checks.failedFirst} of ${checks.checked} tasks.`,
    evidence: {
      checkedTasks: checks.checked,
      failedFirst: checks.failedFirst,
      failedShare: checks.failedFirst / checks.checked,
    },
    subject: { kind: "agent", id: agent.id },
    action: {
      type: "open",
      route: agentRoute(agent.id),
      label: `Open ${agent.name}'s instructions`,
    },
  };
}

/** Finished tasks needed several more user turns after they first reached Review. */
export function rework(finished: FinishedSummary, agent: Agent): Tip | null {
  if (finished.reworkTasks < L.REWORK_MIN_TASKS) return null;
  const average = finished.reworkTurns / finished.reworkTasks;
  if (average < L.REWORK_MIN_AVERAGE_TURNS) return null;
  return {
    id: tipId("rework", agent.id),
    rule: "rework",
    severity: "info",
    title: `You sent ${agent.name} ${average.toFixed(1)} more messages per task after it first reached Review (${finished.reworkTasks} finished tasks).`,
    evidence: {
      tasks: finished.reworkTasks,
      turnsAfterReview: finished.reworkTurns,
      averageTurns: average,
    },
    subject: { kind: "agent", id: agent.id },
    action: { type: "open", route: "/", label: "Open setup chat" },
  };
}

/** One agent spends several times more tokens per finished task than another in the project. */
export function costOutlier(
  byAgent: ReadonlyArray<FinishedSummary & { agentId: string | null }>,
  agents: ReadonlyMap<string, Agent>,
): Tip | null {
  const measured = byAgent.flatMap((s) => {
    const agent = s.agentId ? agents.get(s.agentId) : undefined;
    return agent && s.withUsage >= L.COST_MIN_TASKS && s.medianTokens !== null && s.medianTokens > 0
      ? [{ agent, summary: s, median: s.medianTokens }]
      : [];
  });
  if (measured.length < 2) return null;
  const sorted = [...measured].sort((a, b) => a.median - b.median);
  const low = sorted[0];
  const high = sorted[sorted.length - 1];
  if (!low || !high) return null;
  const ratio = high.median / low.median;
  if (ratio < L.COST_OUTLIER_RATIO) return null;
  return {
    id: tipId("cost_outlier", high.agent.id),
    rule: "cost_outlier",
    severity: "info",
    title: `${high.agent.name} used ${ratio.toFixed(1)}× the tokens per finished task that ${low.agent.name} did (median ${tokens(high.median)} vs ${tokens(low.median)}).`,
    evidence: {
      medianTokens: high.median,
      tasks: high.summary.withUsage,
      comparedAgentId: low.agent.id,
      comparedMedianTokens: low.median,
      comparedTasks: low.summary.withUsage,
      ratio,
    },
    subject: { kind: "agent", id: high.agent.id },
    action: { type: "open", route: agentRoute(high.agent.id), label: `Open ${high.agent.name}` },
  };
}

/** Two active tasks changed the same files. */
export function fileOverlap(pair: OverlapPair): Tip {
  const n = pair.files.length;
  const ids = [pair.a.taskId, pair.b.taskId].sort();
  return {
    id: tipId("file_overlap", ids.join("+")),
    rule: "file_overlap",
    severity: "warning",
    title: `“${pair.a.title}” and “${pair.b.title}” changed ${n === 1 ? "the same file" : `${n} of the same files`}.`,
    evidence: {
      taskA: pair.a.taskId,
      taskB: pair.b.taskId,
      fileCount: n,
      files: pair.files.slice(0, L.OVERLAP_FILES_SHOWN).join("\n"),
    },
    subject: { kind: "task", id: pair.b.taskId },
    action: { type: "open", route: `/tasks/${pair.b.taskId}`, label: "Open task" },
  };
}

/** An agent set to "Ask first" has a long record without a refusal or failing checks. */
export function earnedAutonomy(record: AgentRecordMetric): Tip | null {
  const { agent, finished, checks } = record;
  if (agent.autonomy !== "ask") return null;
  // Asking first is what stops it where the rules cannot; never suggest giving that up.
  if (record.rulesCannotStop) return null;
  if (finished.finished < L.EARNED_MIN_FINISHED) return null;
  if (record.permissionsAllowed < L.EARNED_MIN_PERMISSIONS || record.permissionsRefused > 0) {
    return null;
  }
  const passed = checks.checked - checks.failedFirst;
  if (checks.checked > 0 && passed < checks.checked * L.EARNED_MIN_CHECK_PASS_SHARE) return null;
  const checkPart =
    checks.checked > 0 ? `, and checks passed first time in ${passed} of ${checks.checked}` : "";
  return {
    id: tipId("earned_autonomy", agent.id),
    rule: "earned_autonomy",
    severity: "info",
    title: `${agent.name} finished ${finished.finished} tasks in ${record.period.days} days; you allowed ${record.permissionsAllowed} ${plural(record.permissionsAllowed, "permission request")} and refused none${checkPart}.`,
    evidence: {
      finishedTasks: finished.finished,
      permissionsAsked: record.permissionsAsked,
      permissionsAllowed: record.permissionsAllowed,
      permissionsRefused: record.permissionsRefused,
      checkedTasks: checks.checked,
      checksPassedFirst: passed,
      days: record.period.days,
    },
    subject: { kind: "agent", id: agent.id },
    action: { type: "set_agent_autonomy", agentId: agent.id, autonomy: "free" },
  };
}

// ─── All tips of a project ───────────────────────────────────────────────────────────────

const RULE_ORDER: readonly TipRule[] = [
  "file_overlap",
  "waiting_on_you",
  "review_backlog",
  "checks_fail_first",
  "rework",
  "cost_outlier",
  "earned_autonomy",
];

/** Warnings first, then the rule order above, then the id, so the list is stable. */
export function byPriority(a: Tip, b: Tip): number {
  if (a.severity !== b.severity) return a.severity === "warning" ? -1 : 1;
  const order = RULE_ORDER.indexOf(a.rule) - RULE_ORDER.indexOf(b.rule);
  return order !== 0 ? order : a.id.localeCompare(b.id);
}

/**
 * Every tip for a project, most serious first. `earned_autonomy` reads each agent's record
 * across projects; it is listed here for the agents that worked in this project.
 */
export function projectTips(
  m: ProjectMetrics,
  records: ReadonlyMap<string, AgentRecordMetric>,
): Tip[] {
  const ctx: ProjectContext = { projectId: m.projectId, days: m.period.days, agents: m.agents };
  const perAgent = <T extends { agentId: string | null }>(
    list: readonly T[],
    rule: (item: T, agent: Agent) => Tip | null,
  ) =>
    list.flatMap((item) => {
      const agent = item.agentId ? m.agents.get(item.agentId) : undefined;
      const tip = agent ? rule(item, agent) : null;
      return tip ? [tip] : [];
    });
  const tips = [
    waitingOnYou(m.waiting, ctx),
    reviewBacklog(m.review, { projectId: m.projectId, hasCheckCommand: m.hasCheckCommand }),
    ...perAgent(m.checks.byAgent, checksFailFirst),
    ...perAgent(m.finished.byAgent, rework),
    costOutlier(m.finished.byAgent, m.agents),
    ...m.overlap.pairs.map(fileOverlap),
    ...m.activeAgentIds.map((id) => {
      const record = records.get(id);
      return record ? earnedAutonomy(record) : null;
    }),
  ];
  return tips.flatMap((tip) => (tip ? [tip] : [])).sort(byPriority);
}
