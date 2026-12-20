// The setup chat (docs/ARCHITECTURE.md, section 11): one session of kind `setup` on the
// user's default engine, with the setup MCP tools. The agent proposes plans; nothing is
// created until the user applies one.
//
// A propose_setup call waits for the user's answer, and the outcome is its result. When the
// call ends first (the engine gave up on it, the user wrote a new message, the core
// restarted), the plan stays open and the outcome is sent to the chat as a message instead.

import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Agent,
  type BreakDownLink,
  type Engine,
  type ItemsQuery,
  type ProposalAnswer,
  type ProposalItem,
  type ProposalStatus,
  type ProposeSetupInput,
  proposalStatusSchema,
  type Session,
  type SetupOperation,
  type SetupResult,
  type SetupView,
  setupResultSchema,
} from "@shared/contracts";
import { newId } from "@shared/ids";
import { NAME_MAX, PAGE_MAX } from "@shared/limits";
import { REVISION_CONFLICT } from "@shared/revision";
import { setupEngineAvailability } from "@shared/setup-engine";
import { z } from "zod";
import { transaction } from "../db/db";
import { requireRevision } from "../db/revision";
import {
  getAgent,
  getItem,
  getProject,
  getProjectRevision,
  getSession,
  getSetting,
  getSetupSession,
  getTask,
  listTurns,
} from "../db/rows";
import type { EngineRegistry } from "../engines/types";
import { HttpError } from "../http/server";
import { ToolError } from "../mcp/server";
import type { ItemPager, SessionManager } from "../sessions/types";
import { oneLine } from "../tasks/text";
import {
  type Applied,
  applyPlan,
  checkPlan,
  failureText,
  flowGraph,
  type PlanDeps,
  references,
  resolveAgents,
} from "./plan";
import {
  breakDownPrompt,
  interruptedText,
  type OutcomeInput,
  outcomeMessage,
  outcomeText,
  RELEASED,
  SETUP_PREAMBLE,
} from "./text";

export interface SetupDeps extends PlanDeps {
  engines: Pick<EngineRegistry, "get" | "list" | "refresh">;
  sessions: SessionManager;
  pageItems: ItemPager;
}

export interface SetupService {
  /** `GET /api/setup`. */
  view(query?: ItemsQuery): SetupView;
  /** Pending and applying plans, independent of transcript pages. */
  activeProposals(): ProposalItem[];
  /** Creates the setup session on first use. */
  send(text: string): Promise<SetupView>;
  /** Ends the session (its MCP key stops working) and starts a new one when an engine is installed. */
  reset(): Promise<SetupView>;
  /** The propose_setup tool: shows the plan and resolves with what the agent is told. */
  propose(session: Session, input: ProposeSetupInput, signal: AbortSignal): Promise<string>;
  /** Applies or dismisses a plan; answers the plan card as it is afterwards. */
  answer(proposalId: string, answer: ProposalAnswer): Promise<ProposalItem>;
  /** Asks the setup chat to split a task in To do. Creates nothing. */
  breakDown(taskId: string): Promise<SetupView>;
  /** What an applied break down of the task created; null when there was none. */
  breakDownLink(taskId: string): BreakDownLink | null;
  /** Ends every waiting propose_setup call; the plans stay open. */
  dispose(): void;
}

interface ProposalRow {
  id: string;
  session_id: string | null;
  item_id: string;
  source_task_id: string | null;
  status: string;
  results: string | null;
  created_at: number;
  answered_at: number | null;
}

interface Waiter {
  sessionId: string;
  release(text: string): void;
}

const ANSWERED: Record<Exclude<ProposalStatus, "pending" | "interrupted">, string> = {
  applying: "This plan is being applied.",
  applied: "This plan was applied already.",
  failed: "This plan was applied already; it stopped at a failed item.",
  dismissed: "This plan was dismissed.",
  cancelled: "This plan was replaced by a newer one, or the chat was reset.",
};

