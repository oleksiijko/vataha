// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
//
// The flow runner (docs/ARCHITECTURE.md, section 10). A run executes one block at a time
// from its frozen snapshot. Every change to one run goes through that run's queue, and each
// queued job saves the run's state together with the flow_events it decided in one
// transaction. Block tasks are hidden tasks of the flow card, created and started through
// the task service; the runner learns that one stopped from `task.updated` and reads its
// result from the `finish` tool or, for engines without MCP, a `<finish>` block.

import { type LaunchExtras, launchExtrasSchema } from "@shared/config";
import type {
  Agent,
  ApproveGate,
  Attention,
  Block,
  FinishInput,
  FinishResult,
  Flow,
  FlowActive,
  FlowEvent,
  FlowGraph,
  FlowHandoff,
  FlowReplayPage,
  FlowReplayQuery,
  FlowRun,
  FlowRunList,
  FlowRunListQuery,
  FlowRunView,
  PauseFlow,
  PickFlow,
  RequestChanges,
  RunFlow,
  Task,
} from "@shared/contracts";
import { agentSchema, usageSchema } from "@shared/contracts";
import { flowBudgetProblem, raiseFlowBudget, reportsFlowUsage } from "@shared/flow-budget";
import {
  agentIdsOf,
  blockAgentIds,
  blockOf,
  blockPorts,
  choiceName,
  decisionBaseline,
  edgeFor,
  graphProblems,
  labelKey,
  outgoing,
  reworkTarget,
} from "@shared/flow-graph";
import { outputProblem } from "@shared/flow-outputs";
import { newId } from "@shared/ids";
import { CHECK_OUTPUT_TAIL_BYTES, STATUS_TEXT_MAX, TITLE_MAX } from "@shared/limits";
import { expandSubflows } from "@shared/subflows";
import type { Bus } from "../bus";
import { type Db, transaction } from "../db/db";
import { requireRevision } from "../db/revision";
import {
  type FlowRunRow,
  flowEventToRow,
  flowRunFromRow,
  flowRunToRow,
  getAgent,
  getFlowRun,
  getFlowRunByTask,
  getProject,
  getRoomMessage,
  getTask,
  getTaskSession,
  type ItemRow,
  insertRow,
  itemFromRow,
  listFlowEvents,
  listTurns,
} from "../db/rows";
import type { EngineRegistry } from "../engines/types";
import { HttpError } from "../http/server";
import { ToolError } from "../mcp/server";
import { runShellCommand, type ShellResult } from "../platform/shell";
import type { Rooms } from "../rooms/rooms";
import { renderMessage } from "../rooms/wake";
import type { SessionManager } from "../sessions/types";
import { oneLine } from "../tasks/text";
import type { FlowCardChange, SetupRun, TaskRuntime } from "../tasks/types";
import {
  gitOk,
  headOf,
  repoOf,
  resolveCommit,
  uncommittedFiles,
  withoutRepoVariables,
  workspaceChanges,
} from "../workspaces/git";
import { parseFinishText, toResult } from "./finish";
import { evaluatePredicate, predicateText } from "./predicate";
import {
  authorNextPrompt,
  blockPrompt,
  CONTENDER_ROLE,
  criticFirstPrompt,
  criticNextPrompt,
  criticReview,
  type FinishRules,
  gateInstructions,
  handoffsText,
  judgeRole,
  reminderPrompt,
  teamRole,
} from "./prompts";
import { replayPage } from "./replay";
import type { FlowStore } from "./store";

export interface FlowRunnerDeps {
  db: Db;
  bus: Bus;
  tasks: TaskRuntime;
  rooms: Rooms;
  sessions: Pick<SessionManager, "isBusy">;
  engines: Pick<EngineRegistry, "get">;
  store: FlowStore;
  launchExtras: (agentId: string) => LaunchExtras;
  /** The project's cap on steps per run (section 19, `flowMaxSteps`); none when omitted. */
  maxStepsFor?: (projectId: string) => number;
}

/** The run routes of section 12, the `finish` tool, and the replay of section 17. */
export interface FlowRunner {
  /** Validates the flow and the agents, creates the flow card, its room and its workspace, and starts the first block. */
  run(flowId: string, input: RunFlow): Promise<FlowRun>;
  view(runId: string): FlowRunView;
  list(query: FlowRunListQuery): FlowRunList;
  approve(runId: string, input: ApproveGate): Promise<FlowRun>;
  pause(runId: string, input: PauseFlow): Promise<FlowRun>;
  requestChanges(runId: string, input: RequestChanges): Promise<FlowRun>;
  retry(runId: string, expectedRevision: number): Promise<FlowRun>;
  skip(runId: string, expectedRevision: number): Promise<FlowRun>;
  stop(runId: string, expectedRevision: number): Promise<FlowRun>;
  pick(runId: string, choice: PickFlow): Promise<FlowRun>;
  /** One page of the replay of section 17, newest first back to the start. */
  replay(runId: string, query: FlowReplayQuery): FlowReplayPage;
  /** The `finish` tool: records the calling block task's result; it counts when its turn ends. */
  recordFinish(taskId: string, input: FinishInput): Promise<string>;
  dispose(): void;
}

type EventOf<E extends FlowEvent> = E extends FlowEvent ? Pick<E, "kind" | "data"> : never;
type EventInput = EventOf<FlowEvent>;

interface Job {
  run: FlowRun;
  events: EventInput[];
  /** The state changed without an event (a result was recorded). */
  dirty: boolean;
}

type Role = "agent" | "member" | "contender" | "judge" | "author" | "critic";

const LETTERS = ["A", "B", "C", "D", "E"];
const MIRRORED: ReadonlySet<Attention["kind"]> = new Set(["permission", "question", "room_paused"]);
const DETAIL_MAX = 300;
const LIVE: ReadonlySet<FlowRun["status"]> = new Set(["running", "waiting", "blocked"]);
/** Blocks that work in the flow card's folder, so the project's setup command runs first. */
const IN_CARD_FOLDER: ReadonlySet<Block["type"]> = new Set(["agent", "team", "debate", "command"]);

