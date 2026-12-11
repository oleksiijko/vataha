import { describe, expect, test } from "bun:test";
import { duration } from "@shared/advisor-display";
import { type Agent, type Tip, tipSchema } from "@shared/contracts";
import { newId } from "@shared/ids";
import * as L from "@shared/limits";
import type {
  AgentRecordMetric,
  FinishedSummary,
  ProjectMetrics,
  ReviewMetric,
  WaitingMetric,
} from "./metrics";
import {
  byPriority,
  checksFailFirst,
  costOutlier,
  earnedAutonomy,
  fileOverlap,
  projectTips,
  reviewBacklog,
  rework,
  tokens,
  waitingOnYou,
} from "./rules";
import { DAY, HOUR, MINUTE, NOW } from "./test-kit";

const agent = (fields: Partial<Agent> = {}): Agent => ({
  id: newId(),
  name: "Mira",
  revision: 1,
  engineId: "fake",
  model: null,
  engineMode: null,
  autonomy: "ask",
  instructions: "",
  skills: [],
  color: "teal",
  createdAt: NOW,
  updatedAt: NOW,
  ...fields,
});

const mira = agent({ name: "Mira" });
const theo = agent({ name: "Theo" });
const agents = new Map([mira, theo].map((a) => [a.id, a]));
const projectId = newId();
const ctx = { projectId, days: 7, agents };

/** Every tip a rule returns must be a valid contract value. */
const valid = (tip: Tip | null) => {
  if (tip) tipSchema.parse(tip);
  return tip;
};

const waiting = (fields: Partial<WaitingMetric> = {}): WaitingMetric => ({
  totalMs: 0,
  waits: 0,
  tasks: 0,
  activeTasks: 0,
  byReason: [],
  byAgent: [],
  ...fields,
});

const summary = (fields: Partial<FinishedSummary> = {}): FinishedSummary => ({
  finished: 0,
  withUsage: 0,
  withoutUsage: 0,
  partialUsage: 0,
  medianTokens: null,
  reworkTasks: 0,
  reworkTurns: 0,
  ...fields,
});

test("durations and token counts read as short words", () => {
  expect(duration(20_000)).toBe("under a minute");
  expect(duration(45 * MINUTE)).toBe("45 m");
  expect(duration(3 * HOUR + 10 * MINUTE)).toBe("3 h 10 m");
  expect(duration(2 * HOUR)).toBe("2 h");
  expect(duration(2 * DAY + 4 * HOUR)).toBe("2 d 4 h");
  expect(tokens(950)).toBe("950");
  expect(tokens(410_400)).toBe("410k");
  expect(tokens(1_240_000)).toBe("1.2M");
});

describe("waiting_on_you", () => {
  const limit = L.WAITING_LIMIT_PER_DAY_MS * 7;
  const over = waiting({
    totalMs: limit + HOUR,
    waits: L.WAITING_MIN_WAITS,
    tasks: 3,
    byReason: [
      { kind: "permission", ms: limit, waits: 3 },
      { kind: "question", ms: HOUR, waits: 2 },
    ],
    byAgent: [
      { agentId: mira.id, ms: limit, waits: 4 },
      { agentId: theo.id, ms: HOUR, waits: 1 },
    ],
  });

  test("fires above the limit, names the largest reason and opens the agent behind most of it", () => {
    const tip = valid(waitingOnYou(over, ctx));
    expect(tip).toMatchObject({
      id: `waiting_on_you:project:${projectId}`,
      severity: "warning",
      subject: { kind: "project", id: projectId },
      action: { type: "open", route: `/agents?agent=${mira.id}`, label: "Open Mira" },
      evidence: { totalMs: limit + HOUR, waits: 5, topReason: "permission", topReasonMs: limit },
    });
    expect(tip?.title).toBe(
      "Tasks waited for you 3 h 20 m in the last 7 days, the largest share for permission answers (2 h 20 m).",
    );
  });

  test("opens the Inbox when no agent holds most of the waiting", () => {
    const spread = waiting({
      ...over,
      byAgent: [
        { agentId: mira.id, ms: over.totalMs / 3, waits: 2 },
        { agentId: theo.id, ms: over.totalMs / 3, waits: 2 },
        { agentId: null, ms: over.totalMs / 3, waits: 1 },
      ],
    });
    expect(waitingOnYou(spread, ctx)?.action).toEqual({
      type: "open",
      route: "/inbox",
      label: "Open Inbox",
    });
  });

  test("stays silent at the limit and below the sample size", () => {
    expect(waitingOnYou({ ...over, totalMs: limit }, ctx)).toBeNull();
    expect(waitingOnYou({ ...over, waits: L.WAITING_MIN_WAITS - 1 }, ctx)).toBeNull();
    // Many waits of one or two tasks are still one or two tasks.
    expect(waitingOnYou({ ...over, waits: 50, tasks: L.WAITING_MIN_TASKS - 1 }, ctx)).toBeNull();
  });

  test("the limit grows with the period", () => {
    expect(waitingOnYou(over, { ...ctx, days: 30 })).toBeNull();
  });
});