const noEngine = (engines: Engine[]) => {
  const names = engines
    .filter((engine) => setupEngineAvailability(engine) !== "unsupported")
    .map((e) => e.label);
  return new HttpError(
    409,
    names.length > 0
      ? `Only ${names.join(" or ")} can run the setup chat (with its own tools turned off), and it is not installed.`
      : "No engine here can run the setup chat with its own tools turned off.",
  );
};

/**
 * The plan card without the user info, query and fragment of a connection URL: a secret
 * typed there must not stay readable in the chat once the connection holds it.
 */
function withoutUrlSecrets(item: ProposalItem): ProposalItem {
  const items = item.items.map((op): SetupOperation => {
    if (op.op !== "add_connection" || op.connection.transport !== "http") return op;
    if (!URL.canParse(op.connection.url)) return op;
    const url = new URL(op.connection.url);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return { ...op, connection: { ...op.connection, url: url.toString() } };
  });
  return { ...item, items };
}

/** Where setup folders go: each chat gets a fresh, empty one only its owner can open. */
const SETUP_FOLDER_PREFIX = join(tmpdir(), "vataha-setup-");

function newSetupFolder(): string {
  const folder = mkdtempSync(SETUP_FOLDER_PREFIX);
  chmodSync(folder, 0o700);
  return folder;
}

