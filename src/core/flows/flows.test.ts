// The flow runner end to end: the real core with only the fake engine, driven through the
// HTTP API. Block instructions carry the fake engine's markers, so `mcp:finish {...}` makes a
// block task report its result through the `finish` tool.

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
  Agent,
  Block,
  Changes,
  Flow,
  FlowEdge,
  FlowGraph,
  FlowReplayEntry,
  FlowReplayPage,
  FlowRun,
  FlowRunView,
  ItemsPage,
  Project,
  Task,
} from "@shared/contracts";
import { graphProblems } from "@shared/flow-graph";
import {
  buildCheckApprove,
  planBuildReview,
  raceTwoModels,
  researchInParallel,
} from "@shared/flow-templates";
import { HALT_WAIT_MS } from "@shared/limits";
import { REVISION_CONFLICT } from "@shared/revision";
import { apiOf } from "../config/test-api";
import { getFlowRun, getTask, getTaskSession, listTurns } from "../db/rows";
import { makeTempDir, startTestCore, type TestCore } from "../testing";
import { git, gitOk } from "../workspaces/git";
import { bunLine, commitAll, makeRepo, writeFiles } from "../workspaces/test-repo";

setDefaultTimeout(60_000);
const WAIT_MS = 20_000;

/** A prompt line that makes the fake engine call the `finish` tool. */
const finish = (input: object) => `mcp:finish ${JSON.stringify(input)}`;

let placed = 0;
const at = () => {
  placed += 1;
  return { x: placed * 100, y: 0 };
};

const agent = (
  name: string,
  agentId: string,
  instructions: string,
  access: "write" | "read" = "write",
): Block => ({ id: name, name, position: at(), type: "agent", agentId, instructions, access });

const edge = (from: string, to: string, label?: string): FlowEdge => ({
  id: `${from}-${to}-${label ?? ""}`,
  from,
  to,
  ...(label === undefined ? {} : { label }),
});

const graphOf = (blocks: Block[], edges: FlowEdge[] = [], maxSteps = 20): FlowGraph => ({
  blocks,
  edges,
  startBlockId: blocks[0]?.id ?? "",
  maxSteps,
});

function client(core: TestCore) {
  const request = apiOf(core).request;
  return {
    request,
    get: <T>(path: string) => request<T>("GET", path),
    post: <T>(path: string, body: unknown = {}, status = 200) =>
      request<T>("POST", path, body, status),
  };
}

type Client = ReturnType<typeof client>;

/** The flows API of one core, with the helpers every test needs. */
function flows(core: TestCore, dirs: string[]) {
  const api = client(core);
  let agents = 0;
  const helpers = {
    api,
    newAgent: (name = `Agent ${++agents}`) =>
      api.post<Agent>("/api/agents", { name, engineId: "fake", autonomy: "free" }, 201),
    newProject: async (path?: string) => {
      const dir = path ?? makeTempDir("vataha-flow-project-");
      dirs.push(dir);
      return api.post<Project>("/api/projects", { path: dir }, 201);
    },
    save: (graph: FlowGraph, name = `Flow ${Math.random().toString(36).slice(2, 8)}`) =>
      api.post<Flow>("/api/flows", { name, graph }, 201),
    start: async (graph: FlowGraph, project: Project, goal = "Get the job done.") => {
      const flow = await helpers.save(graph);
      return api.post<FlowRun>(`/api/flows/${flow.id}/run`, { projectId: project.id, goal }, 201);
    },
    view: (runId: string) => api.get<FlowRunView>(`/api/flow-runs/${runId}`),
    /** Polls the run until `match` holds. */
    until: async (runId: string, match: (view: FlowRunView) => boolean) => {
      const deadline = Date.now() + WAIT_MS;
      let last: FlowRunView | null = null;
      for (;;) {
        last = await helpers.view(runId);
        if (match(last)) return last;
        if (Date.now() > deadline) {
          throw new Error(
            `The run did not get there within ${WAIT_MS} ms: ${JSON.stringify(
              {
                status: last.run.status,
                state: last.run.state,
                events: last.events.map((e) => e.kind),
              },
              null,
              1,
            )}`,
          );
        }
        await Bun.sleep(25);
      }
    },
    status: (runId: string, status: FlowRun["status"]) =>
      helpers.until(runId, (v) => v.run.status === status),
    act: async (
      runId: string,
      action: string,
      body: { taskId?: string; branch?: string; note?: string } = {},
      status = 200,
    ) => {
      const { run } = await helpers.view(runId);
      const changes =
        body.taskId && getTask(core.db, body.taskId)
          ? await api.get<Changes>(`/api/tasks/${body.taskId}/changes`)
          : null;
      return api.post<FlowRun>(
        `/api/flow-runs/${runId}/${action}`,
        {
          ...body,
          expectedRevision: run.revision,
          ...(body.taskId
            ? {
                headSha: changes?.headSha ?? "0".repeat(40),
                baseSha: changes?.baseSha ?? "0".repeat(40),
              }
            : {}),
        },
        status,
      );
    },
    task: (taskId: string): Task => {
      const task = getTask(core.db, taskId);
      if (!task) throw new Error(`No task ${taskId}`);
      return task;
    },
    children: (cardId: string): Task[] =>
      core.db
        .query<{ id: string }, [string]>(
          "SELECT id FROM tasks WHERE parent_task_id = ?1 ORDER BY created_at, rowid",
        )
        .all(cardId)
        .map(({ id }) => helpers.task(id)),
    turns: (taskId: string) => {
      const session = getTaskSession(core.db, taskId);
      return session ? listTurns(core.db, session.id) : [];
    },
  };
  return helpers;
}

const summaries = (view: FlowRunView) => view.run.state.handoffs.map((h) => h.summary);
const kinds = (view: FlowRunView) => view.events.map((e) => e.kind);
const decided = (view: FlowRunView) =>
  view.events.flatMap((e) => (e.kind === "decided" ? [e.data.label] : []));