describe("review_backlog", () => {
  const review = (fields: Partial<ReviewMetric>): ReviewMetric => ({
    count: 0,
    medianMs: null,
    longestMs: null,
    longest: null,
    untimed: 0,
    ...fields,
  });
  const noCheck = { projectId, hasCheckCommand: false };

  test("fires when several tasks sit in Review, offering a check command when there is none", () => {
    const tip = valid(
      reviewBacklog(
        review({ count: L.REVIEW_BACKLOG_MIN_TASKS, medianMs: HOUR, longestMs: 3 * HOUR }),
        noCheck,
      ),
    );
    expect(tip?.title).toBe("4 tasks are in Review now; the longest for 3 h.");
    expect(tip?.action).toEqual({
      type: "open",
      route: `/settings?section=projects&project=${projectId}`,
      label: "Add a check command",
    });
  });

  test("fires when the tasks in Review have waited too long, offering flows when checks exist", () => {
    const tip = valid(
      reviewBacklog(review({ count: 3, medianMs: L.REVIEW_STALE_MS, longestMs: 2 * DAY }), {
        projectId,
        hasCheckCommand: true,
      }),
    );
    expect(tip?.title).toBe("3 tasks in Review have waited a median of 1 d; the longest for 2 d.");
    expect(tip?.action).toEqual({ type: "open", route: "/flows", label: "Open flows" });
  });

  test("stays silent below both thresholds and below the sample size", () => {
    expect(
      reviewBacklog(review({ count: 3, medianMs: HOUR, longestMs: HOUR }), noCheck),
    ).toBeNull();
    // Two tasks never make a tip, however long they wait.
    expect(
      reviewBacklog(review({ count: 2, medianMs: 3 * DAY, longestMs: 3 * DAY }), noCheck),
    ).toBeNull();
    // Three in review, but only two have a recorded entry: too few to time.
    expect(
      reviewBacklog(
        review({ count: 3, untimed: 1, medianMs: 3 * DAY, longestMs: 3 * DAY }),
        noCheck,
      ),
    ).toBeNull();
  });
});

describe("checks_fail_first", () => {
  test("fires when the first round fails in more than half the checked tasks", () => {
    const tip = valid(checksFailFirst({ checked: 6, failedFirst: 4 }, mira));
    expect(tip).toMatchObject({
      id: `checks_fail_first:agent:${mira.id}`,
      title: "Mira's first check round failed in 4 of 6 tasks.",
      action: { type: "open", route: `/agents?agent=${mira.id}` },
    });
  });

  test("stays silent at exactly half and below the sample size", () => {
    expect(checksFailFirst({ checked: 6, failedFirst: 3 }, mira)).toBeNull();
    expect(checksFailFirst({ checked: L.CHECKS_MIN_TASKS - 1, failedFirst: 4 }, mira)).toBeNull();
  });
});

describe("rework", () => {
  test("fires when finished tasks needed several more messages after Review", () => {
    const tip = valid(rework(summary({ reworkTasks: 5, reworkTurns: 12 }), mira));
    expect(tip?.title).toBe(
      "You sent Mira 2.4 more messages per task after it first reached Review (5 finished tasks).",
    );
    expect(tip?.action).toEqual({ type: "open", route: "/", label: "Open setup chat" });
  });

  test("stays silent below the average and below the sample size", () => {
    expect(rework(summary({ reworkTasks: 5, reworkTurns: 9 }), mira)).toBeNull();
    expect(
      rework(summary({ reworkTasks: L.REWORK_MIN_TASKS - 1, reworkTurns: 40 }), mira),
    ).toBeNull();
  });
});

describe("cost_outlier", () => {
  const spend = (a: Agent, medianTokens: number, withUsage = L.COST_MIN_TASKS) => ({
    agentId: a.id,
    ...summary({ finished: withUsage, withUsage, medianTokens }),
  });

  test("fires for the agent that spends several times more per finished task", () => {
    const tip = valid(costOutlier([spend(mira, 410_000), spend(theo, 100_000)], agents));
    expect(tip).toMatchObject({
      id: `cost_outlier:agent:${mira.id}`,
      title: "Mira used 4.1× the tokens per finished task that Theo did (median 410k vs 100k).",
      evidence: { medianTokens: 410_000, comparedMedianTokens: 100_000, comparedAgentId: theo.id },
    });
  });

  test("stays silent below the ratio, below the sample size and with one agent", () => {
    expect(costOutlier([spend(mira, 290_000), spend(theo, 100_000)], agents)).toBeNull();
    expect(
      costOutlier([spend(mira, 900_000), spend(theo, 100_000, L.COST_MIN_TASKS - 1)], agents),
    ).toBeNull();
    expect(costOutlier([spend(mira, 900_000)], agents)).toBeNull();
  });
});