export function createSetupService(deps: SetupDeps): SetupService {
  const { db, sessions } = deps;
  /** propose_setup calls waiting for the user, by proposal id. */
  const waiting = new Map<string, Waiter>();
  let creating: Promise<Session> | null = null;
  /** A reset in progress; messages wait for it, plans are refused during it. */
  let resetting: Promise<SetupView> | null = null;

  // ─── Proposal rows ─────────────────────────────────────────────────────────────────────

  const getRow = (id: string) =>
    db.query<ProposalRow, [string]>("SELECT * FROM setup_proposals WHERE id = ?1").get(id);
  const pendingRows = (sessionId: string) =>
    db
      .query<ProposalRow, [string]>(
        "SELECT * FROM setup_proposals WHERE session_id = ?1 AND status = 'pending'",
      )
      .all(sessionId);
  const statusOf = (row: ProposalRow): ProposalStatus => proposalStatusSchema.parse(row.status);
  const resultsOf = (row: ProposalRow): SetupResult[] =>
    z.array(setupResultSchema).parse(JSON.parse(row.results ?? "[]"));
  /** Moves a pending plan on; false when another answer got there first. */
  const claim = (id: string, status: Exclude<ProposalStatus, "pending">) =>
    db
      .query(
        "UPDATE setup_proposals SET status = ?2, answered_at = ?3 WHERE id = ?1 AND status = 'pending'",
      )
      .run(id, status, Date.now()).changes === 1;
  const alreadyAnswered = (id: string) => {
    const row = getRow(id);
    if (!row) return new HttpError(409, ANSWERED.cancelled);
    const status = statusOf(row);
    if (status === "interrupted") return new HttpError(409, interruptedText(resultsOf(row)));
    return new HttpError(409, status === "pending" ? ANSWERED.applying : ANSWERED[status]);
  };

  function releaseWhere(match: (waiter: Waiter) => boolean, text: string): void {
    for (const waiter of [...waiting.values()]) if (match(waiter)) waiter.release(text);
  }

  function cancel(row: ProposalRow, text: string): void {
    if (!claim(row.id, "cancelled")) return;
    sessions.updateProposal(row.item_id, { status: "cancelled" });
    waiting.get(row.id)?.release(text);
  }

  // ─── The session ───────────────────────────────────────────────────────────────────────

  /** The engines, every one detected at least once. */
  async function checkedEngines(): Promise<Engine[]> {
    const unchecked = deps.engines.list().filter((e) => e.status === null);
    await Promise.all(unchecked.map((e) => deps.engines.refresh(e.id)));
    return deps.engines.list();
  }

  /** The default engine when it can run the chat, otherwise the first installed one that can. */
  async function pickEngine(): Promise<string> {
    const engines = await checkedEngines();
    const usable = engines.filter((engine) => setupEngineAvailability(engine) === "ready");
    const preferred = getSetting(db, "defaultEngineId");
    const chosen = usable.find((e) => e.id === preferred) ?? usable[0];
    if (!chosen) throw noEngine(engines);
    return chosen.id;
  }

  async function ensureSession(): Promise<Session> {
    const existing = getSetupSession(db);
    if (existing && existsSync(existing.cwd) && existing.cwd.startsWith(SETUP_FOLDER_PREFIX)) {
      return existing;
    }
    if (existing) {
      // The temp folder was cleaned away, or the chat predates temp folders: a fresh one.
      const cwd = newSetupFolder();
      db.query("UPDATE sessions SET cwd = ?2 WHERE id = ?1").run(existing.id, cwd);
      return { ...existing, cwd };
    }
    creating ??= (async () => {
      const engineId = await pickEngine();
      const session = sessions.create({
        kind: "setup",
        taskId: null,
        engineId,
        // Empty, outside the data folder (the API token, the database): nothing to read or edit.
        cwd: newSetupFolder(),
        model: null,
        engineMode: null,
        autonomy: "ask",
        role: "setup",
        preamble: SETUP_PREAMBLE,
        agentId: null,
      });
      deps.bus.emit("setup.changed", {});
      return session;
    })().finally(() => {
      creating = null;
    });
    return creating;
  }

  function view(query?: ItemsQuery): SetupView {
    const session = getSetupSession(db);
    const page = session
      ? deps.pageItems(session.id, query ?? { limit: PAGE_MAX })
      : { items: [], hasMore: false };
    return {
      session,
      turn: session ? (listTurns(db, session.id).at(-1) ?? null) : null,
      hasMore: page.hasMore,
      items: page.items.map((item) => (item.kind === "proposal" ? withoutUrlSecrets(item) : item)),
    };
  }

  /** A message from the user; a plan still waiting for its answer lets its call go first. */
  async function say(text: string): Promise<SetupView> {
    // A message sent during a reset belongs to the new chat, not the one being deleted.
    while (resetting) await resetting.catch(() => undefined);
    const session = await ensureSession();
    releaseWhere((w) => w.sessionId === session.id, RELEASED.message);
    await sessions.prompt(session.id, { text, origin: "user" });
    return view();
  }

  /** Tells the agent the outcome: as the waiting call's result, or as a message. */
  async function deliver(row: ProposalRow, summary: string, text: string): Promise<void> {
    const waiter = waiting.get(row.id);
    if (waiter) {
      waiter.release(text);
      return;
    }
    // The chat was reset since: there is nobody to tell.
    if (!row.session_id || !getSession(db, row.session_id)) return;
    try {
      await sessions.prompt(row.session_id, {
        text: outcomeMessage(summary, text),
        origin: "outcome",
      });
    } catch (error) {
      console.error(`[setup] the outcome of plan ${row.id} could not be sent:`, error);
      sessions.addNotice(row.session_id, {
        level: "warning",
        text: `The agent was not told how the plan went: ${failureText(error)}`,
      });
    }
  }

  async function apply(
    row: ProposalRow,
    item: ProposalItem,
    answer: Extract<ProposalAnswer, { decision: "apply" }>,
  ): Promise<ProposalItem> {
    if (!item.breakDown && answer.runInOrder !== undefined) {
      throw new HttpError(400, "runInOrder applies only to a plan that breaks a task down.");
    }
    // A task to start is checked against its engine's state.
    await checkedEngines();
    const resolved = resolveAgents(
      {
        items: answer.items ?? item.items,
        breakDown: item.breakDown
          ? { ...item.breakDown, runInOrder: answer.runInOrder ?? item.breakDown.runInOrder }
          : null,
      },
      db,
    );
    const plan = resolved.plan;
    const problems = [...resolved.problems, ...checkPlan(plan, deps)];
    const approvedAgents = new Map<string, Agent>();
    const newAgents = new Set(
      plan.items.filter((op) => op.op === "create_agent").map((op) => op.ref),
    );
    const revisions = new Map<string, number>();
    transaction(db, () => {
      const current = getItem(db, item.id);
      if (current?.kind !== "proposal") throw new HttpError(409, REVISION_CONFLICT);
      requireRevision(current.revision, answer.expectedRevision);
      for (const reference of plan.items.flatMap(references)) {
        if (reference.kind !== "agent" || newAgents.has(reference.value)) continue;
        const shown = item.agentSnapshots?.[reference.value];
        const current = getAgent(db, reference.value);
        if (!shown && !current) continue;
        if (!shown || !current) throw new HttpError(409, REVISION_CONFLICT);
        requireRevision(current.revision, shown.revision);
        approvedAgents.set(current.id, shown);
      }
      if (problems.length > 0) throw new HttpError(400, problems.join(" "));
      for (const operation of plan.items) {
        if (operation.op !== "set_project_commands" || !getProject(db, operation.project)) continue;
        const expected = item.projectRevisions?.[operation.project];
        if (expected === undefined) throw new HttpError(409, REVISION_CONFLICT);
        requireRevision(getProjectRevision(db, operation.project), expected);
        revisions.set(operation.project, expected);
      }
      if (!claim(row.id, "applying")) throw alreadyAnswered(row.id);
    });

    const edited =
      answer.items !== undefined && JSON.stringify(plan.items) !== JSON.stringify(item.items);
    sessions.updateProposal(item.id, {
      status: "applying",
      items: plan.items,
      agents: resolved.agents,
      breakDown: plan.breakDown,
    });
    const sourceId = plan.breakDown?.taskId ?? null;
    const flowName =
      oneLine((sourceId ? getTask(db, sourceId)?.title : null) ?? item.summary, NAME_MAX) ??
      "Parts";
    let applied: Applied;
    try {
      applied = await applyPlan(
        plan,
        deps,
        flowName,
        (results) => {
          db.query("UPDATE setup_proposals SET results = ?2 WHERE id = ?1").run(
            row.id,
            JSON.stringify(results),
          );
          sessions.updateProposal(item.id, { results });
        },
        revisions,
        approvedAgents,
      );
    } catch (error) {
      // applyPlan reports failures in its results, so this is a bug; the plan must not stay
      // "applying" for ever.
      db.query("UPDATE setup_proposals SET status = 'failed' WHERE id = ?1").run(row.id);
      sessions.updateProposal(item.id, { status: "failed" });
      waiting.get(row.id)?.release(RELEASED.broken);
      throw error;
    }

    let archive: OutcomeInput["archive"] = null;
    if (sourceId && !applied.failed) {
      // The user may have started it while the plan was applied: then it stays.
      const source = getTask(db, sourceId);
      const running = db
        .query(
          "SELECT 1 FROM turns JOIN sessions ON sessions.id = turns.session_id WHERE sessions.task_id = ?1 AND turns.status = 'running'",
        )
        .get(sourceId);
      if (source?.archivedAt !== null || source.status !== "todo" || running) {
        archive = "started";
      } else {
        try {
          await deps.tasks.archive(sourceId);
          archive = "archived";
        } catch (error) {
          archive = { error: failureText(error) };
        }
      }
    }
    const status = applied.failed ? "failed" : "applied";
    db.query("UPDATE setup_proposals SET status = ?2, results = ?3 WHERE id = ?1").run(
      row.id,
      status,
      JSON.stringify(applied.results),
    );
    const saved = sessions.updateProposal(item.id, {
      status,
      results: applied.results,
      items: withoutUrlSecrets({ ...item, items: plan.items }).items,
    });
    if (typeof archive === "object" && archive !== null && row.session_id) {
      sessions.addNotice(row.session_id, {
        level: "warning",
        text: `The parts were created, but the original task was not archived: ${archive.error}`,
      });
    }
    await deliver(
      row,
      item.summary,
      outcomeText({
        status,
        items: plan.items,
        results: applied.results,
        edited,
        breakDown: plan.breakDown,
        archive,
      }),
    );
    return withoutUrlSecrets(saved);
  }

  /** Ends the chat for good (its items go, its MCP key stops working) and starts a new one. */
  async function resetChat(): Promise<SetupView> {
    const ids = db
      .query<{ id: string }, []>("SELECT id FROM sessions WHERE kind = 'setup'")
      .all()
      .map((row) => row.id);
    for (const id of ids) {
      const busy = db
        .query<{ id: string }, [string]>(
          "SELECT id FROM setup_proposals WHERE session_id = ?1 AND status = 'applying'",
        )
        .get(id);
      if (busy) throw new HttpError(409, "A plan is being applied. Reset once it is done.");
    }
    for (const id of ids) {
      for (const row of pendingRows(id)) cancel(row, RELEASED.reset);
      await sessions.stop(id);
      const cwd = getSession(db, id)?.cwd;
      // Deleting the session ends it for good: its items go, and its MCP key stops working.
      // Plan rows stay, because a broken-down task links to its parts through them.
      db.query("DELETE FROM sessions WHERE id = ?1").run(id);
      if (cwd?.startsWith(SETUP_FOLDER_PREFIX)) rmSync(cwd, { recursive: true, force: true });
    }
    deps.bus.emit("setup.changed", {});
    try {
      await ensureSession();
    } catch (error) {
      // With no engine installed the chat stays empty until one is.
      if (!(error instanceof HttpError && error.status === 409)) throw error;
    }
    return view();
  }

  // A plan that was being applied when the app stopped can never finish: say so, or the card
  // stays "applying" and blocks a reset for good. Its results say what was done before.
  for (const row of db
    .query<ProposalRow, []>("SELECT * FROM setup_proposals WHERE status = 'applying'")
    .all()) {
    db.query("UPDATE setup_proposals SET status = 'interrupted' WHERE id = ?1").run(row.id);
    if (getItem(db, row.item_id)?.kind !== "proposal") continue;
    sessions.updateProposal(row.item_id, { status: "interrupted", results: resultsOf(row) });
    if (row.session_id) {
      sessions.addNotice(row.session_id, { level: "warning", text: RELEASED.interrupted });
    }
  }

  return {
    view,
    activeProposals() {
      const session = getSetupSession(db);
      if (!session) return [];
      return db
        .query<ProposalRow, [string]>(
          "SELECT * FROM setup_proposals WHERE session_id = ?1 AND status IN ('pending', 'applying') ORDER BY created_at, id",
        )
        .all(session.id)
        .flatMap((row) => {
          const item = getItem(db, row.item_id);
          return item?.kind === "proposal" ? [withoutUrlSecrets(item)] : [];
        });
    },
    send: say,

    reset() {
      resetting ??= resetChat().finally(() => {
        resetting = null;
      });
      return resetting;
    },

    async propose(session, input, signal) {
      if (session.kind !== "setup") throw new ToolError("Only the setup chat proposes setups.");
      // A task to start is checked against its engine's state.
      await checkedEngines();
      if (resetting) throw new ToolError(RELEASED.reset);
      const resolved = resolveAgents(
        { items: input.items, breakDown: input.breakDown ?? null },
        db,
      );
      const plan = resolved.plan;
      const problems = [...resolved.problems, ...checkPlan(plan, deps)];
      if (problems.length > 0) {
        throw new ToolError(
          [
            "The plan was not shown to the user. Fix these and call propose_setup again:",
            ...problems.map((p) => `- ${p}`),
          ].join("\n"),
        );
      }
      // Freeze template behavior in the consent itself; apply uses this exact graph.
      plan.items = plan.items.map((operation) => {
        if (operation.op !== "create_flow" || !operation.template || !deps.flows) return operation;
        return {
          op: operation.op,
          ref: operation.ref,
          name: operation.name,
          graph: flowGraph(operation, (id) => id, deps.flows),
        };
      });
      // One open plan per chat: a newer one replaces it, once it is stored.
      const replaced = pendingRows(session.id);
      const proposalId = newId();
      const item = sessions.addProposal(session.id, {
        proposalId,
        projectRevisions: Object.fromEntries(
          plan.items.flatMap((operation) =>
            operation.op === "set_project_commands" && getProject(db, operation.project)
              ? [[operation.project, getProjectRevision(db, operation.project)]]
              : [],
          ),
        ),
        agentSnapshots: Object.fromEntries(
          plan.items.flatMap(references).flatMap((reference) => {
            if (
              reference.kind !== "agent" ||
              plan.items.some(
                (operation) => operation.op === "create_agent" && operation.ref === reference.value,
              )
            )
              return [];
            const agent = getAgent(db, reference.value);
            return agent ? [[agent.id, agent]] : [];
          }),
        ),
        summary: input.summary,
        items: plan.items,
        agents: resolved.agents,
        status: "pending",
        results: null,
        breakDown: plan.breakDown,
      });
      db.query(
        "INSERT INTO setup_proposals (id, session_id, item_id, source_task_id, status, results, created_at) VALUES (?1, ?2, ?3, ?4, 'pending', NULL, ?5)",
      ).run(proposalId, session.id, item.id, plan.breakDown?.taskId ?? null, Date.now());
      for (const row of replaced) cancel(row, RELEASED.replaced);

      return new Promise<string>((resolve) => {
        const onAbort = () => waiter.release(RELEASED.cancelled);
        const waiter: Waiter = {
          sessionId: session.id,
          release(text) {
            if (waiting.get(proposalId) !== waiter) return;
            waiting.delete(proposalId);
            signal.removeEventListener("abort", onAbort);
            resolve(text);
          },
        };
        waiting.set(proposalId, waiter);
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      });
    },
    async answer(proposalId, answer) {
      const row = getRow(proposalId);
      const item = row ? getItem(db, row.item_id) : null;
      if (!row || item?.kind !== "proposal") throw new HttpError(404, "No such plan.");
      if (statusOf(row) !== "pending") throw alreadyAnswered(row.id);
      requireRevision(item.revision, answer.expectedRevision);
      if (answer.decision === "apply") return apply(row, item, answer);

      if (!claim(row.id, "dismissed")) throw alreadyAnswered(row.id);
      const saved = withoutUrlSecrets(sessions.updateProposal(item.id, { status: "dismissed" }));
      await deliver(
        row,
        item.summary,
        outcomeText({
          status: "dismissed",
          items: item.items,
          results: [],
          edited: false,
          breakDown: item.breakDown ?? null,
          archive: null,
        }),
      );
      return saved;
    },

    async breakDown(taskId) {
      const task = getTask(db, taskId);
      if (!task) throw new HttpError(404, "No such task.");
      if (task.archivedAt !== null) throw new HttpError(409, "The task is archived.");
      if (task.kind !== "single" || task.parentTaskId !== null) {
        throw new HttpError(409, "Only an ordinary task can be broken down.");
      }
      if (task.status !== "todo") {
        throw new HttpError(409, "Only a task in To do can be broken down.");
      }
      const project = getProject(db, task.projectId);
      const agent = task.agentId ? getAgent(db, task.agentId) : null;
      return say(breakDownPrompt(task, project, agent));
    },

    breakDownLink(taskId) {
      const row = db
        .query<ProposalRow, [string]>(
          "SELECT * FROM setup_proposals WHERE source_task_id = ?1 AND status = 'applied' ORDER BY answered_at DESC LIMIT 1",
        )
        .get(taskId);
      if (!row) return null;
      const ids = (target: string) =>
        resultsOf(row).flatMap((r) => (r.target === target && r.id !== null ? [r.id] : []));
      return { proposalId: row.id, taskIds: ids("task"), flowId: ids("flow")[0] ?? null };
    },

    dispose() {
      releaseWhere(() => true, RELEASED.stopping);
    },
  };
}