describe("the flow runner", () => {
  let core: TestCore;
  let f: ReturnType<typeof flows>;
  let api: Client;
  let ann: Agent;
  let bob: Agent;
  const dirs: string[] = [];

  beforeAll(async () => {
    core = await startTestCore();
    f = flows(core, dirs);
    api = f.api;
    ann = await f.newAgent("Ann");
    bob = await f.newAgent("Bob");
  });

  afterAll(async () => {
    await core.dispose();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  // Regressions from .crew/review-flows-ui.md and the reviewer's HTTP/Git proofs.
  test("review 1: queued approvals cannot approve an unseen second gate", async () => {
    const gates: Block[] = ["A", "B"].map((id) => ({
      id,
      name: id,
      type: "gate",
      prompt: `Approve ${id} only.`,
      position: at(),
    }));
    const run = await f.start(graphOf(gates, [edge("A", "B")]), await f.newProject());
    const shown = await f.status(run.id, "waiting");
    const send = () =>
      core.api(`/api/flow-runs/${run.id}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedRevision: shown.run.revision }),
      });
    const replies = await Promise.all([send(), send()]);
    expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
    const refused = replies.find((r) => r.status === 409);
    expect(await refused?.json()).toMatchObject({
      error: REVISION_CONFLICT,
    });
    const latest = await f.view(run.id);
    expect(latest.run.state.waiting?.blockId).toBe("B");
    expect(latest.events.filter((e) => e.kind === "approved")).toHaveLength(1);
    expect(latest.run.revision).toBeGreaterThan(shown.run.revision);
  });

  test("review 1: stale branch picks and every stale action leave the run untouched", async () => {
    const choices: Block[] = ["C1", "C2"].map((id) => ({
      id,
      name: id,
      type: "condition",
      when: { field: "outcome", op: "==", value: "ok" },
      position: at(),
    }));
    const gate: Block = { id: "End", name: "End", type: "gate", prompt: "Approve", position: at() };
    const run = await f.start(
      graphOf([...choices, gate], [edge("C1", "C2", "yes"), edge("C2", "End", "yes")]),
      await f.newProject(),
    );
    const shown = await f.status(run.id, "waiting");
    await api.post(`/api/flow-runs/${run.id}/pick`, {
      expectedRevision: shown.run.revision,
      branch: "yes",
    });
    const latest = await f.view(run.id);
    expect(latest.run.state.waiting?.blockId).toBe("C2");
    for (const action of ["pick", "approve", "retry", "skip", "stop"]) {
      const refusal = await api.post<{ error: string }>(
        `/api/flow-runs/${run.id}/${action}`,
        { expectedRevision: shown.run.revision, ...(action === "pick" && { branch: "yes" }) },
        409,
      );
      expect(refusal.error).toBe(REVISION_CONFLICT);
      expect(await f.view(run.id)).toEqual(latest);
      await api.post(
        `/api/flow-runs/${run.id}/${action}`,
        action === "pick" ? { branch: "yes" } : {},
        400,
      );
    }
  });

  test("flow writes and run actions use the shared revision input contract", async () => {
    const flow = await f.save(
      graphOf([{ id: "A", name: "Gate", type: "gate", prompt: "Approve", position: at() }]),
    );
    const project = await f.newProject();
    const run = await api.post<FlowRun>(
      `/api/flows/${flow.id}/run`,
      {
        projectId: project.id,
        goal: "Read the shared revision",
      },
      201,
    );
    const shown = await f.status(run.id, "waiting");
    for (const [method, path, fields] of [
      ["PATCH", `/api/flows/${flow.id}`, { name: "Changed" }],
      ["DELETE", `/api/flows/${flow.id}`, {}],
      ...["approve", "pick", "retry", "skip", "stop"].map(
        (action) =>
          [
            "POST",
            `/api/flow-runs/${run.id}/${action}`,
            action === "pick" ? { branch: "yes" } : {},
          ] as const,
      ),
    ] as const) {
      // Zero is a valid shared revision (an absent configuration starts there), but stale here.
      expect(await api.request(method, path, { ...fields, expectedRevision: 0 }, 409)).toEqual({
        error: REVISION_CONFLICT,
      });
      for (const expectedRevision of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1", null, undefined]) {
        await api.request(method, path, { ...fields, expectedRevision }, 400);
      }
    }
    expect(await f.view(run.id)).toEqual(shown);
    expect((await api.get<Flow[]>("/api/flows")).find((saved) => saved.id === flow.id)).toEqual(
      flow,
    );
  });

  for (const changed of ["contender", "comparison base"] as const) {
    test(`review 2: race Pick refuses a changed ${changed} before applying code`, async () => {
      const repo = await makeRepo();
      const project = await f.newProject(repo);
      const graph = raceTwoModels({ first: ann.id, second: bob.id });
      graph.blocks = graph.blocks.map((block) =>
        block.type === "race"
          ? { ...block, instructions: finish({ summary: "Candidate ready" }) }
          : block,
      );
      const run = await f.start(graph, project);
      const shown = await f.status(run.id, "waiting");
      const contenderId = shown.run.state.waiting?.options?.[0] ?? "";
      const contender = f.task(contenderId);
      const card = f.task(run.taskId);
      if (!contender.worktreePath || !card.worktreePath) throw new Error("Missing race worktrees");
      const changes = await api.get<Changes>(`/api/tasks/${contenderId}/changes`);
      expect(changes.files).toEqual([]);
      const reviewedHead = (await gitOk(contender.worktreePath, ["rev-parse", "HEAD"])).trim();
      const changedPath = changed === "contender" ? contender.worktreePath : card.worktreePath;
      writeFiles(changedPath, { "unreviewed.txt": "This commit was never displayed.\n" });
      await commitAll(changedPath, "External change after review");
      const beforeHead = (await gitOk(card.worktreePath, ["rev-parse", "HEAD"])).trim();
      const before = await f.view(run.id);
      const refusal = await api.post<{ error: string }>(
        `/api/flow-runs/${run.id}/pick`,
        {
          expectedRevision: shown.run.revision,
          taskId: contenderId,
          headSha: reviewedHead,
          baseSha: changes.baseSha,
        },
        409,
      );
      expect(refusal.error).toBe(
        "This contender changed since it was shown. Read its Changes again before picking it.",
      );
      expect(await f.view(run.id)).toEqual(before);
      expect((await gitOk(card.worktreePath, ["rev-parse", "HEAD"])).trim()).toBe(beforeHead);
      expect(changes.headSha).toBe(reviewedHead);
    });
  }

  test("review 3: a stale full-graph save cannot erase another editor's safety prompt", async () => {
    const graph = graphOf([
      { id: "A", name: "Gate A", type: "gate", prompt: "Approve A only.", position: at() },
    ]);
    const shown = await f.save(graph);
    const remote = await api.request<Flow>("PATCH", `/api/flows/${shown.id}`, {
      expectedRevision: shown.revision,
      graph: {
        ...graph,
        blocks: graph.blocks.map((b) => ({
          ...b,
          name: "Remote critical gate",
          prompt: "Remote safety instruction",
        })),
      },
    });
    await api.request(
      "PATCH",
      `/api/flows/${shown.id}`,
      { expectedRevision: shown.revision, name: "Local rename", graph },
      409,
    );
    const saved = (await api.get<Flow[]>("/api/flows")).find((flow) => flow.id === shown.id);
    expect(saved).toEqual(remote);
    expect(remote.revision).toBe(shown.revision + 1);
    await api.request(
      "DELETE",
      `/api/flows/${shown.id}`,
      { expectedRevision: shown.revision },
      409,
    );
    expect((await api.get<Flow[]>("/api/flows")).find((flow) => flow.id === shown.id)).toEqual(
      remote,
    );
    await api.request("PATCH", `/api/flows/${shown.id}`, { name: "Missing precondition" }, 400);
  });

  test("flows are saved, validated, renamed and deleted", async () => {
    const graph = graphOf([agent("Only", ann.id, "")]);
    const flow = await f.save(graph, "Saved flow");
    expect((await api.get<Flow[]>("/api/flows")).map((x) => x.id)).toContain(flow.id);
    const renamed = await api.request<Flow>("PATCH", `/api/flows/${flow.id}`, {
      name: "Renamed",
      expectedRevision: flow.revision,
    });
    expect(renamed.name).toBe("Renamed");
    await api.request("POST", "/api/flows", { name: "Renamed", graph }, 409);
    const bad = graphOf(
      [agent("A", ann.id, ""), agent("B", ann.id, ""), agent("C", ann.id, "")],
      [edge("A", "B"), edge("A", "C")],
    );
    const refused = await core.api("/api/flows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Bad", graph: bad }),
    });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("each needs a label");
    await api.request(
      "DELETE",
      `/api/flows/${flow.id}`,
      { expectedRevision: renamed.revision },
      204,
    );
    await api.request("GET", `/api/flows/${flow.id}`, undefined, 404).catch(() => {});
    expect((await api.get<Flow[]>("/api/flows")).map((x) => x.id)).not.toContain(flow.id);
  });

  test("a linear flow runs its blocks in order, and the replay lists what happened", async () => {
    const project = await f.newProject();
    const run = await f.start(
      graphOf(
        [
          agent(
            "Plan",
            ann.id,
            [
              `mcp:room_post ${JSON.stringify({ text: "Planning now" })}`,
              finish({ summary: "Planned it", outcome: "planned" }),
            ].join("\n"),
            "read",
          ),
          agent("Build", bob.id, finish({ summary: "Built it" })),
        ],
        [edge("Plan", "Build")],
      ),
      project,
    );
    const done = await f.status(run.id, "completed");
    expect(summaries(done)).toEqual(["Planned it", "Built it"]);
    expect(done.run.state.handoffs[0]?.outcome).toBe("planned");
    expect(kinds(done)).toEqual([
      "started",
      "block_started",
      "block_finished",
      "block_started",
      "block_finished",
      "completed",
    ]);

    const card = f.task(run.taskId);
    expect(card.kind).toBe("flow");
    expect(card.status).toBe("review");
    const steps = f.children(card.id);
    expect(steps.map((t) => t.flowBlockId)).toEqual(["Plan", "Build"]);
    expect(steps.every((t) => t.status === "done" && t.roomId === card.roomId)).toBe(true);

    const whole = await api.get<FlowReplayPage>(`/api/flow-runs/${run.id}/replay?limit=2000`);
    expect(whole.before).toBeNull();
    const replay = whole.entries;
    expect(replay.map((e) => e.at)).toEqual([...replay.map((e) => e.at)].sort((a, b) => a - b));
    // Paged backwards, two at a time: the same list, nothing twice, nothing missed.
    const paged: FlowReplayEntry[] = [];
    let before: string | null = "";
    while (before !== null) {
      const page: FlowReplayPage = await api.get<FlowReplayPage>(
        `/api/flow-runs/${run.id}/replay?limit=2${before ? `&before=${before}` : ""}`,
      );
      expect(page.entries.length).toBeLessThanOrEqual(2);
      paged.unshift(...page.entries);
      before = page.before;
    }
    expect(paged).toEqual(replay);
    await api.request("GET", `/api/flow-runs/${run.id}/replay?before=nonsense`, undefined, 400);
    expect(new Set(replay.map((e) => e.source))).toEqual(new Set(["flow", "task", "room"]));
    const message = replay.find((e) => e.source === "room");
    expect(message).toMatchObject({ source: "room", senderTaskId: steps[0]?.id, mentions: [] });
    expect(JSON.stringify(message)).not.toContain("Planning now");
    expect(replay.some((e) => e.source === "task" && e.event.taskId === steps[1]?.id)).toBe(true);
  });

  test("an agent chooses the way on with finish.next, and the user chooses when it does not", async () => {
    const project = await f.newProject();
    const branching = (next: string) =>
      graphOf(
        [
          agent("Decide", ann.id, finish({ summary: "Decided", next })),
          agent("Fix", bob.id, finish({ summary: "Fixed" })),
          agent("Ship", bob.id, finish({ summary: "Shipped" })),
        ],
        [edge("Decide", "Fix", "fix"), edge("Decide", "Ship", "ship")],
      );

    const chosen = await f.start(branching("Ship"), project);
    const done = await f.status(chosen.id, "completed");
    expect(summaries(done)).toEqual(["Decided", "Shipped"]);
    expect(decided(done)).toEqual(["ship"]);

    const lost = await f.start(branching("nowhere"), project);
    const waiting = await f.status(lost.id, "waiting");
    expect(waiting.run.state.waiting).toMatchObject({
      blockId: "Decide",
      kind: "branch",
      options: ["fix", "ship"],
    });
    expect(f.task(lost.taskId)).toMatchObject({ status: "needs_you", attention: { kind: "gate" } });
    await f.act(lost.id, "pick", { branch: "nope" }, 400);
    await f.act(lost.id, "pick", { branch: "FIX" });
    expect(summaries(await f.status(lost.id, "completed"))).toEqual(["Decided", "Fixed"]);
  });

  test("a condition reads finish.data, and one it cannot decide asks the user", async () => {
    const project = await f.newProject();
    const scored = (data: object) =>
      graphOf(
        [
          agent("Score", ann.id, finish({ summary: "Scored", data })),
          {
            id: "Check",
            name: "Check",
            position: at(),
            type: "condition",
            when: { field: "data.score", op: ">", value: 5 },
          },
          agent("High", bob.id, finish({ summary: "High road" })),
          agent("Low", bob.id, finish({ summary: "Low road" })),
        ],
        [edge("Score", "Check"), edge("Check", "High", "yes"), edge("Check", "Low", "no")],
      );

    const high = await f.start(scored({ score: 7 }), project);
    const done = await f.status(high.id, "completed");
    expect(summaries(done)).toEqual(["Scored", "High road"]);
    expect(decided(done)).toEqual(["yes"]);

    const unknown = await f.start(scored({ other: 1 }), project);
    const waiting = await f.status(unknown.id, "waiting");
    expect(waiting.run.state.waiting?.reason).toContain("cannot decide");
    expect(waiting.run.state.waiting?.options).toEqual(["yes", "no"]);
    await f.act(unknown.id, "pick", { branch: "no" });
    expect(summaries(await f.status(unknown.id, "completed"))).toEqual(["Scored", "Low road"]);
  });

  test("a loop goes round until its limit", async () => {
    const project = await f.newProject();
    const run = await f.start(
      graphOf(
        [
          agent("Work", ann.id, finish({ summary: "Another round", outcome: "not yet" })),
          {
            id: "Again",
            name: "Again",
            position: at(),
            type: "loop",
            until: { field: "outcome", op: "==", value: "done" },
            maxRounds: 3,
          },
        ],
        [edge("Work", "Again"), edge("Again", "Work", "again")],
      ),
      project,
    );
    const done = await f.status(run.id, "completed");
    expect(summaries(done)).toEqual(["Another round", "Another round", "Another round"]);
    expect(decided(done)).toEqual(["again", "again", "done"]);
    expect(done.run.state.loops).toEqual({});
  });

  test("a gate waits for the user, and stop ends the run there", async () => {
    const project = await f.newProject();
    const run = await f.start(
      graphOf(
        [
          { id: "Gate", name: "Gate", position: at(), type: "gate", prompt: "Look first." },
          agent("After", ann.id, finish({ summary: "Never runs" })),
        ],
        [edge("Gate", "After")],
      ),
      project,
    );
    await f.status(run.id, "waiting");
    expect(f.task(run.taskId)).toMatchObject({
      status: "needs_you",
      attention: { kind: "gate", detail: "Look first." },
    });
    await f.act(run.id, "retry", {}, 409);
    const stopped = await f.act(run.id, "stop");
    expect(stopped.status).toBe("stopped");
    expect(f.task(run.taskId).status).toBe("review");
    await f.act(run.id, "approve", {}, 409);
    expect(f.children(run.taskId)).toEqual([]);
  });

  test("a team block ends when every member has reported", async () => {
    const project = await f.newProject();
    const run = await f.start(
      graphOf([
        {
          id: "Team",
          name: "Team",
          position: at(),
          type: "team",
          instructions: finish({ summary: "My part is done" }),
          members: [
            { agentId: ann.id, role: "builder", access: "write" },
            { agentId: bob.id, role: "reviewer", access: "read" },
          ],
        },
      ]),
      project,
    );
    const done = await f.status(run.id, "completed");
    const members = f.children(run.taskId);
    expect(members).toHaveLength(2);
    expect(done.run.state.handoffs.map((h) => h.taskId).sort()).toEqual(
      members.map((t) => t.id).sort(),
    );
    await f.until(run.id, () => members.every((t) => f.task(t.id).status === "done"));
    expect(members[1]?.prompt).toContain("@Ann (builder)");
  });

  test("a debate: the critic objects once, then approves", async () => {
    const project = await f.newProject();
    // Each report carries the next agent's markers: the fake engine acts on every line of
    // its prompt, and the reports reach the next prompt as fenced text.
    const s3 = `Fixed the edge case\n${finish({ summary: "Good now", verdict: "approve" })}`;
    const s2 = `Handle the edge case\n${finish({ summary: s3 })}`;
    const s1 = `First draft\n${finish({ summary: s2, verdict: "object" })}`;
    const run = await f.start(
      graphOf([
        {
          id: "Debate",
          name: "Debate",
          position: at(),
          type: "debate",
          instructions: finish({ summary: s1 }),
          authorAgentId: ann.id,
          criticAgentId: bob.id,
          maxRounds: 2,
        },
      ]),
      project,
    );
    const done = await f.status(run.id, "completed");
    expect(done.run.state.handoffs).toHaveLength(1);
    expect(done.run.state.handoffs[0]).toMatchObject({ summary: s3, verdict: "approve" });
    expect(kinds(done).filter((k) => k === "objected")).toHaveLength(1);
    const [author, critic] = f.children(run.taskId);
    expect(author?.flowBlockId).toBe("Debate");
    expect(f.turns(author?.id ?? "")).toHaveLength(2);
    expect(f.turns(critic?.id ?? "")).toHaveLength(2);
  });

  test("a debate that runs out of rounds blocks, and skip accepts the author's work", async () => {
    const project = await f.newProject();
    const objection = `Not good\n${finish({ summary: "Still not good", verdict: "object" })}`;
    const s1 = `Draft\n${finish({ summary: objection, verdict: "object" })}`;
    const run = await f.start(
      graphOf([
        {
          id: "Debate",
          name: "Debate",
          position: at(),
          type: "debate",
          instructions: finish({ summary: s1 }),
          authorAgentId: ann.id,
          criticAgentId: bob.id,
          maxRounds: 1,
        },
      ]),
      project,
    );
    const blocked = await f.status(run.id, "blocked");
    expect(blocked.run.state.blocked).toMatchObject({ kind: "debate", objections: [objection] });
    expect(f.task(run.taskId).attention?.kind).toBe("failed");
    await f.act(run.id, "skip");
    const done = await f.status(run.id, "completed");
    expect(summaries(done)).toEqual([s1]);
  });

  test("a race: the user picks, the flow branch gets the winner's commit, the worktrees go", async () => {
    const repo = await makeRepo();
    const project = await f.newProject(repo);
    const run = await f.start(
      graphOf([
        {
          id: "Race",
          name: "Race",
          position: at(),
          type: "race",
          instructions: finish({ summary: "My version" }),
          contenders: [{ agentId: ann.id }, { agentId: bob.id }],
          judge: "user",
        },
      ]),
      project,
    );
    const waiting = await f.status(run.id, "waiting");
    const [aId = "", bId = ""] = waiting.run.state.waiting?.options ?? [];
    const a = f.task(aId);
    const b = f.task(bId);
    const card = f.task(run.taskId);
    if (!a.worktreePath || !b.worktreePath || !a.branch || !b.branch || !card.branch) {
      throw new Error("The contenders have no worktrees");
    }
    expect(a.worktreePath).not.toBe(b.worktreePath);
    expect(a.worktreePath).not.toBe(card.worktreePath);

    writeFiles(a.worktreePath, { "winner.txt": "A\n" });
    const winnerSha = await commitAll(a.worktreePath, "the winning change");
    writeFiles(b.worktreePath, { "loser.txt": "B\n" });
    // Uncommitted work cannot win.
    await f.act(run.id, "pick", { taskId: b.id }, 409);
    await f.act(run.id, "pick", { taskId: "not-a-contender" }, 400);

    await f.act(run.id, "pick", { taskId: a.id });
    const done = await f.status(run.id, "completed");
    expect(done.events.some((e) => e.kind === "picked" && e.data.by === "user")).toBe(true);
    expect((await gitOk(repo, ["rev-parse", `refs/heads/${card.branch}`])).trim()).toBe(winnerSha);
    for (const contender of [a, b]) {
      expect(existsSync(contender.worktreePath ?? "")).toBe(false);
      const ref = await git(repo, [
        "show-ref",
        "--verify",
        "--quiet",
        `refs/heads/${contender.branch}`,
      ]);
      expect(ref.exitCode).not.toBe(0);
      // A released worktree takes the git status with it: nothing is left to push.
      expect(f.task(contender.id)).toMatchObject({ branch: null, worktreePath: null, git: null });
    }
    expect(existsSync(card.worktreePath ?? "")).toBe(true);
  });

  test("a block that never reports gets one reminder, then blocks; retry and skip", async () => {
    const project = await f.newProject();
    const run = await f.start(
      graphOf(
        [
          agent("Lazy", ann.id, "reply: Done, but I forgot to report it."),
          agent("After", bob.id, finish({ summary: "After it" })),
        ],
        [edge("Lazy", "After")],
      ),
      project,
    );
    const blocked = await f.status(run.id, "blocked");
    expect(blocked.run.state.blocked?.reason).toContain("after a reminder");
    expect(kinds(blocked).filter((k) => k === "reminded")).toHaveLength(1);
    const [lazy] = f.children(run.taskId);
    expect(f.turns(lazy?.id ?? "").map((t) => t.origin)).toEqual(["flow", "reminder"]);
    expect(f.task(run.taskId).attention?.kind).toBe("failed");

    await f.act(run.id, "retry");
    await f.until(
      run.id,
      (v) => v.run.status === "blocked" && kinds(v).filter((k) => k === "reminded").length === 2,
    );
    expect(f.children(run.taskId)).toHaveLength(2);

    await f.act(run.id, "skip");
    const done = await f.status(run.id, "completed");
    expect(summaries(done)).toEqual(["After it"]);
    expect(done.run.state.steps).toBe(2);
  });

  test("stop ends a running block", async () => {
    const project = await f.newProject();
    const run = await f.start(graphOf([agent("Slow", ann.id, "delay: 30000")]), project);
    const working = await f.until(run.id, (v) => (v.run.state.active[0]?.taskIds.length ?? 0) > 0);
    const slowId = working.run.state.active[0]?.taskIds[0] ?? "";
    for (let i = 0; i < 400 && f.turns(slowId).length === 0; i++) await Bun.sleep(25);
    expect(f.task(run.taskId).status).toBe("working");
    const stopped = await f.act(run.id, "stop");
    expect(stopped.status).toBe("stopped");
    expect(f.task(slowId).status).not.toBe("working");
    expect(f.task(run.taskId).status).toBe("review");
    await f.act(run.id, "stop", {}, 409);
  });

  test("maxSteps bounds a run; retry allows that many more", async () => {
    const project = await f.newProject();
    const run = await f.start(
      graphOf(
        [
          agent("One", ann.id, finish({ summary: "1" })),
          agent("Two", ann.id, finish({ summary: "2" })),
          agent("Three", ann.id, finish({ summary: "3" })),
        ],
        [edge("One", "Two"), edge("Two", "Three")],
        2,
      ),
      project,
    );
    const blocked = await f.status(run.id, "blocked");
    expect(blocked.run.state.blocked).toMatchObject({ kind: "max_steps", blockId: "Three" });
    expect(summaries(blocked)).toEqual(["1", "2"]);
    await f.act(run.id, "retry");
    const done = await f.status(run.id, "completed");
    expect(summaries(done)).toEqual(["1", "2", "3"]);
    expect(done.run.state.stepLimit).toBe(4);
  });

  test("an engine without MCP reports with a <finish> block in its last message", async () => {
    const project = await f.newProject();
    const run = await f.start(
      graphOf([
        agent(
          "Text",
          ann.id,
          'reply: All done. <finish>{"summary": "Reported in text", "outcome": "ok"}</finish>',
        ),
      ]),
      project,
    );
    const done = await f.status(run.id, "completed");
    expect(done.run.state.handoffs[0]).toMatchObject({
      summary: "Reported in text",
      outcome: "ok",
    });
  });

  // ─── Review findings ──────────────────────────────────────────────────────────────────

  test("a judge's letter means the contender it was shown under, even when another is busy", async () => {
    const judge = await api.post<Agent>(
      "/api/agents",
      {
        name: "Judge",
        engineId: "fake",
        autonomy: "ask",
        instructions: "permission-run: judge-ready",
      },
      201,
    );
    const repo = await makeRepo();
    const project = await f.newProject(repo);
    const run = await f.start(
      graphOf([
        {
          id: "Race",
          name: "Race",
          position: at(),
          type: "race",
          instructions: finish({ summary: "My version", next: "A" }),
          contenders: [{ agentId: ann.id }, { agentId: bob.id }],
          judge: { agentId: judge.id },
        },
      ]),
      project,
    );
    const judging = await f.until(run.id, (v) => {
      const id = v.run.state.active[0]?.race?.judgeTaskId;
      return !!id && f.task(id).attention?.kind === "permission";
    });
    const [one = "", two = ""] = judging.run.state.active[0]?.race?.contenders ?? [];
    expect(judging.run.state.active[0]?.race?.shown).toEqual([
      { letter: "A", taskId: one },
      { letter: "B", taskId: two },
    ]);
    writeFiles(f.task(one).worktreePath ?? "", { "one.txt": "1\n" });
    const sha1 = await commitAll(f.task(one).worktreePath ?? "", "contender one");
    writeFiles(f.task(two).worktreePath ?? "", { "two.txt": "2\n" });
    await commitAll(f.task(two).worktreePath ?? "", "contender two");
    // Hold the contender in a real turn until completion cancels it. The judge cannot
    // decide before both commits and this busy state, regardless of machine speed.
    await api.post(`/api/tasks/${one}/send`, {
      text: 'mcp:ask_user {"question":"Keep the contender busy"}',
      expectedRevision: f.task(one).revision,
    });
    await f.until(run.id, () => f.task(one).attention?.kind === "question");
    const judgeId = judging.run.state.active[0]?.race?.judgeTaskId ?? "";
    const items = await api.get<ItemsPage>(`/api/tasks/${judgeId}/items`);
    const permission = items.items.find((item) => item.kind === "permission");
    if (permission?.kind !== "permission") throw new Error("The judge did not ask permission");
    await api.post(`/api/permissions/${permission.requestId}/answer`, { optionId: "allow-once" });
    const card = f.task(run.taskId);
    await f.status(run.id, "completed");
    expect((await gitOk(repo, ["rev-parse", `refs/heads/${card.branch}`])).trim()).toBe(sha1);
  });

  test("a judge naming a letter it was not shown blocks the run", async () => {
    const judge = await f.newAgent();
    const run = await f.start(
      graphOf([
        {
          id: "Race",
          name: "Race",
          position: at(),
          type: "race",
          instructions: finish({ summary: "My version", next: "C" }),
          contenders: [{ agentId: ann.id }, { agentId: bob.id }],
          judge: { agentId: judge.id },
        },
      ]),
      await f.newProject(await makeRepo()),
    );
    const blocked = await f.status(run.id, "blocked");
    expect(blocked.run.state.blocked?.reason).toContain(
      'named "C", which is not one of the results',
    );
  });

  test("deleting a contender or the flow card with unmerged work answers 409; force deletes all", async () => {
    const repo = await makeRepo();
    const project = await f.newProject(repo);
    const run = await f.start(
      graphOf([
        {
          id: "Race",
          name: "Race",
          position: at(),
          type: "race",
          instructions: finish({ summary: "My version" }),
          contenders: [{ agentId: ann.id }, { agentId: bob.id }],
          judge: "user",
        },
      ]),
      project,
    );
    const waiting = await f.status(run.id, "waiting");
    const [a, b] = (waiting.run.state.waiting?.options ?? []).map((id) => f.task(id));
    if (!a?.worktreePath || !b?.worktreePath) throw new Error("The contenders have no worktrees");
    writeFiles(a.worktreePath, { "a.txt": "A\n" });
    const shaA = await commitAll(a.worktreePath, "A's change");
    writeFiles(b.worktreePath, { "b.txt": "B\n" });
    const shaB = await commitAll(b.worktreePath, "B's change");
    const card = f.task(run.taskId);

    const one = await core.api(`/api/tasks/${a.id}`, { method: "DELETE" });
    expect(one.status).toBe(409);
    expect(JSON.stringify(await one.json())).toContain(shaA.slice(0, 7));
    const all = await core.api(`/api/tasks/${card.id}`, { method: "DELETE" });
    expect(all.status).toBe(409);
    const totals = JSON.stringify(await all.json());
    expect(totals).toContain(shaA.slice(0, 7));
    expect(totals).toContain(shaB.slice(0, 7));
    expect(existsSync(a.worktreePath)).toBe(true);

    await api.request("DELETE", `/api/tasks/${card.id}?force=true`, undefined, 204);
    expect(existsSync(a.worktreePath)).toBe(false);
    expect(existsSync(b.worktreePath)).toBe(false);
    // The run's room went with the card.
    const room = core.db
      .query<{ id: string }, [string]>("SELECT id FROM rooms WHERE id = ?1")
      .get(card.roomId ?? "");
    expect(room).toBeNull();
  });

  test("a block event that is refused blocks the run: the debate's critic was archived", async () => {
    const project = await f.newProject();
    const s2 = `delay: 2000\n${finish({ summary: "Round two done" })}`;
    const s1 = `First draft\n${finish({ summary: s2, verdict: "object" })}`;
    const run = await f.start(
      graphOf([
        {
          id: "Debate",
          name: "Debate",
          position: at(),
          type: "debate",
          instructions: finish({ summary: s1 }),
          authorAgentId: ann.id,
          criticAgentId: bob.id,
          maxRounds: 2,
        },
      ]),
      project,
    );
    const objected = await f.until(run.id, (v) => kinds(v).includes("objected"));
    const criticId = objected.run.state.active[0]?.debate?.criticTaskId ?? "";
    for (let i = 0; i < 400 && f.task(criticId).status === "working"; i++) await Bun.sleep(25);
    await api.post(`/api/tasks/${criticId}/archive`);
    const blocked = await f.status(run.id, "blocked");
    expect(blocked.run.state.blocked?.reason).toContain('"Debate" could not go on');
    expect(f.task(run.taskId).attention?.kind).toBe("failed");
    await f.act(run.id, "skip");
    await f.status(run.id, "completed");
  });

  test("a block event that is refused blocks the run: the judge's agent was deleted", async () => {
    const judge = await f.newAgent();
    const run = await f.start(
      graphOf([
        {
          id: "Race",
          name: "Race",
          position: at(),
          type: "race",
          instructions: `delay: 1500\n${finish({ summary: "v", next: "A" })}`,
          contenders: [{ agentId: ann.id }, { agentId: bob.id }],
          judge: { agentId: judge.id },
        },
      ]),
      await f.newProject(await makeRepo()),
    );
    await f.until(run.id, (v) => (v.run.state.active[0]?.taskIds.length ?? 0) === 2);
    await api.request("DELETE", `/api/agents/${judge.id}`, undefined, 204);
    const blocked = await f.status(run.id, "blocked");
    expect(blocked.run.state.blocked?.reason).toContain('"Race" could not go on');
    await f.act(run.id, "retry");
    const again = await f.status(run.id, "blocked");
    expect(again.run.state.blocked?.reason).toContain("no longer exists");
    expect((await f.act(run.id, "stop")).status).toBe("stopped");
  });

  test("a team member deleted after it reported still counts", async () => {
    const asker = await api.post<Agent>(
      "/api/agents",
      { name: "Asker", engineId: "fake", autonomy: "ask" },
      201,
    );
    const run = await f.start(
      graphOf([
        {
          id: "Team",
          name: "Team",
          position: at(),
          type: "team",
          // A command, not an edit: a read member's edit is refused by rule (section 19),
          // while a command it runs is the user's question, which holds the member here.
          instructions: `permission-run: cat notes.md\n${finish({ summary: "My part" })}`,
          members: [
            { agentId: ann.id, role: "builder", access: "write" },
            { agentId: asker.id, role: "reviewer", access: "read" },
          ],
        },
      ]),
      await f.newProject(),
    );
    const started = await f.until(run.id, (v) => (v.run.state.active[0]?.results?.length ?? 0) > 0);
    const [first = "", second = ""] = started.run.state.active[0]?.taskIds ?? [];
    for (let i = 0; i < 400 && f.task(first).status !== "review"; i++) await Bun.sleep(25);
    for (let i = 0; i < 400 && f.task(second).status !== "needs_you"; i++) await Bun.sleep(25);
    await api.request("DELETE", `/api/tasks/${first}`, undefined, 204);

    const items = await api.get<ItemsPage>(`/api/tasks/${second}/items`);
    const request = items.items.find((i) => i.kind === "permission");
    if (request?.kind !== "permission") throw new Error("no permission request");
    const allow = request.options.find((o) => o.kind.startsWith("allow"));
    await api.post(`/api/permissions/${request.requestId}/answer`, { optionId: allow?.id });
    const done = await f.status(run.id, "completed");
    expect(done.run.state.handoffs.map((h) => h.taskId).sort()).toEqual([first, second].sort());
  });

  test("a turn that fails after finish blocks the run", async () => {
    const run = await f.start(
      graphOf(
        [
          agent(
            "Work",
            ann.id,
            `${finish({ summary: "Reported early" })}\nfail: the engine crashed`,
          ),
          agent("Next", ann.id, finish({ summary: "Next ran" })),
        ],
        [edge("Work", "Next")],
      ),
      await f.newProject(),
    );
    const blocked = await f.status(run.id, "blocked");
    expect(blocked.run.state.blocked?.blockId).toBe("Work");
    expect(blocked.run.state.handoffs).toEqual([]);
  });

  test("a condition after a skipped block cannot decide, so the user picks", async () => {
    const run = await f.start(
      graphOf(
        [
          agent("Score", ann.id, finish({ summary: "Scored", data: { score: 7 } })),
          agent("Lazy", ann.id, "reply: Done, no report."),
          {
            id: "Check",
            name: "Check",
            position: at(),
            type: "condition",
            when: { field: "data.score", op: ">", value: 5 },
          },
          agent("High", ann.id, finish({ summary: "High road" })),
          agent("Low", ann.id, finish({ summary: "Low road" })),
        ],
        [
          edge("Score", "Lazy"),
          edge("Lazy", "Check"),
          edge("Check", "High", "yes"),
          edge("Check", "Low", "no"),
        ],
      ),
      await f.newProject(),
    );
    await f.status(run.id, "blocked");
    await f.act(run.id, "skip");
    const waiting = await f.status(run.id, "waiting");
    expect(waiting.run.state.waiting).toMatchObject({ blockId: "Check", kind: "branch" });
    expect(decided(waiting)).toEqual([]);
  });

  test("the project's setup command runs before a command block", async () => {
    const project = await f.newProject(await makeRepo());
    await api.request("PATCH", `/api/projects/${project.id}`, {
      setupCommand: bunLine("require('fs').writeFileSync('setup-ran.txt','x')"),
    });
    const run = await f.start(
      graphOf([
        {
          id: "Check",
          name: "Check",
          position: at(),
          type: "command",
          command: bunLine("process.exit(require('fs').existsSync('setup-ran.txt')?0:7)"),
          timeoutMs: 60_000,
        },
      ]),
      project,
    );
    const done = await f.status(run.id, "completed");
    expect(done.run.state.handoffs[0]?.exitCode).toBe(0);
  });

  describe("a setup command runs outside the run's queue", () => {
    /** Writes its process id into the workspace, then waits half a minute. */
    const slowSetup = bunLine(
      "require('fs').writeFileSync('setup.pid', String(process.pid)); setTimeout(() => {}, 30000)",
    );
    const check: Block = {
      id: "Check",
      name: "Check",
      position: { x: 0, y: 0 },
      type: "command",
      command: bunLine("process.exit(0)"),
      timeoutMs: 60_000,
    };
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    /** Starts a run of one command block on a project whose setup command is `setup`. */
    const startWithSetup = async (setup: string) => {
      const project = await f.newProject(await makeRepo());
      await api.request("PATCH", `/api/projects/${project.id}`, { setupCommand: setup });
      const flow = await f.save(graphOf([check]));
      const started = performance.now();
      const run = await api.post<FlowRun>(
        `/api/flows/${flow.id}/run`,
        { projectId: project.id, goal: "Check it." },
        201,
      );
      return { run, answeredMs: performance.now() - started };
    };
    /** Waits for the slow setup to write its process id. */
    const setupPid = async (run: FlowRun) => {
      await f.until(run.id, (v) => v.run.state.active[0]?.preparing === true);
      const file = join(f.task(run.taskId).worktreePath ?? "", "setup.pid");
      for (let i = 0; i < 400 && !existsSync(file); i++) await Bun.sleep(25);
      return Number(readFileSync(file, "utf8"));
    };
    const setupEvents = async (run: FlowRun) =>
      (await api.get<FlowReplayPage>(`/api/flow-runs/${run.id}/replay`)).entries.flatMap((e) =>
        e.source === "flow" && e.event.kind === "setup" ? [e.event.data] : [],
      );

    test("the run route answers within 1 s while a slow setup runs", async () => {
      const { run, answeredMs } = await startWithSetup(slowSetup);
      expect(answeredMs).toBeLessThan(1000);
      await setupPid(run);
      expect(f.task(run.taskId)).toMatchObject({ status: "working", activity: "Running setup" });
      expect((await f.act(run.id, "stop")).status).toBe("stopped");
    });

    test("Stop during setup ends the run at once, and the setup process is gone", async () => {
      const { run } = await startWithSetup(slowSetup);
      const pid = await setupPid(run);
      expect(alive(pid)).toBe(true);
      const asked = performance.now();
      expect((await f.act(run.id, "stop")).status).toBe("stopped");
      expect(performance.now() - asked).toBeLessThan(HALT_WAIT_MS);
      for (let i = 0; i < 200 && alive(pid); i++) await Bun.sleep(50);
      expect(alive(pid)).toBe(false);
      await f.until(run.id, (v) => kinds(v).includes("setup"));
      expect(await setupEvents(run)).toEqual([{ blockId: "Check", outcome: "stopped" }]);
    });

    test("a failing setup blocks the run with its report, also posted on the card's chat", async () => {
      const { run } = await startWithSetup(bunLine("console.log('setup broke'); process.exit(3)"));
      const blocked = await f.status(run.id, "blocked");
      const reason = blocked.run.state.blocked?.reason ?? "";
      expect(reason).toContain("failed with exit code 3");
      expect(reason).toContain("setup broke");
      const items = await api.get<ItemsPage>(`/api/tasks/${run.taskId}/items`);
      expect(items.items.filter((i) => i.kind === "notice")).toMatchObject([
        { kind: "notice", level: "error", text: reason },
      ]);
      expect(await setupEvents(run)).toEqual([{ blockId: "Check", outcome: "failed" }]);
    });
  });

  test("a team whose agent is gone creates no task, however often it is retried", async () => {
    const gone = await f.newAgent();
    const run = await f.start(
      graphOf(
        [
          agent("First", ann.id, `delay: 1500\n${finish({ summary: "First" })}`),
          {
            id: "Team",
            name: "Team",
            position: at(),
            type: "team",
            instructions: finish({ summary: "Part" }),
            members: [
              { agentId: ann.id, role: "builder", access: "write" },
              { agentId: gone.id, role: "reviewer", access: "read" },
            ],
          },
        ],
        [edge("First", "Team")],
      ),
      await f.newProject(),
    );
    await f.until(run.id, (v) => (v.run.state.active[0]?.taskIds.length ?? 0) > 0);
    await api.request("DELETE", `/api/agents/${gone.id}`, undefined, 204);
    const blocked = await f.status(run.id, "blocked");
    expect(blocked.run.state.blocked?.reason).toContain("no longer exists");
    for (let i = 0; i < 2; i++) {
      await f.act(run.id, "retry");
      await f.status(run.id, "blocked");
    }
    expect(f.children(run.taskId).map((t) => t.flowBlockId)).toEqual(["First"]);
  });

  describe("templates", () => {
    // The goal is in every block's prompt, so every block task reports.
    const goal = `Do the thing.\n${finish({ summary: "My part is done" })}`;

    const check = (graph: FlowGraph) => {
      expect(graphProblems(graph)).toEqual([]);
      return graph;
    };

    test("plan, build, review", async () => {
      const project = await f.newProject();
      const graph = check(planBuildReview({ planner: ann.id, builder: bob.id, reviewer: ann.id }));
      const run = await f.start(graph, project, goal);
      const done = await f.status(run.id, "completed");
      expect(done.run.state.handoffs.map((h) => h.blockId)).toEqual(["plan", "build", "review"]);
    });

    test("build, check, approve: a failing check goes back to the builder", async () => {
      const project = await f.newProject();
      const graph = check(
        buildCheckApprove(
          { builder: ann.id },
          {
            checkCommand: bunLine(
              "const fs=require('fs');if(fs.existsSync('checked.txt'))process.exit(0);fs.writeFileSync('checked.txt','x');console.log('not yet');process.exit(1)",
            ),
          },
        ),
      );
      const run = await f.start(graph, project, goal);
      const waiting = await f.status(run.id, "waiting");
      const commands = waiting.run.state.handoffs.filter((h) => h.source === "command");
      expect(commands.map((h) => h.exitCode)).toEqual([1, 0]);
      expect(commands[0]?.summary).toContain("not yet");
      expect(decided(waiting)).toEqual(["failed", "ok"]);
      expect(waiting.run.state.handoffs.map((h) => h.blockId)).toEqual([
        "build",
        "check",
        "build",
        "check",
      ]);

      await f.act(run.id, "approve", { note: "Looks right" });
      const done = await f.status(run.id, "completed");
      expect(done.run.state.handoffs.at(-1)).toMatchObject({
        source: "gate",
        summary: "Looks right",
      });
      expect(kinds(done)).toContain("approved");
    });

    test("race two models", async () => {
      const project = await f.newProject(await makeRepo());
      const graph = check(raceTwoModels({ first: ann.id, second: bob.id }));
      const run = await f.start(graph, project, goal);
      const waiting = await f.status(run.id, "waiting");
      expect(waiting.run.state.waiting?.kind).toBe("pick");
      await f.act(run.id, "pick", { taskId: waiting.run.state.waiting?.options?.[1] });
      const done = await f.status(run.id, "completed");
      expect(done.run.state.handoffs[0]?.taskId).toBe(waiting.run.state.waiting?.options?.[1]);
    });

    test("research in parallel", async () => {
      const project = await f.newProject();
      const graph = check(researchInParallel({ researchers: [ann.id, bob.id], writer: ann.id }));
      const run = await f.start(graph, project, goal);
      const done = await f.status(run.id, "completed");
      expect(done.run.state.handoffs.map((h) => h.blockId)).toEqual([
        "research",
        "research",
        "write",
      ]);
    });
  });

  // Every scenario above awaits completion, a blocked run, a user decision or Stop.
  // A leftover run is a failure of that scenario, not something a five-second grace
  // period can validate. Include its state so this guard cannot mask it with a timeout.
  test("guard: no run is left running with nothing in progress", () => {
    const running = core.db
      .query<{ id: string }, []>("SELECT id FROM flow_runs WHERE status = 'running'")
      .all()
      .map(({ id }) => getFlowRun(core.db, id));
    expect(running).toEqual([]);
  });
});

test("a run survives a restart of the core: the interrupted block blocks the run", async () => {
  const dataDir = makeTempDir();
  const dirs: string[] = [];
  let core = await startTestCore({ dataDir });
  try {
    let f = flows(core, dirs);
    const agentRow = await f.newAgent("Ann");
    const project = await f.newProject();
    const run = await f.start(
      graphOf(
        [
          // It reports, then its turn goes on until the core stops: the report does not count.
          agent("Slow", agentRow.id, `${finish({ summary: "Reported early" })}\ndelay: 30000`),
          agent("After", agentRow.id, finish({ summary: "After" })),
        ],
        [edge("Slow", "After")],
      ),
      project,
    );
    const working = await f.until(run.id, (v) => (v.run.state.active[0]?.results?.length ?? 0) > 0);
    const slowId = working.run.state.active[0]?.taskIds[0] ?? "";
    const command = await f.start(
      graphOf([
        {
          id: "Wait",
          name: "Wait",
          position: at(),
          type: "command",
          command: bunLine("setTimeout(() => {}, 30000)"),
          timeoutMs: 60_000,
        },
      ]),
      project,
    );
    await f.until(command.id, (v) => v.run.state.active[0]?.command !== undefined);

    await core.stop();
    core = await startTestCore({ dataDir });
    f = flows(core, dirs);
    const blocked = await f.status(run.id, "blocked");
    expect(blocked.run.state.blocked).toMatchObject({ blockId: "Slow", taskId: slowId });
    expect(blocked.run.state.handoffs).toEqual([]);
    const cut = await f.status(command.id, "blocked");
    expect(cut.run.state.blocked?.reason).toContain("the command may still be running");
    await f.act(run.id, "skip");
    expect(summaries(await f.status(run.id, "completed"))).toEqual(["After"]);
  } finally {
    await core.dispose();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }
});