describe("file_overlap", () => {
  test("names both tasks and lists the files", () => {
    const pair = {
      a: { taskId: "aaaaaaaaaaaa", title: "Fix login" },
      b: { taskId: "bbbbbbbbbbbb", title: "Refactor auth" },
      files: ["src/auth.ts", "src/login.ts"],
    };
    const tip = valid(fileOverlap(pair));
    expect(tip).toMatchObject({
      id: "file_overlap:task:aaaaaaaaaaaa+bbbbbbbbbbbb",
      title: "“Fix login” and “Refactor auth” changed 2 of the same files.",
      evidence: { fileCount: 2, files: "src/auth.ts\nsrc/login.ts" },
      subject: { kind: "task", id: "bbbbbbbbbbbb" },
      action: { type: "open", route: "/tasks/bbbbbbbbbbbb" },
    });
    expect(fileOverlap({ ...pair, files: ["src/auth.ts"] }).title).toContain("the same file.");
  });
});

describe("earned_autonomy", () => {
  const record = (fields: Partial<AgentRecordMetric> = {}): AgentRecordMetric => ({
    agent: mira,
    period: { days: 30, since: NOW - 30 * DAY, now: NOW },
    finished: summary({ finished: L.EARNED_MIN_FINISHED }),
    checks: { checked: 5, failedFirst: 1 },
    medianTurnMs: MINUTE,
    completedTurns: 20,
    untimedTurns: 0,
    permissionsAsked: L.EARNED_MIN_PERMISSIONS,
    permissionsAllowed: L.EARNED_MIN_PERMISSIONS,
    permissionsRefused: 0,
    ...fields,
  });

  test("fires for an Ask-first agent with a long clean record", () => {
    const tip = valid(earnedAutonomy(record()));
    expect(tip).toMatchObject({
      id: `earned_autonomy:agent:${mira.id}`,
      action: { type: "set_agent_autonomy", agentId: mira.id, autonomy: "free" },
    });
    expect(tip?.title).toBe(
      "Mira finished 10 tasks in 30 days; you allowed 5 permission requests and refused none, and checks passed first time in 4 of 5.",
    );
    // Without checks configured, the record is judged on the rest.
    expect(earnedAutonomy(record({ checks: { checked: 0, failedFirst: 0 } }))?.title).toBe(
      "Mira finished 10 tasks in 30 days; you allowed 5 permission requests and refused none.",
    );
  });

  test("stays silent when any part of the record falls short", () => {
    expect(earnedAutonomy(record({ agent: { ...mira, autonomy: "free" } }))).toBeNull();
    expect(
      earnedAutonomy(record({ finished: summary({ finished: L.EARNED_MIN_FINISHED - 1 }) })),
    ).toBeNull();
    // Requests still pending or cancelled were asked but not allowed.
    expect(
      earnedAutonomy(
        record({ permissionsAsked: 9, permissionsAllowed: L.EARNED_MIN_PERMISSIONS - 1 }),
      ),
    ).toBeNull();
    expect(earnedAutonomy(record({ permissionsRefused: 1 }))).toBeNull();
    expect(earnedAutonomy(record({ checks: { checked: 5, failedFirst: 2 } }))).toBeNull();
  });
});

test("project tips come most serious first and leave out agents that did not work there", () => {
  const limit = L.WAITING_LIMIT_PER_DAY_MS * 7;
  const metrics: ProjectMetrics = {
    projectId,
    period: { days: 7, since: NOW - 7 * DAY, now: NOW },
    hasCheckCommand: true,
    agents,
    waiting: waiting({
      totalMs: limit + 1,
      waits: 10,
      tasks: 4,
      byReason: [{ kind: "permission", ms: limit + 1, waits: 10 }],
    }),
    review: { count: 0, medianMs: null, longestMs: null, longest: null, untimed: 0 },
    checks: {
      checked: 6,
      failedFirst: 5,
      byAgent: [{ agentId: theo.id, checked: 6, failedFirst: 5 }],
    },
    finished: {
      ...summary(),
      byAgent: [{ agentId: theo.id, ...summary({ reworkTasks: 5, reworkTurns: 20 }) }],
    },
    activeAgentIds: [theo.id],
    overlap: {
      pairs: [
        {
          a: { taskId: "aaaaaaaaaaaa", title: "A" },
          b: { taskId: "bbbbbbbbbbbb", title: "B" },
          files: ["x"],
        },
      ],
      compared: 2,
      unread: 0,
    },
  };
  const clean = (a: Agent): AgentRecordMetric => ({
    agent: a,
    period: { days: 30, since: NOW - 30 * DAY, now: NOW },
    finished: summary({ finished: 20 }),
    checks: { checked: 0, failedFirst: 0 },
    medianTurnMs: null,
    completedTurns: 0,
    untimedTurns: 0,
    permissionsAsked: 10,
    permissionsAllowed: 10,
    permissionsRefused: 0,
  });
  const records = new Map([mira, theo].map((a) => [a.id, clean(a)]));
  const tips = projectTips(metrics, records);
  expect(tips.map((t) => t.rule)).toEqual([
    "file_overlap",
    "waiting_on_you",
    "checks_fail_first",
    "rework",
    "earned_autonomy",
  ]);
  // Mira has a clean record too, but did no work in this project.
  expect(tips.filter((t) => t.rule === "earned_autonomy").map((t) => t.subject.id)).toEqual([
    theo.id,
  ]);
  expect([...tips].reverse().sort(byPriority)).toEqual(tips);
});