const badRequest = (message: string) => new HttpError(400, message);
const conflict = (message: string) => new HttpError(409, message);
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createFlowRunner(deps: FlowRunnerDeps): FlowRunner {
  const { db, bus, tasks, rooms, sessions, engines, store } = deps;

  /** The tail of every run's queue. */
  const queues = new Map<string, Promise<void>>();
  /** Running command blocks, by run id. */
  /** The process a run waits for outside its queue: a command block's, or the setup command. */
  const commands = new Map<string, { controller: AbortController; cardId: string }>();
  /** The last turn of each block task whose end was already handled (events repeat). */
  const evaluated = new Map<string, string>();
  /** The first run of each started block task, until it has wound down. */
  const starting = new Map<string, Promise<unknown>>();
  let disposed = false;
  const budgetTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Steps a run may take before it blocks, and again after each retry of that block. */
  const stepsPerBatch = (graph: FlowGraph, projectId: string) =>
    Math.min(graph.maxSteps, deps.maxStepsFor?.(projectId) ?? graph.maxSteps);

  // ─── Queue and persistence ──────────────────────────────────────────────────────────────

  function exclusive<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    const previous = queues.get(runId) ?? Promise.resolve();
    const result = previous.then(fn, fn);
    const tail = result.then(
      () => {},
      () => {},
    );
    queues.set(runId, tail);
    tail.then(() => {
      if (queues.get(runId) === tail) queues.delete(runId);
    });
    return result;
  }

  const mustRun = (runId: string): FlowRun => {
    const run = getFlowRun(db, runId);
    if (!run) throw new HttpError(404, "There is no such flow run. It may have been deleted.");
    return run;
  };

  function save(job: Job): void {
    const run = job.run;
    run.updatedAt = Math.max(Date.now(), run.updatedAt + 1);
    const row = flowRunToRow(run);
    transaction(db, () => {
      db.query(
        "UPDATE flow_runs SET state = ?2, status = ?3, updated_at = ?4, revision = revision + 1 WHERE id = ?1",
      ).run(row.id, row.state, row.status, row.updated_at);
      if (!LIVE.has(run.status)) {
        db.query("DELETE FROM flow_run_agents WHERE run_id = ?1").run(run.id);
      }
      for (const event of job.events) {
        insertRow(
          db,
          "flow_events",
          flowEventToRow({ ...event, flowRunId: run.id, createdAt: run.updatedAt }),
        );
      }
    });
    job.events = [];
    job.dirty = false;
    const saved = getFlowRun(db, run.id);
    if (saved) {
      run.revision = saved.revision;
      bus.emit("flow_run.updated", { run: saved });
      armBudget(saved);
    }
  }

  /**
   * Runs `fn` alone for its run and saves what it changed. A refusal (HttpError, ToolError)
   * of a user's request changes nothing and answers the request. Any other failure, and a
   * refusal met by a job an event started (a turn ending, a command ending, a restart),
   * blocks the run with its message, so retry, skip and stop work.
   */
  function job<T>(
    runId: string,
    fn: (job: Job) => Promise<T>,
    fromEvent = false,
    expectedRevision?: number,
  ): Promise<T> {
    return exclusive(runId, async () => {
      if (disposed) throw new HttpError(503, "Vataha is stopping.");
      const ctx: Job = { run: mustRun(runId), events: [], dirty: false };
      if (expectedRevision !== undefined) requireRevision(ctx.run.revision, expectedRevision);
      try {
        const result = await fn(ctx);
        if (ctx.events.length > 0 || ctx.dirty) save(ctx);
        return result;
      } catch (error) {
        const refused = error instanceof HttpError || error instanceof ToolError;
        if (refused && !fromEvent) throw error;
        if (!refused) console.error(`[flows] run ${runId} failed:`, error);
        if (getFlowRun(db, runId) && LIVE.has(ctx.run.status)) {
          const active = ctx.run.state.active[0];
          const blockId =
            active?.blockId ?? ctx.run.state.blocked?.blockId ?? ctx.run.snapshot.startBlockId;
          setBlocked(ctx, {
            blockId,
            taskId: null,
            reason: refused
              ? `"${blockName(ctx.run)(blockId)}" could not go on: ${messageOf(error)}`
              : `The flow stopped on an error: ${messageOf(error)}`,
          });
          save(ctx);
        }
        throw refused
          ? error
          : new HttpError(500, `The flow stopped on an error: ${messageOf(error)}`);
      } finally {
        if (!disposed) refreshCard(runId);
      }
    });
  }

  /** A job started by an event, not by a request: what it cannot do blocks the run. */
  function background(runId: string, fn: (job: Job) => Promise<void>): void {
    if (disposed) return;
    job(runId, fn, true).catch((error: unknown) => {
      // Refusals and failures are on the run by now; a job queued before the core stopped, or
      // for a run deleted meanwhile, does nothing. Only a failure to record them is left.
      if (!(error instanceof HttpError || error instanceof ToolError)) {
        console.error(`[flows] run ${runId}:`, messageOf(error));
      }
    });
  }

  const event = (ctx: Job, e: EventInput) => ctx.events.push(e);

  // ─── Small readers ──────────────────────────────────────────────────────────────────────

  const activeOf = (run: FlowRun): FlowActive | null => run.state.active[0] ?? null;

  function mustBlock(run: FlowRun, blockId: string): Block {
    const block = blockOf(run.snapshot, blockId);
    if (!block) throw new Error(`The run's snapshot has no block "${blockId}".`);
    return block;
  }

  const blockName = (run: FlowRun) => (id: string) => blockOf(run.snapshot, id)?.name ?? id;

  function mustCard(run: FlowRun): Task {
    const card = getTask(db, run.taskId);
    if (!card) throw new HttpError(404, "The run's flow card no longer exists.");
    return card;
  }

  const resultOf = (active: FlowActive, taskId: string): FinishResult | null =>
    active.results?.find((r) => r.taskId === taskId)?.result ?? null;

  function setResult(active: FlowActive, taskId: string, result: FinishResult): void {
    active.results = [
      ...(active.results ?? []).filter((r) => r.taskId !== taskId),
      { taskId, result },
    ];
  }

  /** Forgets a task's result and reminder before it is prompted again. */
  function resetTask(active: FlowActive, taskId: string): void {
    active.results = (active.results ?? []).filter((r) => r.taskId !== taskId);
    active.reminded = (active.reminded ?? []).filter((id) => id !== taskId);
    active.accepted = (active.accepted ?? []).filter((id) => id !== taskId);
    if (active.outputProblems) delete active.outputProblems[taskId];
  }

  function roleOf(active: FlowActive, block: Block, taskId: string): Role {
    if (block.type === "debate")
      return active.debate?.criticTaskId === taskId ? "critic" : "author";
    if (block.type === "race") return active.race?.judgeTaskId === taskId ? "judge" : "contender";
    return block.type === "team" ? "member" : "agent";
  }

  /**
   * A result counts once its task's turn has ended: until then the agent may still change it.
   * A task deleted after it reported counts too.
   */
  function reported(active: FlowActive, taskId: string): boolean {
    const task = getTask(db, taskId);
    return (
      resultOf(active, taskId) !== null &&
      (task === null || (stopped(task) && (active.accepted ?? []).includes(taskId)))
    );
  }

  /** Finished contenders in race order. */
  const finishedContenders = (active: FlowActive): string[] =>
    (active.race?.contenders ?? []).filter((id) => reported(active, id));

  function rulesFor(run: FlowRun, active: FlowActive, block: Block, role: Role): FinishRules {
    if (role === "critic") return { verdict: true };
    if (role === "judge") return { winners: (active.race?.shown ?? []).map((s) => s.letter) };
    const outputSchema = "outputSchema" in block ? block.outputSchema : undefined;
    if (role !== "agent") return { outputSchema };
    const out = outgoing(run.snapshot, block.id);
    return {
      outputSchema,
      ...(out.length > 1 ? { choices: out.map((e) => choiceName(run.snapshot, e)) } : {}),
    };
  }

  /** What a predicate reads: the results of the block the run arrived from (none if skipped). */
  function predicateInputs(run: FlowRun): FlowHandoff[] {
    const from = run.state.inputsFrom;
    if (!from) return [];
    return run.state.handoffs.filter(
      (h) => h.blockId === from.blockId && h.step === from.step && h.source !== "gate",
    );
  }

  /** The next condition or loop reads what `block` hands on at this step. */
  const arrivedFrom = (ctx: Job, block: Block) => {
    ctx.run.state.inputsFrom = { blockId: block.id, step: ctx.run.state.steps };
  };

  function lastTurnOf(taskId: string) {
    const session = getTaskSession(db, taskId);
    return session ? { session, turn: listTurns(db, session.id).at(-1) ?? null } : null;
  }

  /** The `<finish>` block in what the agent wrote since the flow last prompted it. */
  function textFinish(taskId: string) {
    const session = getTaskSession(db, taskId);
    if (!session) return null;
    const turns = listTurns(db, session.id);
    const from = Math.max(
      0,
      turns.findLastIndex((t) => t.origin === "flow"),
    );
    const window = new Set(turns.slice(from).map((t) => t.id));
    const text = db
      .query<ItemRow, [string]>(
        "SELECT * FROM items WHERE session_id = ?1 AND kind = 'agent_message' ORDER BY seq",
      )
      .all(session.id)
      .filter((row) => row.turn_id !== null && window.has(row.turn_id))
      .map(itemFromRow)
      .map((item) => (item.kind === "agent_message" ? item.text : ""))
      .join("\n");
    return parseFinishText(text);
  }

  const handoffFrom = (
    run: FlowRun,
    block: Block,
    taskId: string | null,
    result: FinishResult,
  ): FlowHandoff => ({
    blockId: block.id,
    taskId,
    summary: result.summary,
    outcome: result.outcome,
    next: result.next,
    at: Date.now(),
    source: "agent",
    step: run.state.steps,
    verdict: result.verdict,
    data: result.data,
  });

  // ─── The flow card ──────────────────────────────────────────────────────────────────────

  function cardChange(run: FlowRun): FlowCardChange {
    const name = blockName(run);
    switch (run.status) {
      case "waiting":
        return {
          status: "needs_you",
          attention: {
            kind: "gate",
            detail:
              oneLine(run.state.waiting?.reason ?? "The flow waits for you.", DETAIL_MAX) ?? "",
          },
          activity: null,
        };
      case "blocked":
        return {
          status: "needs_you",
          attention: {
            kind: run.state.blocked?.kind === "budget" ? "budget" : "failed",
            detail: oneLine(run.state.blocked?.reason ?? "The flow is blocked.", DETAIL_MAX) ?? "",
          },
          activity: null,
        };
      case "completed":
      case "stopped":
        return { status: "review", attention: null, activity: null };
      case "running": {
        const active = activeOf(run);
        if (!active) return { status: "working", attention: null, activity: null };
        for (const id of active.taskIds) {
          const task = getTask(db, id);
          if (task?.status === "needs_you" && task.attention && MIRRORED.has(task.attention.kind)) {
            return {
              status: "needs_you",
              attention: {
                kind: task.attention.kind,
                detail:
                  oneLine(`${name(active.blockId)}: ${task.attention.detail}`, DETAIL_MAX) ?? "",
              },
              activity: null,
            };
          }
        }
        const what = active.preparing ? "setup" : (active.command ?? name(active.blockId));
        return {
          status: "working",
          attention: null,
          activity: oneLine(`Running ${what}`, STATUS_TEXT_MAX),
        };
      }
    }
  }

  function refreshCard(runId: string): void {
    const run = getFlowRun(db, runId);
    const card = run ? getTask(db, run.taskId) : null;
    if (!run || !card || card.archivedAt !== null) return;
    try {
      tasks.setFlowCard(card.id, cardChange(run));
    } catch (error) {
      console.error(`[flows] could not update the flow card of ${runId}:`, error);
    }
  }

  // ─── Decisions ──────────────────────────────────────────────────────────────────────────

  function setWaiting(
    ctx: Job,
    w: {
      blockId: string;
      kind: "gate" | "pick" | "branch" | "pause";
      reason: string;
      options?: string[];
    },
  ): void {
    ctx.run.status = "waiting";
    delete ctx.run.state.pauseAfterBlock;
    ctx.run.state.waiting = { ...w, since: Date.now() };
    ctx.run.state.blocked = null;
    if (w.kind === "gate") event(ctx, { kind: "gate_waiting", data: { blockId: w.blockId } });
    else
      event(ctx, { kind: "waiting", data: { blockId: w.blockId, kind: w.kind, reason: w.reason } });
  }

  function setBlocked(
    ctx: Job,
    b: {
      blockId: string;
      taskId: string | null;
      reason: string;
      kind?: "failed" | "debate" | "max_steps" | "budget";
      objections?: string[];
    },
  ): void {
    ctx.run.status = "blocked";
    ctx.run.state.blocked = { kind: "failed", ...b, since: Date.now() };
    ctx.run.state.waiting = null;
    event(ctx, {
      kind: "blocked",
      data: { blockId: b.blockId, reason: b.reason, kind: b.kind ?? "failed" },
    });
  }

  function collectUsage(ctx: Job): Record<string, number | null> {
    const usage = { ...ctx.run.state.reportedUsage };
    const turns = db
      .query<{ id: string; usage: string | null }, [string]>(
        "SELECT turns.id, turns.usage FROM turns JOIN sessions ON sessions.id = turns.session_id JOIN tasks ON tasks.id = sessions.task_id WHERE tasks.parent_task_id = ?1 AND turns.status != 'running'",
      )
      .all(ctx.run.taskId);
    for (const turn of turns)
      usage[turn.id] =
        turn.usage === null ? null : usageSchema.parse(JSON.parse(turn.usage)).totalTokens;
    if (JSON.stringify(usage) !== JSON.stringify(ctx.run.state.reportedUsage ?? {})) {
      ctx.run.state.reportedUsage = usage;
      ctx.dirty = true;
    }
    return usage;
  }

  async function holdBudget(
    ctx: Job,
    blockId: string,
    resume: "enter" | "settle" | "restart" | "waiting",
  ): Promise<boolean> {
    const reason = flowBudgetProblem(
      ctx.run.state.budgetLimit,
      collectUsage(ctx),
      (Date.now() - ctx.run.createdAt) / 60_000,
    );
    if (!reason) return false;
    const waiting = ctx.run.state.waiting;
    ctx.run.state.budgetResume = resume;
    setBlocked(ctx, { blockId, taskId: null, kind: "budget", reason });
    if (resume === "waiting") ctx.run.state.waiting = waiting;
    if (resume === "restart" || resume === "settle") {
      const busy = ctx.run.state.active.some((active) =>
        active.taskIds.some((id) => {
          const session = getTaskSession(db, id);
          return session && sessions.isBusy(session.id);
        }),
      );
      if (busy || resume === "restart") {
        ctx.run.state.budgetResume = "restart";
        await abandonActive(ctx);
      }
    }
    return true;
  }

  function armBudget(run: FlowRun): void {
    clearTimeout(budgetTimers.get(run.id));
    budgetTimers.delete(run.id);
    const minutes = run.state.budgetLimit?.maxMinutes;
    if (disposed || minutes === undefined || (run.status !== "running" && run.status !== "waiting"))
      return;
    const delay = Math.min(
      2_147_483_647,
      Math.max(1, run.createdAt + minutes * 60_000 - Date.now()),
    );
    const timer = setTimeout(() => {
      budgetTimers.delete(run.id);
      background(run.id, async (ctx) => {
        if (ctx.run.status !== "running" && ctx.run.status !== "waiting") return;
        const blockId = ctx.run.state.waiting?.blockId ?? activeOf(ctx.run)?.blockId;
        if (blockId)
          await holdBudget(ctx, blockId, ctx.run.status === "waiting" ? "waiting" : "restart");
        armBudget(ctx.run);
      });
    }, delay);
    timer.unref();
    budgetTimers.set(run.id, timer);
  }

  /** Stops what the active block still runs; its tasks and results stay as history. */
  async function abandonActive(ctx: Job): Promise<void> {
    const command = commands.get(ctx.run.id);
    if (command) {
      command.controller.abort();
      commands.delete(ctx.run.id);
    }
    for (const active of ctx.run.state.active) {
      for (const id of active.taskIds) {
        const session = getTaskSession(db, id);
        const task = getTask(db, id);
        if (!task || (task.status !== "working" && !(session && sessions.isBusy(session.id)))) {
          continue;
        }
        try {
          await tasks.stop(id);
        } catch (error) {
          if (!(error instanceof HttpError && error.status === 409)) {
            console.error(`[flows] could not stop block task ${id}:`, error);
          }
        }
      }
    }
  }

  /** Removes the race contenders' worktrees and branches; the run has ended. */
  async function releaseContenders(ctx: Job): Promise<void> {
    for (const id of ctx.run.state.contenders ?? []) {
      if (!getTask(db, id)?.worktreePath) continue;
      try {
        await tasks.releaseWorkspace(id);
      } catch (error) {
        console.error(`[flows] could not remove the worktree of contender ${id}:`, error);
      }
    }
    ctx.run.state.contenders = [];
  }

  async function complete(ctx: Job): Promise<void> {
    delete ctx.run.state.pauseAfterBlock;
    ctx.run.status = "completed";
    ctx.run.state.active = [];
    ctx.run.state.waiting = null;
    ctx.run.state.blocked = null;
    event(ctx, { kind: "completed", data: {} });
    await releaseContenders(ctx);
  }

  async function stopRun(ctx: Job, reason: string | null): Promise<void> {
    await abandonActive(ctx);
    delete ctx.run.state.pauseAfterBlock;
    ctx.run.status = "stopped";
    ctx.run.state.waiting = null;
    ctx.run.state.blocked = null;
    event(ctx, { kind: "stopped", data: { reason } });
    await releaseContenders(ctx);
  }

  /** Marks a finished block's tasks done; one still winding down its first run is marked when it has. */
  function markDone(taskIds: readonly string[]): void {
    for (const id of taskIds) {
      const attempt = () => {
        const task = getTask(db, id);
        if (
          !task ||
          task.archivedAt !== null ||
          task.status === "done" ||
          task.status === "working"
        ) {
          return;
        }
        tasks.markDone(id);
      };
      try {
        attempt();
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        starting.get(id)?.finally(() => {
          if (disposed) return;
          try {
            attempt();
          } catch (late) {
            if (!(late instanceof HttpError))
              console.error(`[flows] could not mark ${id} done:`, late);
          }
        });
      }
    }
  }

  /** A control block's labelled way out; a port without an edge ends the path, and the run. */
  async function followPort(ctx: Job, block: Block, port: string): Promise<void> {
    const edge = outgoing(ctx.run.snapshot, block.id).find((e) => labelKey(e.label) === port);
    if (!edge) return complete(ctx);
    return enterBlock(ctx, edge.to);
  }

  /** The way on after a block that chooses with `finish.next`; ambiguity asks the user. */
  async function follow(ctx: Job, block: Block, next: string | null): Promise<void> {
    const graph = ctx.run.snapshot;
    const out = outgoing(graph, block.id);
    const [only] = out;
    if (!only) return complete(ctx);
    if (out.length === 1) return enterBlock(ctx, only.to);
    const edge = next === null ? undefined : edgeFor(graph, block.id, next);
    if (edge) {
      event(ctx, {
        kind: "decided",
        data: {
          blockId: block.id,
          label: choiceName(graph, edge),
          detail: `the agent chose "${next}"`,
        },
      });
      return enterBlock(ctx, edge.to);
    }
    setWaiting(ctx, {
      blockId: block.id,
      kind: "branch",
      reason:
        next === null
          ? `"${block.name}" did not say where to go next. Choose the way on.`
          : `"${block.name}" chose "${next}", which is not one of its ways on. Choose the way on.`,
      options: out.map((e) => choiceName(graph, e)),
    });
  }

  /** Continues past a block without running it again (skip): a control block asks the user. */
  async function skipPast(ctx: Job, block: Block): Promise<void> {
    if (blockPorts(block).length > 0) {
      const options = outgoing(ctx.run.snapshot, block.id).map((e) => labelKey(e.label));
      if (options.length === 0) return complete(ctx);
      setWaiting(ctx, {
        blockId: block.id,
        kind: "branch",
        reason: `"${block.name}" was skipped. Choose the way on.`,
        options,
      });
      return;
    }
    return follow(ctx, block, null);
  }

  /** Hands the block's results on and moves to the next block. */
  async function finishBlock(
    ctx: Job,
    block: Block,
    handoffs: FlowHandoff[],
    next: string | null,
  ): Promise<void> {
    const active = activeOf(ctx.run);
    for (const h of handoffs) {
      ctx.run.state.handoffs.push(h);
      event(ctx, {
        kind: "block_finished",
        data: { blockId: block.id, taskId: h.taskId, summary: h.summary, next: h.next },
      });
    }
    ctx.run.state.active = [];
    arrivedFrom(ctx, block);
    if (active) markDone(active.taskIds);
    await follow(ctx, block, next);
  }

  // ─── Starting blocks ────────────────────────────────────────────────────────────────────

  /** Why an agent cannot run a block now, or null. */
  function agentProblem(agent: Agent): string | null {
    const engine = engines.get(agent.engineId);
    if (!engine)
      return `${agent.name} uses the engine "${agent.engineId}", which Vataha does not know.`;
    if (engine.enabled === false) {
      return `${agent.name} uses a disabled engine. Enable it in Settings before retrying.`;
    }
    if (engine.status?.installed === false) {
      return `${agent.name} uses ${engine.label}, which is not installed. ${engine.installHint}`;
    }
    return null;
  }

  /** Creates a block's tasks one by one; when one fails, the ones made so far go again. */
  async function createAll(specs: Array<() => Promise<Task>>): Promise<Task[]> {
    const created: Task[] = [];
    try {
      for (const make of specs) created.push(await make());
      return created;
    } catch (error) {
      for (const task of created) {
        await tasks.remove(task.id, { force: true }).catch((late: unknown) => {
          console.error(`[flows] could not remove block task ${task.id}:`, late);
        });
      }
      throw error;
    }
  }

  function frozenLaunch(runId: string, agentId: string) {
    const row = db
      .query<{ agent: string; launch_extras: string; current_id: string | null }, [string, string]>(
        `SELECT saved.agent, saved.launch_extras, agents.id AS current_id
         FROM flow_run_agents AS saved LEFT JOIN agents ON agents.id = saved.agent_id
         WHERE saved.run_id = ?1 AND saved.agent_id = ?2`,
      )
      .get(runId, agentId);
    if (!row) {
      throw new Error(
        "This run has no saved Agent settings. Stop it and start a new run to review the current settings.",
      );
    }
    if (!row.current_id)
      throw new Error(
        "This Agent no longer exists. Choose another in the Flow and start a new run.",
      );
    const agent = agentSchema.parse(JSON.parse(row.agent));
    if (agent.id !== agentId)
      throw new Error("The saved Agent does not match this step. Start a new run.");
    return { agent, extras: launchExtrasSchema.parse(JSON.parse(row.launch_extras)) };
  }

  function beginTask(run: FlowRun, task: Task): void {
    const taskId = task.id;
    if (!task.agentId) throw new Error("This step has no Agent. Choose one and start a new run.");
    const { done } = tasks.begin(taskId, frozenLaunch(run.id, task.agentId));
    // A failure is recorded on the task (needs_you, failed); its update reaches `settle`.
    const quiet = done.catch(() => {});
    starting.set(taskId, quiet);
    quiet.then(() => {
      if (starting.get(taskId) === quiet) starting.delete(taskId);
    });
  }

  const titleFor = (block: Block, suffix?: string) =>
    [block.name, suffix].filter(Boolean).join(" · ").slice(0, TITLE_MAX);

  async function createBlockTask(
    ctx: Job,
    block: Block,
    spec: {
      agentId: string;
      access: "write" | "read";
      prompt: string;
      title: string;
      ownWorktreeFrom?: string;
    },
  ): Promise<Task> {
    const card = mustCard(ctx.run);
    const task = await tasks.create({
      kind: "single",
      projectId: card.projectId,
      parentTaskId: card.id,
      agentId: spec.agentId,
      prompt: spec.prompt,
      title: spec.title,
      flowBlockId: block.id,
      access: spec.access,
      ...(spec.ownWorktreeFrom !== undefined ? { ownWorktreeFrom: spec.ownWorktreeFrom } : {}),
    });
    if (card.roomId) rooms.addMember(card.roomId, task.id);
    return getTask(db, task.id) ?? task;
  }

  function promptInput(ctx: Job, block: Block, instructions: string) {
    return {
      flowName: mustCard(ctx.run).title,
      goal: ctx.run.state.goal,
      originalQuestion: ctx.run.state.whatIf?.question,
      roomBrief: ctx.run.state.roomBrief?.text,
      blockName: block.name,
      instructions,
      outputSchema: "outputSchema" in block ? block.outputSchema : undefined,
      handoffs: handoffsText(ctx.run.state.handoffs, blockName(ctx.run)),
      gateInstructions: gateInstructions(ctx.run.state.handoffs),
    };
  }

  function startActive(ctx: Job, active: FlowActive): void {
    ctx.run.state.active = [active];
    event(ctx, {
      kind: "block_started",
      data: { blockId: active.blockId, taskIds: active.taskIds },
    });
  }

  /** The flow card's branch tip: where race contenders start from. */
  async function flowTip(ctx: Job): Promise<string> {
    const card = mustCard(ctx.run);
    await tasks.ensureWorkspace(card.id);
    const fresh = mustCard(ctx.run);
    const project = getProject(db, fresh.projectId);
    const repo = project ? await repoOf(project.path) : null;
    if (!repo || fresh.isolation !== "worktree" || !fresh.branch) {
      throw new Error("A race needs the project in git, so each contender gets its own worktree.");
    }
    const tip = await resolveCommit(repo.root, `refs/heads/${fresh.branch}`);
    if (!tip) throw new Error(`The flow's branch ${fresh.branch} has no commit.`);
    return tip;
  }

  async function startBlock(ctx: Job, block: Block): Promise<void> {
    const now = Date.now();
    // Checked before any task exists, so a block that cannot start leaves nothing behind.
    for (const agentId of blockAgentIds(block)) {
      const problem = agentProblem(frozenLaunch(ctx.run.id, agentId).agent);
      if (problem) throw new Error(problem);
    }
    switch (block.type) {
      case "agent": {
        const task = await createBlockTask(ctx, block, {
          agentId: block.agentId,
          access: block.access,
          title: titleFor(block),
          prompt: blockPrompt({
            ...promptInput(ctx, block, block.instructions),
            rules: rulesFor(
              ctx.run,
              { blockId: block.id, taskIds: [], startedAt: now },
              block,
              "agent",
            ),
          }),
        });
        startActive(ctx, { blockId: block.id, taskIds: [task.id], startedAt: now });
        beginTask(ctx.run, task);
        return;
      }
      case "team": {
        const members = await createAll(
          block.members.map(
            (member) => () =>
              createBlockTask(ctx, block, {
                agentId: member.agentId,
                access: member.access,
                title: titleFor(
                  block,
                  member.role.trim() || frozenLaunch(ctx.run.id, member.agentId).agent.name,
                ),
                prompt: "(the prompt follows once the whole team is in the room)",
              }),
          ),
        );
        const card = mustCard(ctx.run);
        const handles = new Map(
          (card.roomId ? rooms.get(card.roomId).members : []).map((m) => [m.taskId, m.handle]),
        );
        members.forEach((task, i) => {
          const member = block.members[i];
          const others = members
            .filter((t) => t.id !== task.id)
            .map((t) => {
              const role = block.members[members.indexOf(t)]?.role.trim();
              return `@${handles.get(t.id) ?? "teammate"}${role ? ` (${role})` : ""}`;
            });
          tasks.update(task.id, {
            prompt: blockPrompt({
              ...promptInput(ctx, block, block.instructions),
              role: teamRole(member?.role ?? "", others),
              rules: {},
            }),
          });
        });
        startActive(ctx, { blockId: block.id, taskIds: members.map((t) => t.id), startedAt: now });
        for (const task of members) beginTask(ctx.run, task);
        return;
      }
      case "race": {
        const tip = await flowTip(ctx);
        const contenders = await createAll(
          block.contenders.map(
            (contender, i) => () =>
              createBlockTask(ctx, block, {
                agentId: contender.agentId,
                access: "write",
                title: titleFor(block, `contender ${LETTERS[i] ?? i + 1}`),
                prompt: blockPrompt({
                  ...promptInput(ctx, block, block.instructions),
                  role: CONTENDER_ROLE,
                  rules: {},
                }),
                ownWorktreeFrom: tip,
              }),
          ),
        );
        const ids = contenders.map((t) => t.id);
        ctx.run.state.contenders = [...(ctx.run.state.contenders ?? []), ...ids];
        startActive(ctx, {
          blockId: block.id,
          taskIds: ids,
          startedAt: now,
          race: { contenders: ids, judgeTaskId: null },
        });
        for (const task of contenders) beginTask(ctx.run, task);
        return;
      }
      case "debate": {
        const card = mustCard(ctx.run);
        await tasks.ensureWorkspace(card.id);
        const worktree = mustCard(ctx.run).worktreePath;
        const baseSha = worktree ? await headOf(worktree) : null;
        const author = await createBlockTask(ctx, block, {
          agentId: block.authorAgentId,
          access: "write",
          title: titleFor(block, "author"),
          prompt: blockPrompt({
            ...promptInput(ctx, block, block.instructions),
            role: "You are the author of this step. When you report, a critic reviews your work and may send it back with objections.",
            rules: {},
          }),
        });
        startActive(ctx, {
          blockId: block.id,
          taskIds: [author.id],
          startedAt: now,
          debate: {
            authorTaskId: author.id,
            criticTaskId: null,
            phase: "author",
            round: 1,
            baseSha,
            objections: [],
          },
        });
        beginTask(ctx.run, author);
        return;
      }
      case "gate":
        setWaiting(ctx, {
          blockId: block.id,
          kind: "gate",
          reason: block.prompt.trim() || `Approve "${block.name}" to go on.`,
        });
        return;
      case "subflow":
        throw new Error("A subflow was not expanded before the run started.");
      case "switch": {
        let port = "default";
        for (const entry of block.cases) {
          const decided = evaluatePredicate(entry.when, predicateInputs(ctx.run));
          if (!decided.ok) return undecidable(ctx, block, decided.error);
          if (decided.value) {
            port = labelKey(entry.label);
            break;
          }
        }
        event(ctx, {
          kind: "decided",
          data: { blockId: block.id, label: port, detail: `Matched ${port}` },
        });
        return followPort(ctx, block, port);
      }
      case "condition": {
        const decided = evaluatePredicate(block.when, predicateInputs(ctx.run));
        if (!decided.ok) return undecidable(ctx, block, decided.error);
        const port = decided.value ? "yes" : "no";
        event(ctx, {
          kind: "decided",
          data: {
            blockId: block.id,
            label: port,
            detail: `${predicateText(block.when)} is ${decided.value}`,
          },
        });
        return followPort(ctx, block, port);
      }
      case "loop": {
        const loops = { ...(ctx.run.state.loops ?? {}) };
        const round = (loops[block.id] ?? 0) + 1;
        loops[block.id] = round;
        ctx.run.state.loops = loops;
        const decided =
          round >= block.maxRounds
            ? { ok: true as const, value: false }
            : evaluatePredicate(block.until, predicateInputs(ctx.run));
        if (!decided.ok) return undecidable(ctx, block, decided.error);
        const done = decided.value || round >= block.maxRounds;
        const detail = decided.value
          ? `${predicateText(block.until)} holds after ${round} round${round === 1 ? "" : "s"}`
          : done
            ? `reached its limit of ${block.maxRounds} rounds`
            : `round ${round} of at most ${block.maxRounds}`;
        if (done) delete loops[block.id];
        event(ctx, {
          kind: "decided",
          data: { blockId: block.id, label: done ? "done" : "again", detail },
        });
        return followPort(ctx, block, done ? "done" : "again");
      }
      case "command": {
        const { cwd } = await tasks.ensureWorkspace(mustCard(ctx.run).id);
        startActive(ctx, {
          blockId: block.id,
          taskIds: [],
          startedAt: now,
          command: block.command,
        });
        startCommand(ctx.run, block, cwd);
        return;
      }
    }
  }

  function undecidable(ctx: Job, block: Block, error: string): void {
    const options = outgoing(ctx.run.snapshot, block.id).map((e) => labelKey(e.label));
    if (!options.length) {
      setBlocked(ctx, {
        blockId: block.id,
        taskId: null,
        reason: `"${block.name}" cannot decide: ${error}. Connect a way on, or skip this block.`,
      });
      return;
    }
    setWaiting(ctx, {
      blockId: block.id,
      kind: "branch",
      reason: `"${block.name}" cannot decide: ${error}. Choose the way on.`,
      options,
    });
  }

  async function enterBlock(ctx: Job, blockId: string, countStep = true): Promise<void> {
    const { run } = ctx;
    const block = mustBlock(run, blockId);
    if (await holdBudget(ctx, blockId, "enter")) return;
    if (countStep && run.state.pauseAfterBlock) {
      return setWaiting(ctx, { kind: "pause", blockId, reason: `Paused before "${block.name}".` });
    }
    const batch = stepsPerBatch(run.snapshot, run.state.projectId);
    const limit = run.state.stepLimit ?? batch;
    if (countStep) {
      if (run.state.steps >= limit) {
        return setBlocked(ctx, {
          blockId,
          taskId: null,
          kind: "max_steps",
          reason: `The run reached its limit of ${limit} steps before "${block.name}". Retry to allow ${batch} more.`,
        });
      }
      run.state.steps += 1;
    }
    run.status = "running";
    run.state.waiting = null;
    run.state.blocked = null;
    await startOrBlock(ctx, block);
  }

  /** Starts `block`, after the project's setup command when its folder still needs it. */
  async function startOrBlock(ctx: Job, block: Block): Promise<void> {
    try {
      const card = mustCard(ctx.run);
      if (IN_CARD_FOLDER.has(block.type) && (await tasks.ensureWorkspace(card.id)).setupNeeded) {
        return prepare(ctx, block);
      }
      await startBlock(ctx, block);
    } catch (error) {
      setBlocked(ctx, {
        blockId: block.id,
        taskId: null,
        reason: `"${block.name}" could not start: ${messageOf(error)}`,
      });
    }
  }

  // ─── Setup ──────────────────────────────────────────────────────────────────────────────

  /**
   * Runs the setup command outside the run's queue, so the run route answers and Stop acts at
   * once; its end comes back as an event, like a command block's.
   */
  function prepare(ctx: Job, block: Block): void {
    const { run } = ctx;
    run.state.active = [{ blockId: block.id, taskIds: [], startedAt: Date.now(), preparing: true }];
    ctx.dirty = true;
    const controller = new AbortController();
    commands.set(run.id, { controller, cardId: run.taskId });
    const ended = (setup: SetupRun) =>
      background(run.id, (later) => setupEnded(later, block, controller, setup));
    tasks.setUpWorkspace(run.taskId, controller.signal).then(ended, (error: unknown) => {
      const reason = `The setup command could not run: ${messageOf(error)}`;
      ended({ status: "failed", reason, report: reason });
    });
  }

  async function setupEnded(
    ctx: Job,
    block: Block,
    controller: AbortController,
    setup: SetupRun,
  ): Promise<void> {
    event(ctx, { kind: "setup", data: { blockId: block.id, outcome: setup.status } });
    if (commands.get(ctx.run.id)?.controller !== controller) return; // stopped, retried or skipped
    commands.delete(ctx.run.id);
    if (ctx.run.status !== "running" || activeOf(ctx.run)?.blockId !== block.id) return;
    ctx.run.state.active = [];
    if (setup.status === "done") return startOrBlock(ctx, block);
    setBlocked(ctx, {
      blockId: block.id,
      taskId: null,
      // The card was archived or deleted meanwhile; its own handling ends the run.
      reason: setup.status === "failed" ? setup.report : "The setup command was stopped.",
    });
  }

  // ─── Command blocks ─────────────────────────────────────────────────────────────────────

  function startCommand(run: FlowRun, block: Extract<Block, { type: "command" }>, cwd: string) {
    const controller = new AbortController();
    commands.set(run.id, { controller, cardId: run.taskId });
    runShellCommand(block.command, {
      cwd,
      env: withoutRepoVariables(),
      timeoutMs: block.timeoutMs,
      tailBytes: CHECK_OUTPUT_TAIL_BYTES,
      signal: controller.signal,
    }).then(
      (outcome) => background(run.id, (ctx) => commandEnded(ctx, block, controller, outcome)),
      (error: unknown) =>
        background(run.id, (ctx) =>
          commandEnded(ctx, block, controller, {
            exitCode: null,
            outputTail: `The command could not run: ${messageOf(error)}`,
            timedOut: false,
            aborted: false,
          }),
        ),
    );
  }

  async function commandEnded(
    ctx: Job,
    block: Extract<Block, { type: "command" }>,
    controller: AbortController,
    outcome: ShellResult,
  ): Promise<void> {
    if (commands.get(ctx.run.id)?.controller !== controller) return; // stopped, retried or skipped
    commands.delete(ctx.run.id);
    if (outcome.aborted || ctx.run.status !== "running") return;
    if (activeOf(ctx.run)?.blockId !== block.id) return;
    const exitCode = outcome.timedOut ? null : outcome.exitCode;
    const head = outcome.timedOut
      ? `The command ran out of time (${Math.round(block.timeoutMs / 1000)} s).`
      : exitCode === null
        ? "The command did not run to an end."
        : `The command exited with code ${exitCode}.`;
    const tail = outcome.outputTail.trimEnd();
    const summary = tail === "" ? head : `${head}\n\n${tail}`;
    const port = exitCode === 0 ? "ok" : "failed";
    ctx.run.state.handoffs.push({
      blockId: block.id,
      taskId: null,
      summary,
      outcome: port,
      next: null,
      at: Date.now(),
      source: "command",
      step: ctx.run.state.steps,
      verdict: null,
      data: null,
      exitCode,
    });
    event(ctx, {
      kind: "block_finished",
      data: { blockId: block.id, taskId: null, summary: head, next: null },
    });
    event(ctx, { kind: "decided", data: { blockId: block.id, label: port, detail: head } });
    ctx.run.state.active = [];
    arrivedFrom(ctx, block);
    await followPort(ctx, block, port);
  }

  // ─── Block tasks ending their turns ─────────────────────────────────────────────────────

  /** A block task stopped working: neither busy, nor waiting on an answer or a paused room. */
  function stopped(task: Task): boolean {
    const session = getTaskSession(db, task.id);
    if (session && sessions.isBusy(session.id)) return false;
    if (task.archivedAt !== null || task.status === "review") return true;
    if (task.status === "todo") return false;
    return (
      task.status === "needs_you" &&
      (task.attention?.kind === "failed" || task.attention?.kind === "interrupted")
    );
  }

  function validFor(role: Role, result: FinishResult): string | null {
    if (role === "critic" && result.verdict === null) {
      return 'the critic must give a verdict, "approve" or "object"';
    }
    return null;
  }

  /** Handles a block task that stopped: its result, its one reminder, or a blocked run. */
  async function settle(ctx: Job, taskId: string, atBoot = false): Promise<void> {
    const { run } = ctx;
    if (run.status !== "running") return;
    const active = activeOf(run);
    if (!active?.taskIds.includes(taskId)) return;
    const task = getTask(db, taskId);
    if (!task) return;
    const last = lastTurnOf(taskId);
    const interruptedAtBoot =
      atBoot && (last?.turn?.status === "interrupted" || last?.turn?.status === "cancelled");
    if (!interruptedAtBoot && !stopped(task) && !(atBoot && task.status === "todo")) return;
    if (await holdBudget(ctx, active.blockId, "settle")) return;
    const key = last?.turn?.id ?? `start:${task.status}`;
    if (evaluated.get(taskId) === key) return;
    evaluated.set(taskId, key);

    const block = mustBlock(run, active.blockId);
    const role = roleOf(active, block, taskId);
    // A turn that failed, was stopped or was cut off blocks, whatever it reported before.
    const turnStatus = last?.turn?.status;
    let failure: string | null = null;
    if (task.status === "todo") failure = "Vataha stopped before it started.";
    else if (turnStatus === "cancelled") failure = "Its turn was stopped.";
    else if (
      turnStatus === "failed" ||
      turnStatus === "interrupted" ||
      task.status === "needs_you"
    ) {
      failure = task.attention?.detail ?? "Its turn failed.";
    }
    if (failure !== null) return onFailure(ctx, block, active, taskId, role, failure);

    let result = resultOf(active, taskId);
    let problem: string | null = null;
    if (!result) {
      const parsed = textFinish(taskId);
      if (parsed?.ok) {
        const candidate = toResult(parsed.input);
        problem = validFor(role, candidate);
        if (!problem) {
          result = candidate;
          setResult(active, taskId, result);
        }
      } else if (parsed) {
        problem = parsed.error;
      }
    }
    if (result && role !== "critic" && role !== "judge") {
      problem = outputProblem("outputSchema" in block ? block.outputSchema : undefined, result);
      if (problem) {
        active.outputProblems = { ...active.outputProblems, [taskId]: problem };
        active.results = (active.results ?? []).filter((entry) => entry.taskId !== taskId);
        result = null;
      }
    }
    if (result) {
      if (active.outputProblems) delete active.outputProblems[taskId];
      active.accepted = [...new Set([...(active.accepted ?? []), taskId])];
      return onResult(ctx, block, active, taskId, role, result);
    }

    problem ??= active.outputProblems?.[taskId] ?? null;
    const reminded = active.reminded ?? [];
    if (task.archivedAt !== null) failure = "Its task was archived.";
    else if (reminded.includes(taskId)) {
      failure = `It did not report a result after a reminder${problem ? ` (${problem})` : ""}.`;
    }
    if (failure === null) {
      active.reminded = [...reminded, taskId];
      event(ctx, { kind: "reminded", data: { blockId: block.id, taskId } });
      try {
        await tasks.sendFromFlow(
          taskId,
          reminderPrompt(rulesFor(run, active, block, role), problem),
          "reminder",
        );
        return;
      } catch (error) {
        failure = `The reminder did not reach its agent: ${messageOf(error)}`;
      }
    }
    if (active.outputProblems?.[taskId]) {
      return setBlocked(ctx, { blockId: block.id, taskId, reason: `${block.name}: ${failure}` });
    }
    return onFailure(ctx, block, active, taskId, role, failure);
  }

  async function onFailure(
    ctx: Job,
    block: Block,
    active: FlowActive,
    taskId: string,
    role: Role,
    failure: string,
  ): Promise<void> {
    if (role === "contender") {
      active.failed = [...(active.failed ?? []).filter((id) => id !== taskId), taskId];
      return raceProgress(ctx, block, active);
    }
    const who = role === "agent" ? "" : ` (the ${role === "member" ? "team member" : role})`;
    setBlocked(ctx, {
      blockId: block.id,
      taskId,
      reason: `"${block.name}"${who} did not finish. ${failure}`,
    });
  }

  async function onResult(
    ctx: Job,
    block: Block,
    active: FlowActive,
    taskId: string,
    role: Role,
    result: FinishResult,
  ): Promise<void> {
    const { run } = ctx;
    switch (role) {
      case "agent":
        return finishBlock(ctx, block, [handoffFrom(run, block, taskId, result)], result.next);
      case "member": {
        if (active.taskIds.some((id) => !reported(active, id))) {
          ctx.dirty = true;
          return;
        }
        const handoffs = active.taskIds.map((id) =>
          handoffFrom(run, block, id, resultOf(active, id) ?? result),
        );
        return finishBlock(ctx, block, handoffs, null);
      }
      case "contender":
        ctx.dirty = true;
        return raceProgress(ctx, block, active);
      case "judge":
        return judged(ctx, block, active, result);
      case "author":
        return authorDone(ctx, block, active, result);
      case "critic":
        return criticDone(ctx, block, active, taskId, result);
    }
  }

  // ─── Race ───────────────────────────────────────────────────────────────────────────────

  async function raceProgress(ctx: Job, block: Block, active: FlowActive): Promise<void> {
    if (block.type !== "race" || !active.race || active.race.judgeTaskId) return;
    const failed = new Set(active.failed ?? []);
    const open = active.race.contenders.filter((id) => !failed.has(id) && !reported(active, id));
    if (open.length > 0) return;
    const finished = finishedContenders(active);
    if (finished.length === 0) {
      return setBlocked(ctx, {
        blockId: block.id,
        taskId: null,
        reason: `No contender of "${block.name}" reported a result.`,
      });
    }
    if (block.judge === "user") {
      setWaiting(ctx, {
        blockId: block.id,
        kind: "pick",
        reason: `Pick the winner of "${block.name}".`,
        options: finished,
      });
      return;
    }
    const shown = finished.map((taskId, i) => ({ letter: LETTERS[i] ?? String(i + 1), taskId }));
    const entries = [];
    for (const { letter, taskId } of shown) {
      const changes = await tasks.changes(taskId).catch(() => null);
      entries.push({
        letter,
        summary: resultOf(active, taskId)?.summary ?? "",
        diff: changes?.diff ?? "",
      });
    }
    const judge = await createBlockTask(ctx, block, {
      agentId: block.judge.agentId,
      access: "read",
      title: titleFor(block, "judge"),
      prompt: blockPrompt({
        ...promptInput(ctx, block, block.instructions),
        role: judgeRole(entries),
        rules: { winners: entries.map((e) => e.letter), outputSchema: [] },
      }),
    });
    active.race.judgeTaskId = judge.id;
    active.race.shown = shown;
    active.taskIds.push(judge.id);
    ctx.dirty = true;
    beginTask(ctx.run, judge);
  }

  /** The contender a judge's `next` names, read against the letters it was shown, and only those. */
  function contenderNamed(active: FlowActive, next: string | null): string | null {
    if (next === null) return null;
    const key = labelKey(next).replace(/^result\s+/, "");
    return active.race?.shown?.find((s) => s.letter.toLowerCase() === key)?.taskId ?? null;
  }

  async function judged(
    ctx: Job,
    block: Block,
    active: FlowActive,
    result: FinishResult,
  ): Promise<void> {
    const shown = active.race?.shown ?? [];
    const winner = contenderNamed(active, result.next);
    if (!winner) {
      return setBlocked(ctx, {
        blockId: block.id,
        taskId: active.race?.judgeTaskId ?? null,
        reason: `The judge of "${block.name}" named ${result.next ? `"${result.next}"` : "no result"}, which is not one of the results it was shown (${shown.map((s) => s.letter).join(", ")}). Retry runs the race again; skip goes on without it.`,
      });
    }
    const refusal = await fastForward(ctx, winner);
    if (!refusal) return raceWon(ctx, block, active, winner, "judge");
    setWaiting(ctx, {
      blockId: block.id,
      kind: "pick",
      reason: `The judge picked ${getTask(db, winner)?.title ?? winner}, but ${refusal} Pick the winner.`,
      options: shown.map((s) => s.taskId),
    });
  }

  /** Fast-forwards the flow's branch to the winner; returns why it could not, or null. */
  async function fastForward(
    ctx: Job,
    winnerId: string,
    review?: { headSha: string; baseSha: string },
  ): Promise<string | null> {
    const winner = getTask(db, winnerId);
    const card = mustCard(ctx.run);
    if (!winner?.worktreePath || !winner.branch || !card.worktreePath) {
      return "its worktree is gone.";
    }
    const left = await uncommittedFiles(winner.worktreePath);
    if (left.length > 0) {
      return `it left ${left.length} file${left.length === 1 ? "" : "s"} it did not commit (${left.slice(0, 3).join(", ")}).`;
    }
    const project = getProject(db, card.projectId);
    const repo = project ? await repoOf(project.path) : null;
    if (!repo) return "the project is no longer a git repository.";
    const tip = await resolveCommit(repo.root, `refs/heads/${winner.branch}`);
    if (!tip) return `its branch ${winner.branch} is gone.`;
    if (
      review &&
      (tip !== review.headSha ||
        (await headOf(winner.worktreePath)) !== review.headSha ||
        (await headOf(card.worktreePath)) !== review.baseSha)
    ) {
      throw conflict(
        "This contender changed since it was shown. Read its Changes again before picking it.",
      );
    }
    try {
      await gitOk(card.worktreePath, ["merge", "--ff-only", "--quiet", review?.headSha ?? tip]);
    } catch (error) {
      return `the flow's branch could not be fast-forwarded to it: ${messageOf(error)}.`;
    }
    return null;
  }

  async function raceWon(
    ctx: Job,
    block: Block,
    active: FlowActive,
    winnerId: string,
    by: "user" | "judge",
  ): Promise<void> {
    const result = resultOf(active, winnerId);
    event(ctx, { kind: "picked", data: { blockId: block.id, choice: winnerId, by } });
    const handoffs = result ? [handoffFrom(ctx.run, block, winnerId, result)] : [];
    return finishBlock(ctx, block, handoffs, null);
  }

  // ─── Debate ─────────────────────────────────────────────────────────────────────────────

  async function debateDiff(ctx: Job, baseSha: string | null): Promise<string> {
    const worktree = mustCard(ctx.run).worktreePath;
    if (!baseSha || !worktree) return "(the project is not in git, so there is no diff)";
    try {
      return (await workspaceChanges(worktree, baseSha)).diff;
    } catch (error) {
      return `(the diff could not be read: ${messageOf(error)})`;
    }
  }

  async function authorDone(
    ctx: Job,
    block: Block,
    active: FlowActive,
    result: FinishResult,
  ): Promise<void> {
    const debate = active.debate;
    if (block.type !== "debate" || !debate || debate.phase !== "author") return;
    const review = criticReview(result.summary, await debateDiff(ctx, debate.baseSha));
    debate.phase = "critic";
    ctx.dirty = true;
    if (debate.criticTaskId === null) {
      const critic = await createBlockTask(ctx, block, {
        agentId: block.criticAgentId,
        access: "read",
        title: titleFor(block, "critic"),
        prompt: criticFirstPrompt({ ...promptInput(ctx, block, block.instructions), review }),
      });
      debate.criticTaskId = critic.id;
      active.taskIds.push(critic.id);
      beginTask(ctx.run, critic);
      return;
    }
    resetTask(active, debate.criticTaskId);
    await tasks.sendFromFlow(debate.criticTaskId, criticNextPrompt(review), "flow");
  }

  async function criticDone(
    ctx: Job,
    block: Block,
    active: FlowActive,
    criticId: string,
    result: FinishResult,
  ): Promise<void> {
    const debate = active.debate;
    if (block.type !== "debate" || !debate || debate.phase !== "critic") return;
    const author = resultOf(active, debate.authorTaskId);
    if (result.verdict === "approve") {
      const handoff = author
        ? {
            ...handoffFrom(ctx.run, block, debate.authorTaskId, author),
            verdict: "approve" as const,
          }
        : handoffFrom(ctx.run, block, criticId, result);
      return finishBlock(ctx, block, [handoff], null);
    }
    debate.objections.push(result.summary);
    event(ctx, {
      kind: "objected",
      data: { blockId: block.id, taskId: criticId, round: debate.round },
    });
    if (debate.objections.length >= block.maxRounds) {
      return setBlocked(ctx, {
        blockId: block.id,
        taskId: criticId,
        kind: "debate",
        objections: [...debate.objections],
        reason: `The critic of "${block.name}" still objects after ${debate.objections.length} round${debate.objections.length === 1 ? "" : "s"}. Send it back once more, accept it as it is, or stop.`,
      });
    }
    return nextRound(ctx, active, result.summary);
  }

  async function nextRound(ctx: Job, active: FlowActive, objections: string): Promise<void> {
    const debate = active.debate;
    if (!debate) return;
    debate.round += 1;
    debate.phase = "author";
    resetTask(active, debate.authorTaskId);
    ctx.dirty = true;
    const block = mustBlock(ctx.run, active.blockId);
    await tasks.sendFromFlow(
      debate.authorTaskId,
      authorNextPrompt(
        objections,
        undefined,
        "outputSchema" in block ? block.outputSchema : undefined,
      ),
      "flow",
    );
  }

  // ─── Event intake ───────────────────────────────────────────────────────────────────────

  function onTaskUpdated(task: Task): void {
    if (task.kind === "flow") {
      if (task.archivedAt === null) return;
      const run = getFlowRunByTask(db, task.id);
      if (run && LIVE.has(run.status)) {
        background(run.id, async (ctx) => {
          if (LIVE.has(ctx.run.status)) await stopRun(ctx, "The flow card was archived.");
        });
      }
      return;
    }
    if (task.parentTaskId === null || task.flowBlockId === null) return;
    if (task.status === "todo" || task.status === "done") return;
    if (task.status === "working") {
      // Only to clear a request the flow card mirrors.
      const card = getTask(db, task.parentTaskId);
      if (card?.status !== "needs_you" || !card.attention || !MIRRORED.has(card.attention.kind)) {
        return;
      }
    }
    const run = getFlowRunByTask(db, task.parentTaskId);
    if (!run || !LIVE.has(run.status)) return;
    background(run.id, (ctx) => settle(ctx, task.id));
  }

  function onTaskRemoved(taskId: string): void {
    for (const [runId, timer] of budgetTimers) {
      if (!getFlowRun(db, runId)) {
        clearTimeout(timer);
        budgetTimers.delete(runId);
      }
    }
    for (const [runId, command] of commands) {
      if (command.cardId !== taskId) continue;
      command.controller.abort();
      commands.delete(runId);
    }
    // A block task deleted directly: what it reported counts; without a result the run blocks.
    const live = db
      .query<{ id: string }, [string]>(
        "SELECT id FROM flow_runs WHERE status = 'running' AND instr(state, ?1) > 0",
      )
      .all(taskId);
    for (const { id } of live) {
      background(id, async (ctx) => {
        const active = activeOf(ctx.run);
        if (ctx.run.status !== "running" || !active?.taskIds.includes(taskId)) return;
        const block = mustBlock(ctx.run, active.blockId);
        const role = roleOf(active, block, taskId);
        const result = resultOf(active, taskId);
        const problem =
          result && role !== "critic" && role !== "judge"
            ? outputProblem("outputSchema" in block ? block.outputSchema : undefined, result)
            : null;
        if (result && !problem) return onResult(ctx, block, active, taskId, role, result);
        return onFailure(ctx, block, active, taskId, role, "Its task was deleted.");
      });
    }
  }

  const unsubscribe = [
    bus.on("task.updated", ({ task }) => onTaskUpdated(task)),
    bus.on("task.removed", ({ taskId }) => onTaskRemoved(taskId)),
  ];

  // ─── Boot ───────────────────────────────────────────────────────────────────────────────

  // No engine child and no command survives a restart. A block task that ended before the
  // restart counts with whatever result it reported; one that was still running became
  // "interrupted" in the task service and blocks the run, for the user to retry or skip.
  for (const { id } of db
    .query<{ id: string }, []>(
      "SELECT id FROM flow_runs WHERE status IN ('running', 'waiting', 'blocked')",
    )
    .all()) {
    background(id, async (ctx) => {
      armBudget(ctx.run);
      if (ctx.run.status !== "running") return;
      const active = activeOf(ctx.run);
      if (!active) {
        return setBlocked(ctx, {
          blockId: ctx.run.state.handoffs.at(-1)?.blockId ?? ctx.run.snapshot.startBlockId,
          taskId: null,
          reason: "Vataha stopped while the run moved on. Retry to run the block again.",
        });
      }
      if (active.command !== undefined || active.preparing) {
        const what = active.preparing ? "the setup command" : "the command";
        return setBlocked(ctx, {
          blockId: active.blockId,
          taskId: null,
          reason: `Vataha stopped while ${what} ran. If Vataha was stopped abruptly, ${what} may still be running; Retry runs it again even so.`,
        });
      }
      for (const taskId of [...active.taskIds]) await settle(ctx, taskId, true);
    });
  }

  // ─── The runner ─────────────────────────────────────────────────────────────────────────

  async function checkRunnable(flow: Flow, input: RunFlow) {
    const graph = flow.graph;
    if (graph.blocks.length === 0) throw badRequest("The flow has no blocks yet.");
    const problems = graphProblems(graph);
    if (problems.length > 0) throw new HttpError(400, problems.join(" "), { problems });
    const project = getProject(db, input.projectId);
    if (!project) throw new HttpError(404, "No such project.");
    const contenders = new Set(
      graph.blocks.flatMap((b) => (b.type === "race" ? b.contenders.map((c) => c.agentId) : [])),
    );
    // Capture everything before the first asynchronous workspace check.
    const launches = agentIdsOf(graph).map((agentId) => {
      const agent = getAgent(db, agentId);
      if (!agent) throw badRequest("The flow uses an agent that no longer exists. Choose another.");
      const problem = agentProblem(agent);
      if (problem) throw badRequest(problem);
      const engine = engines.get(agent.engineId);
      if (contenders.has(agentId) && agent.autonomy === "workspace") {
        throw badRequest(
          `${agent.name} leaves edits for review. Choose a race contender that can commit.`,
        );
      }
      if (input.budget?.maxTokens !== undefined && (!engine || !reportsFlowUsage(engine)))
        throw badRequest(
          `${engine?.label ?? "This engine"} does not report per-turn token usage for flow budgets. Remove the token budget or choose an engine that reports usage.`,
        );
      return { agent, extras: deps.launchExtras(agent.id) };
    });
    const repo = await repoOf(project.path);
    if (contenders.size > 0 && !repo) {
      throw badRequest(
        `A race needs ${project.name} in git, so each contender gets its own worktree.`,
      );
    }
    if (input.baseRef !== undefined) {
      if (!repo) throw badRequest("A base ref needs the project in git.");
      if (!(await resolveCommit(repo.root, input.baseRef))) {
        throw badRequest(`"${input.baseRef}" is not a branch, tag or commit in ${project.name}.`);
      }
    }
    return launches;
  }

  async function action(
    runId: string,
    expectedRevision: number,
    fn: (ctx: Job) => Promise<void>,
  ): Promise<FlowRun> {
    await job(runId, fn, false, expectedRevision);
    return mustRun(runId);
  }

  function decideGate(runId: string, { note, expectedRevision }: ApproveGate, rework: boolean) {
    return action(runId, expectedRevision, async (ctx) => {
      const waiting = ctx.run.state.waiting;
      if (ctx.run.status !== "waiting" || (waiting?.kind ?? "gate") !== "gate" || !waiting) {
        throw conflict("The run is not waiting at a gate.");
      }
      const block = mustBlock(ctx.run, waiting.blockId);
      const target = reworkTarget(ctx.run);
      if (rework) {
        if (!target || !note)
          throw conflict(
            "Request changes only after an Agent step that leads directly to this gate.",
          );
        event(ctx, {
          kind: "changes_requested",
          data: { blockId: block.id, targetId: target.id, note },
        });
      } else {
        event(ctx, { kind: "approved", data: { blockId: block.id, note: note ?? null } });
      }
      ctx.run.state.waiting = null;
      ctx.run.status = "running";
      if (note) {
        ctx.run.state.handoffs.push({
          blockId: block.id,
          taskId: null,
          summary: note,
          outcome: null,
          next: null,
          at: Date.now(),
          source: "gate",
          step: ctx.run.state.steps,
        });
      }
      if (rework && target) return enterBlock(ctx, target.id);
      await follow(ctx, block, null);
    });
  }

  function snapshotDecision(sourceId: string, flow: Flow, input: RunFlow) {
    const source = mustRun(sourceId);
    if (
      input.roomBrief ||
      source.flowId !== flow.id ||
      source.state.projectId !== input.projectId
    ) {
      throw badRequest("Use the original flow and project without extra room messages.");
    }
    const baseline = decisionBaseline(source, flow.graph);
    if (!baseline) {
      throw badRequest("Choose a completed decision made with this read-only flow.");
    }
    return baseline;
  }

  function snapshotBrief({ roomId, messageIds }: NonNullable<RunFlow["roomBrief"]>) {
    const handles = new Map(
      rooms.get(roomId).members.map((member) => [member.taskId, member.handle]),
    );
    const ordered = [...messageIds].sort((a, b) => a - b);
    const lines = ordered.map((id) => {
      const message = getRoomMessage(db, id);
      if (message?.roomId !== roomId) {
        throw badRequest(
          "A selected message is missing from this room. Choose the messages again.",
        );
      }
      return renderMessage(message, handles);
    });
    return { roomId, messageIds: ordered, text: lines.join("\n") };
  }

  return {
    async run(flowId, input) {
      const saved = store.get(flowId);
      if (input.expectedRevision !== undefined)
        requireRevision(saved.revision, input.expectedRevision);
      let graph: FlowGraph;
      try {
        const sources = store.list();
        graph = expandSubflows(
          flowId,
          saved.graph,
          (id) => sources.find((flow) => flow.id === id)?.graph,
        );
      } catch (error) {
        throw badRequest(messageOf(error));
      }
      const flow = { ...saved, graph };
      const whatIf = input.whatIfOf ? snapshotDecision(input.whatIfOf, flow, input) : undefined;
      const launches = await checkRunnable(flow, input);
      const roomBrief = input.roomBrief && snapshotBrief(input.roomBrief);
      const room = rooms.create(flow.name);
      const card = await tasks.create({
        kind: "flow",
        projectId: input.projectId,
        prompt: input.goal,
        title: flow.name,
        roomId: room.id,
        ...(input.baseRef !== undefined ? { baseRef: input.baseRef } : {}),
      });
      const now = Date.now();
      const run: FlowRun = {
        revision: 1,
        id: newId(),
        flowId: flow.id,
        taskId: card.id,
        snapshot: flow.graph,
        state: {
          budget: input.budget,
          budgetLimit: input.budget,
          goal: input.goal,
          whatIf,
          roomBrief,
          projectId: input.projectId,
          steps: 0,
          active: [],
          handoffs: [],
          waiting: null,
          blocked: null,
          stepLimit: stepsPerBatch(flow.graph, input.projectId),
          loops: {},
          contenders: [],
        },
        status: "running",
        createdAt: now,
        updatedAt: now,
      };
      transaction(db, () => {
        insertRow(db, "flow_runs", flowRunToRow(run));
        for (const { agent, extras } of launches) {
          db.query(
            "INSERT INTO flow_run_agents (run_id, agent_id, agent, launch_extras) VALUES (?1, ?2, ?3, ?4)",
          ).run(run.id, agent.id, JSON.stringify(agent), JSON.stringify(extras));
        }
        insertRow(
          db,
          "flow_events",
          flowEventToRow({
            kind: "started",
            data: { goal: input.goal },
            flowRunId: run.id,
            createdAt: now,
          }),
        );
      });
      bus.emit("flow_run.updated", { run: mustRun(run.id) });
      // The run is recorded: the request ends here; the first block starts in the run's queue.
      background(run.id, async (ctx) => {
        try {
          await tasks.ensureWorkspace(card.id);
        } catch (error) {
          return setBlocked(ctx, {
            blockId: ctx.run.snapshot.startBlockId,
            taskId: null,
            reason: `The flow's workspace could not be prepared: ${messageOf(error)}`,
          });
        }
        await enterBlock(ctx, ctx.run.snapshot.startBlockId);
      });
      return mustRun(run.id);
    },

    list(query) {
      const before = query.before ? getFlowRun(db, query.before) : null;
      if (
        query.before &&
        (!before ||
          (query.flowId && before.flowId !== query.flowId) ||
          (query.taskId && before.taskId !== query.taskId))
      ) {
        throw badRequest("That run is not a cursor for this history. Load the runs again.");
      }
      const rows = db
        .query<FlowRunRow, [string | null, number, string, number, string | null]>(
          `SELECT * FROM flow_runs WHERE (?1 IS NULL OR flow_id = ?1)
         AND (created_at < ?2 OR (created_at = ?2 AND id < ?3))
         AND (?5 IS NULL OR task_id = ?5)
         ORDER BY created_at DESC, id DESC LIMIT ?4`,
        )
        .all(
          query.flowId ?? null,
          before?.createdAt ?? Number.MAX_SAFE_INTEGER,
          before?.id ?? "",
          query.limit + 1,
          query.taskId ?? null,
        );
      const runs = rows.slice(0, query.limit).map(flowRunFromRow);
      return { runs, before: rows.length > query.limit ? (runs.at(-1)?.id ?? null) : null };
    },

    view(runId) {
      return { run: mustRun(runId), events: listFlowEvents(db, runId) };
    },

    pause: (runId, { expectedRevision, paused }) =>
      action(runId, expectedRevision, async (ctx) => {
        const { run } = ctx;
        if (!paused && run.status === "waiting" && run.state.waiting?.kind === "pause") {
          const { blockId } = run.state.waiting;
          run.state.waiting = null;
          run.status = "running";
          ctx.dirty = true;
          return enterBlock(ctx, blockId);
        }
        const active = activeOf(run);
        if (
          run.status !== "running" ||
          !active ||
          !outgoing(run.snapshot, active.blockId).length ||
          Boolean(run.state.pauseAfterBlock) === paused
        ) {
          throw conflict(
            "The run cannot change its pause state now. Refresh the run and try again.",
          );
        }
        run.state.pauseAfterBlock = paused;
        ctx.dirty = true;
      }),
    approve: (runId, input) => decideGate(runId, input, false),
    requestChanges: (runId, input) => decideGate(runId, input, true),
    retry: (runId, expectedRevision) =>
      action(runId, expectedRevision, async (ctx) => {
        const blocked = ctx.run.state.blocked;
        if (ctx.run.status !== "blocked" || !blocked)
          throw conflict("Only a blocked run can retry.");
        if (blocked.kind === "budget") {
          const usage = collectUsage(ctx);
          const elapsed = (Date.now() - ctx.run.createdAt) / 60_000;
          const raised = raiseFlowBudget(
            ctx.run.state.budget ?? {},
            ctx.run.state.budgetLimit ?? {},
            usage,
            elapsed,
          );
          const problem = flowBudgetProblem(raised, usage, elapsed);
          if (problem) throw conflict(problem);
          ctx.run.state.budgetLimit = raised;
        }
        event(ctx, { kind: "retried", data: { blockId: blocked.blockId } });
        ctx.run.state.blocked = null;
        ctx.run.status = "running";
        const active = activeOf(ctx.run);
        if (blocked.kind === "budget") {
          const resume = ctx.run.state.budgetResume;
          delete ctx.run.state.budgetResume;
          if (resume === "waiting") {
            ctx.run.status = "waiting";
            return;
          }
          if (resume === "enter") return enterBlock(ctx, blocked.blockId);
          if (resume === "settle" && active) {
            for (const id of active.taskIds) evaluated.delete(id);
            for (const id of [...active.taskIds]) await settle(ctx, id);
            return;
          }
        }
        if (blocked.kind === "debate" && active?.debate) {
          return nextRound(ctx, active, active.debate.objections.at(-1) ?? "");
        }
        if (blocked.kind === "max_steps") {
          const batch = stepsPerBatch(ctx.run.snapshot, ctx.run.state.projectId);
          ctx.run.state.stepLimit = (ctx.run.state.stepLimit ?? batch) + batch;
          return enterBlock(ctx, blocked.blockId);
        }
        await abandonActive(ctx);
        ctx.run.state.active = [];
        await enterBlock(ctx, blocked.blockId, false);
      }),

    skip: (runId, expectedRevision) =>
      action(runId, expectedRevision, async (ctx) => {
        const blocked = ctx.run.state.blocked;
        if (ctx.run.status !== "blocked" || !blocked)
          throw conflict("Only a blocked run can skip.");
        if (blocked.kind === "budget")
          throw conflict("Retry to raise the budget, or stop the run.");
        const block = mustBlock(ctx.run, blocked.blockId);
        event(ctx, { kind: "skipped", data: { blockId: block.id } });
        ctx.run.state.blocked = null;
        ctx.run.status = "running";
        const active = activeOf(ctx.run);
        if (blocked.kind === "debate" && active?.debate) {
          const author = resultOf(active, active.debate.authorTaskId);
          const handoffs = author
            ? [handoffFrom(ctx.run, block, active.debate.authorTaskId, author)]
            : [];
          return finishBlock(ctx, block, handoffs, null);
        }
        await abandonActive(ctx);
        if (active) markDone(active.taskIds);
        ctx.run.state.active = [];
        // A skipped block hands on nothing: a predicate after it cannot decide.
        if (blockPorts(block).length === 0 && block.type !== "gate") arrivedFrom(ctx, block);
        await skipPast(ctx, block);
      }),

    stop: (runId, expectedRevision) =>
      action(runId, expectedRevision, async (ctx) => {
        if (!LIVE.has(ctx.run.status)) throw conflict("The run has already ended.");
        await stopRun(ctx, null);
      }),

    pick: (runId, choice) =>
      action(runId, choice.expectedRevision, async (ctx) => {
        const waiting = ctx.run.state.waiting;
        if (
          ctx.run.status !== "waiting" ||
          !waiting ||
          (waiting.kind !== "branch" && waiting.kind !== "pick")
        ) {
          throw conflict("The run is not waiting for a pick.");
        }
        const block = mustBlock(ctx.run, waiting.blockId);
        const options = waiting.options ?? [];
        if (waiting.kind === "pick") {
          const winner = choice.taskId;
          if (winner === undefined) throw badRequest("Pick a contender by its task id.");
          if (!options.includes(winner))
            throw badRequest("That task is not one of the contenders.");
          const active = activeOf(ctx.run);
          if (!active) throw conflict("The race is no longer running.");
          if (!choice.headSha || !choice.baseSha)
            throw badRequest("Read the contender's Changes before picking it.");
          const refusal = await fastForward(ctx, winner, {
            headSha: choice.headSha,
            baseSha: choice.baseSha,
          });
          if (refusal) throw conflict(`That contender cannot win: ${refusal}`);
          ctx.run.state.waiting = null;
          ctx.run.status = "running";
          return raceWon(ctx, block, active, winner, "user");
        }
        const branch = choice.branch;
        if (branch === undefined) throw badRequest("Choose the way on by its label or block name.");
        const option = options.find((o) => labelKey(o) === labelKey(branch));
        if (option === undefined) {
          throw badRequest(`Choose one of ${options.map((o) => `"${o}"`).join(", ")}.`);
        }
        ctx.run.state.waiting = null;
        ctx.run.status = "running";
        event(ctx, { kind: "picked", data: { blockId: block.id, choice: option, by: "user" } });
        if (blockPorts(block).length > 0) {
          if (block.type === "loop" && labelKey(option) === "done" && ctx.run.state.loops) {
            delete ctx.run.state.loops[block.id];
          }
          return followPort(ctx, block, labelKey(option));
        }
        const edge = edgeFor(ctx.run.snapshot, block.id, option);
        if (!edge) return complete(ctx);
        await enterBlock(ctx, edge.to);
      }),

    replay: (runId, query) => replayPage(db, mustRun(runId), query),

    async recordFinish(taskId, input) {
      const task = getTask(db, taskId);
      const run = task?.parentTaskId ? getFlowRunByTask(db, task.parentTaskId) : null;
      if (!task?.flowBlockId || !run) throw new ToolError("finish works only in a step of a flow.");
      return job(run.id, async (ctx) => {
        const active = activeOf(ctx.run);
        if (ctx.run.status !== "running" || !active?.taskIds.includes(taskId)) {
          throw new ToolError("This step is over: the flow no longer waits for your result.");
        }
        const block = mustBlock(ctx.run, active.blockId);
        const role = roleOf(active, block, taskId);
        const result = toResult(input);
        const problem = validFor(role, result);
        if (problem) throw new ToolError(`Not recorded: ${problem}.`);
        setResult(active, taskId, result);
        ctx.dirty = true;
        return "Recorded. End your turn now; the flow goes on when it ends.";
      });
    },

    dispose() {
      disposed = true;
      for (const off of unsubscribe) off();
      for (const { controller } of commands.values()) controller.abort();
      commands.clear();
      for (const timer of budgetTimers.values()) clearTimeout(timer);
      budgetTimers.clear();
    },
  };
}
