import { duration } from "@shared/advisor-display";
import type { Figure, State, Tip, TipRule } from "@shared/contracts";
import * as L from "@shared/limits";

export const METRICS = [
  {
    key: "waitedForYou",
    label: "Waited for you",
    kind: "duration",
    definition:
      "Time in Needs you, clipped to this period. Tasks still waiting count up to now; archived tasks count up to archiving. Waiting for a free slot does not count.",
  },
  {
    key: "inReviewNow",
    label: "In review now",
    kind: "number",
    definition:
      "Tasks in Review now, excluding flow block tasks. The time starts at their last recorded entry into Review.",
  },
  {
    key: "checksPassedFirstTime",
    label: "Checks passed first time",
    kind: "share",
    definition:
      "The share of checked tasks whose first check result ever passed, when that first result falls in this period.",
  },
  {
    key: "tokensPerFinishedTask",
    label: "Tokens per finished task",
    kind: "number",
    definition:
      "The median of reported turn tokens per task that is Done now and last moved to Done in this period. Tasks without usage are left out, not counted as zero.",
  },
] as const;

export function formatFigure(figure: Figure, kind: "duration" | "number" | "share"): string {
  if (figure.value === null) return "—";
  if (kind === "share") return `${Math.round(figure.value * 100)}%`;
  if (kind === "duration") return figure.value === 0 ? "0 m" : duration(figure.value);
  return Math.round(figure.value).toLocaleString("en-US");
}

export const TIP_DEFINITIONS: Record<TipRule, string> = {
  waiting_on_you: `At least ${L.WAITING_MIN_TASKS} tasks and ${L.WAITING_MIN_WAITS} waits, totalling more than ${duration(L.WAITING_LIMIT_PER_DAY_MS)} per day of the period. Each Needs you stretch is clipped to the period.`,
  review_backlog: `At least ${L.REVIEW_BACKLOG_MIN_TASKS} tasks in Review now, or at least ${L.REVIEW_STALE_MIN_TASKS} timed tasks with a median wait of ${duration(L.REVIEW_STALE_MS)}. Flow block tasks are left out.`,
  checks_fail_first: `More than ${L.CHECKS_FAIL_FIRST_SHARE * 100}% of first checks failed, across at least ${L.CHECKS_MIN_TASKS} checked tasks. Only the first check result ever for each task counts.`,
  rework: `At least ${L.REWORK_MIN_AVERAGE_TURNS} user turns after first reaching Review, averaged over at least ${L.REWORK_MIN_TASKS} finished tasks that reached Review.`,
  cost_outlier: `One agent's median reported tokens per finished task is at least ${L.COST_OUTLIER_RATIO} times another's in this project. Each needs at least ${L.COST_MIN_TASKS} finished tasks with reported usage.`,
  file_overlap: `Two active tasks changed the same files. Up to ${L.OVERLAP_MAX_TASKS} recent worktrees are read live; worktrees of one flow count as one task.`,
  earned_autonomy: `Across all projects over ${L.ADVISOR_RECORD_DAYS} days: at least ${L.EARNED_MIN_FINISHED} finished tasks, ${L.EARNED_MIN_PERMISSIONS} allowed permissions, none refused, and at least ${L.EARNED_MIN_CHECK_PASS_SHARE * 100}% first checks passed when checks ran. Never offered when project deny rules cannot stop the agent.`,
};

export function tipSubject(tip: Tip, state: State): string {
  switch (tip.subject.kind) {
    case "agent":
      return state.agents.find((agent) => agent.id === tip.subject.id)?.name ?? "Removed agent";
    case "project":
      return (
        state.projects.find((project) => project.id === tip.subject.id)?.name ?? "Removed project"
      );
    case "task":
      return state.tasks.find((task) => task.id === tip.subject.id)?.title ?? "Removed task";
    case "flow":
      return state.flows.find((flow) => flow.id === tip.subject.id)?.name ?? "Removed flow";
    case "block":
      return "Flow block";
  }
}

/** Core links predate the Project page; keep the action's meaning at the new destination. */
export function tipHref(route: string): string {
  const [path, query] = route.split("?");
  const params = new URLSearchParams(query);
  const project = params.get("project");
  if (path === "/settings" && params.get("section") === "projects" && project) {
    return `/projects/${encodeURIComponent(project)}?view=settings`;
  }
  return route;
}
