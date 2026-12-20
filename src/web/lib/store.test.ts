import { describe, expect, test } from "bun:test";
import type { Assembly, BusEventFrame, Engine, Item, State } from "@shared/contracts";
import { sampleEngine, sampleState } from "@/app/preview/sample-data";
import {
  foldItemFrame,
  type ItemsView,
  mergeNewestPage,
  mergeOlderPage,
  upsertItems,
} from "./items";
import { applyFrame, applyFrameRemembering, StateLoader } from "./store";
import { quietLabel } from "./time";
import { cn } from "./utils";

const NOW = 1_800_000_000_000;
const base = (): State => sampleState(NOW);
const firstTask = (state: State) => {
  const task = state.tasks[0];
  if (!task) throw new Error("sample has no tasks");
  return task;
};

describe("applyFrame", () => {
  test("flow revisions beat timestamps, including when the clock moves backwards", () => {
    const state = base();
    const flow = state.flows[0];
    if (!flow) throw new Error("sample has no flow");
    const newer = {
      ...flow,
      revision: flow.revision + 1,
      name: "New graph",
      updatedAt: flow.updatedAt - 1000,
    };
    const next = applyFrame(state, { t: "flow.updated", flow: newer });
    expect(next.flows[0]).toEqual(newer);
    expect(
      applyFrame(next, { t: "flow.updated", flow: { ...flow, updatedAt: newer.updatedAt + 5000 } }),
    ).toBe(next);
  });
  test("git frames update display without changing consent or reviving removed tasks", async () => {
    const state = base();
    const task = firstTask(state);
    const frame = {
      t: "task.git.updated",
      taskId: task.id,
      pullRequest: {
        provider: "github",
        number: 23,
        url: "https://github.com/test/app/pull/23",
        repo: "test/app",
        base: "main",
        title: "Reviewed change",
        state: "merged",
      },
      git: {
        state: "uncommitted",
        uncommitted: 3,
        unpushed: 2,
        behind: 1,
        pushed: false,
        remote: null,
      },
    } as const;
    const next = applyFrame(state, frame);
    expect(firstTask(next)).toEqual({ ...task, git: frame.git, pullRequest: frame.pullRequest });
    const stale = applyFrame(next, { t: "task.updated", task });
    expect(firstTask(stale).git).toEqual(frame.git);
    const loader = new StateLoader();
    const response = Promise.withResolvers<State>();
    const loading = loader.load(() => response.promise);
    loader.record(frame);
    response.resolve(state);
    expect(firstTask(await loading).git).toEqual(frame.git);
    const gone = applyFrame(next, { t: "task.removed", taskId: task.id });
    expect(applyFrame(gone, frame)).toBe(gone);
  });
  test("read receipts reconcile independently from task edits and duplicate frames preserve identity", () => {
    const state = base();
    const task = firstTask(state);
    const read = {
      t: "task.read",
      taskId: task.id,
      readState: { outputSeq: 10, seenSeq: 10, revision: 2 },
    } as const;
    const seen = applyFrame(state, read);
    expect(applyFrame(seen, read)).toBe(seen);
    const renamed = applyFrame(seen, {
      t: "task.updated",
      task: { ...task, title: "Renamed", updatedAt: task.updatedAt + 1 },
    });
    expect(firstTask(renamed).title).toBe("Renamed");
    expect(firstTask(renamed).readState).toEqual(read.readState);
    expect(applyFrame(renamed, { t: "task.updated", task: firstTask(renamed) })).toBe(renamed);
    const late = applyFrame(renamed, {
      t: "task.updated",
      task: { ...task, readState: { outputSeq: 11, seenSeq: 10, revision: 3 } },
    });
    expect(firstTask(late).title).toBe("Renamed");
    expect(firstTask(late).readState.outputSeq).toBe(11);
    expect(late.tasks[1]).toBe(state.tasks[1]);
    const gone = applyFrame(late, { t: "task.removed", taskId: task.id });
    expect(applyFrame(gone, read)).toBe(gone);
  });
  test("task.updated replaces a task and adds a new one", () => {
    const state = base();
    const task = { ...firstTask(state), title: "Renamed", updatedAt: NOW + 1 };
    const next = applyFrame(state, { t: "task.updated", task });
    expect(next.tasks.find((t) => t.id === task.id)?.title).toBe("Renamed");
    expect(next.tasks).toHaveLength(state.tasks.length);

    const added = { ...task, id: "tsk999999999" };
    expect(applyFrame(next, { t: "task.updated", task: added }).tasks).toHaveLength(
      state.tasks.length + 1,
    );
  });

  test("an older copy of a task never overwrites a newer one", () => {
    const state = base();
    const current = firstTask(state);
    const stale = { ...current, title: "Stale", updatedAt: current.updatedAt - 1 };
    expect(applyFrame(state, { t: "task.updated", task: stale })).toBe(state);
  });

  test("removal frames drop the entity and are no-ops when it is gone", () => {
    const state = base();
    const task = firstTask(state);
    const next = applyFrame(state, { t: "task.removed", taskId: task.id });
    expect(next.tasks.some((t) => t.id === task.id)).toBe(false);
    expect(applyFrame(next, { t: "task.removed", taskId: task.id })).toBe(next);
  });

  test("a deleted task never comes back from a late answer or frame", async () => {
    const apply = applyFrameRemembering(new Set());
    const state = base();
    const task = firstTask(state);
    const gone = apply(state, { t: "task.removed", taskId: task.id });
    const late = { ...task, title: "Late", updatedAt: task.updatedAt + 1000 };
    expect(apply(gone, { t: "task.updated", task: late })).toBe(gone);
    // Without the memory, the late copy would bring it back.
    expect(applyFrame(gone, { t: "task.updated", task: late }).tasks).toContainEqual(late);

    // Frames that arrived while the state loaded replay with the same memory.
    const loader = new StateLoader(apply);
    const other = state.tasks[1] ?? never();
    const loaded = await loader.load(async () => {
      loader.record({ t: "task.updated", task: late });
      loader.record({ t: "task.removed", taskId: other.id });
      loader.record({ t: "task.updated", task: { ...other, updatedAt: other.updatedAt + 1 } });
      return gone;
    });
    expect(loaded.tasks.some((t) => t.id === task.id || t.id === other.id)).toBe(false);
  });

  test("Agent revisions win over timestamps in late frames", () => {
    const state = base();
    const original = state.agents[0] ?? never();
    const latest = { ...original, revision: 3, name: "Current", updatedAt: NOW };
    const stale = { ...original, revision: 2, name: "Stale", updatedAt: NOW + 1000 };
    const updated = applyFrame(state, { t: "agent.updated", agent: latest });
    expect(applyFrame(updated, { t: "agent.updated", agent: stale }).agents[0]).toEqual(latest);
  });

  test("every global frame lands in its list", () => {
    let state = base();
    const agent = { ...(state.agents[0] ?? never()), name: "Renamed", updatedAt: NOW + 5 };
    const project = { ...(state.projects[0] ?? never()), name: "Renamed project" };
    const room = { ...(state.rooms[0] ?? never()), paused: true };
    const flow = {
      ...(state.flows[0] ?? never()),
      name: "Renamed flow",
      revision: (state.flows[0]?.revision ?? 0) + 1,
      updatedAt: NOW + 5,
    };
    const engine: Engine = {
      revision: 1,
      id: "codex",
      label: "Codex",
      launch: { command: "codex-acp", args: [] },
      exec: null,
      drivers: ["acp"],
      requires: "codex",
      installHint: "npm i -g @openai/codex",
      builtin: true,
      experimental: false,
      status: null,
      models: [],
      modes: [],
      driver: "acp",
      followsRules: true,
      mcp: true,
      capabilities: { acp: { followsRules: true, connections: "always" } },
      modeSupport: {},
    };
    const frames: BusEventFrame[] = [
      { t: "agent.updated", agent },
      { t: "project.updated", project },
      { t: "room.updated", room },
      { t: "flow.updated", flow },
      { t: "engine.updated", engine },
    ];
    state = frames.reduce(applyFrame, state);
    expect(state.agents[0]?.name).toBe("Renamed");
    expect(state.projects[0]?.name).toBe("Renamed project");
    expect(state.rooms[0]?.paused).toBe(true);
    expect(state.flows[0]?.name).toBe("Renamed flow");
    expect(state.engines.map((e) => e.id)).toEqual(["codex"]);

    const removals: BusEventFrame[] = [
      { t: "agent.removed", agentId: agent.id },
      { t: "project.removed", projectId: project.id },
      { t: "flow.removed", flowId: flow.id },
      { t: "engine.removed", engineId: "codex" },
    ];
    state = removals.reduce(applyFrame, state);
    expect(state.agents.some((a) => a.id === agent.id)).toBe(false);
    expect(state.projects.some((p) => p.id === project.id)).toBe(false);
    expect(state.flows).toHaveLength(0);
    expect(state.engines).toHaveLength(0);
  });

  test("assembly.updated keeps the newest copy and goes with its card's task.removed", () => {
    const state = base();
    const task = firstTask(state);
    const assembly: Assembly = {
      revision: 2,
      taskId: task.id,
      integrationBranch: "vataha/abcd-checkout",
      baseBranch: "main",
      verifiedTip: "b".repeat(40),
      folder: "/data/integration/x",
      contract: "",
      paused: false,
      checksMode: "combined",
      tipCheck: { status: "passed", sha: "b".repeat(40), summary: null, at: NOW },
      parts: [],
      overlaps: [],
      updatedAt: NOW,
    };
    let next = applyFrame(state, { t: "assembly.updated", assembly });
    expect(next.assemblies).toEqual([assembly]);
    const paused = { ...assembly, paused: true, revision: 3, updatedAt: NOW - 1 };
    next = applyFrame(next, { t: "assembly.updated", assembly: paused });
    expect(next.assemblies).toEqual([paused]);
    expect(applyFrame(next, { t: "assembly.updated", assembly })).toBe(next);
    expect(applyFrame(next, { t: "task.removed", taskId: task.id }).assemblies).toEqual([]);
  });

  test("session and room-message frames leave the state alone", () => {
    const state = base();
    expect(applyFrame(state, { t: "item.delta", sessionId: "s", itemId: "i", delta: "x" })).toBe(
      state,
    );
  });

  test("late engine answers cannot undo account edits or newer status and model checks", () => {
    const engine = sampleEngine("account-work", {
      revision: 2,
      status: { checkedAt: NOW },
      modelDiscovery: { source: "reported", checkedAt: NOW, problem: null },
      quota: { checkedAt: NOW, pools: [] },
    });
    const state = { ...base(), engines: [engine] };
    for (const stale of [
      { ...engine, revision: 1, label: "Old account" },
      { ...engine, status: null },
      { ...engine, quota: { checkedAt: NOW - 1, pools: [] } },
      {
        ...engine,
        modelDiscovery: {
          ...engine.modelDiscovery,
          source: "unknown" as const,
          checkedAt: NOW - 1,
          problem: null,
        },
      },
    ]) {
      expect(applyFrame(state, { t: "engine.updated", engine: stale })).toBe(state);
    }
    const edited = sampleEngine(engine.id, { revision: 3, status: null });
    expect(applyFrame(state, { t: "engine.updated", engine: edited }).engines).toEqual([edited]);
  });
});

describe("StateLoader", () => {
  test("replays frames that arrive while the state is loading", async () => {
    const loader = new StateLoader();
    const snapshot = base();
    const task = { ...firstTask(snapshot), title: "Arrived during load", updatedAt: NOW + 10 };
    let resolve: (state: State) => void = () => undefined;
    const pending = loader.load(() => new Promise<State>((r) => (resolve = r)));
    loader.record({ t: "task.updated", task });
    resolve(snapshot);
    const loaded = await pending;
    expect(loaded.tasks.find((t) => t.id === task.id)?.title).toBe("Arrived during load");

    // Frames after the load are not buffered any more.
    loader.record({ t: "task.removed", taskId: task.id });
    expect((await loader.load(async () => snapshot)).tasks).toHaveLength(snapshot.tasks.length);
  });
});

const item = (seq: number, text = ""): Item => ({
  id: `itm${String(seq).padStart(9, "0")}`,
  sessionId: "ses000000001",
  turnId: null,
  seq,
  createdAt: NOW + seq,
  updatedAt: NOW + seq,
  kind: "agent_message",
  text,
});

describe("session items", () => {
  test("upsert keeps seq order and replaces by id", () => {
    const items = upsertItems([item(1), item(3)], [item(2), { ...item(3), text: "new" } as Item]);
    expect(items.map((i) => i.seq)).toEqual([1, 2, 3]);
    expect(items[2]?.kind === "agent_message" && items[2].text).toBe("new");
  });

  test("deltas append to the message they belong to", () => {
    let view: ItemsView = { items: [item(1, "Hel")], hasMore: false };
    view = foldItemFrame(view, {
      t: "item.delta",
      sessionId: "ses000000001",
      itemId: item(1).id,
      delta: "lo",
    });
    const first = view.items[0];
    expect(first?.kind === "agent_message" && first.text).toBe("Hello");
    // A delta for an item that is not loaded is dropped.
    expect(
      foldItemFrame(view, { t: "item.delta", sessionId: "s", itemId: "missing", delta: "x" }),
    ).toBe(view);
    view = foldItemFrame(view, { t: "item.upsert", item: item(2, "Next") });
    expect(view.items).toHaveLength(2);
  });

  test("after a reconnect the newest page merges, or replaces when there is a gap", () => {
    const loaded: ItemsView = { items: [item(5), item(6)], hasMore: true };
    const merged = mergeNewestPage(loaded, { items: [item(6, "edited"), item(7)], hasMore: true });
    expect(merged.items.map((i) => i.seq)).toEqual([5, 6, 7]);
    expect(merged.hasMore).toBe(true);

    const gap = mergeNewestPage(loaded, { items: [item(40), item(41)], hasMore: true });
    expect(gap.items.map((i) => i.seq)).toEqual([40, 41]);
  });

  test("older pages prepend and take their hasMore", () => {
    const view = mergeOlderPage(
      { items: [item(5)], hasMore: true },
      { items: [item(3), item(4)], hasMore: false },
    );
    expect(view.items.map((i) => i.seq)).toEqual([3, 4, 5]);
    expect(view.hasMore).toBe(false);
  });
});

test("quiet label steps through 1m, 2m, 5m… and hours", () => {
  expect(quietLabel(NOW - 59_000, NOW)).toBeNull();
  expect(quietLabel(NOW - 60_000, NOW)).toBe("quiet for 1m");
  expect(quietLabel(NOW - 4 * 60_000, NOW)).toBe("quiet for 2m");
  expect(quietLabel(NOW - 7 * 60_000, NOW)).toBe("quiet for 5m");
  expect(quietLabel(NOW - 125 * 60_000, NOW)).toBe("quiet for 2h");
});

test("cn keeps the type scale next to a text colour", () => {
  expect(cn("text-ui text-muted-foreground")).toBe("text-ui text-muted-foreground");
  expect(cn("text-ui", "text-title")).toBe("text-title");
  expect(cn("shadow-popover", "shadow-dialog")).toBe("shadow-dialog");
});

function never(): never {
  throw new Error("sample data is missing an entity");
}

test("agent frames follow revisions even when timestamps tie or go backwards", () => {
  const state = base();
  const agent = state.agents[0];
  if (!agent) throw new Error("Missing fixture agent");
  const newest = {
    ...agent,
    revision: 2,
    autonomy: "free" as const,
    updatedAt: agent.updatedAt - 1,
  };
  const next = applyFrame(state, { t: "agent.updated", agent: newest });
  expect(next.agents.find((entry) => entry.id === agent.id)).toEqual(newest);
  expect(
    applyFrame(next, { t: "agent.updated", agent: { ...agent, updatedAt: agent.updatedAt + 1 } }),
  ).toBe(next);
});

test("review 10: older room membership frames cannot move an agent outside", () => {
  const state = base();
  const task = firstTask(state);
  const older = {
    id: "room",
    revision: 1,
    name: "Room",
    createdAt: NOW,
    paused: false,
    pauseKind: null,
    pauseReason: null,
    members: [],
  };
  const newer = {
    ...older,
    revision: 2,
    members: [
      { roomId: older.id, taskId: task.id, handle: "Member", joinedAt: NOW, lastReadMessageId: 0 },
    ],
  };
  state.rooms = [newer];
  expect(applyFrame(state, { t: "room.updated", room: older })).toBe(state);
  expect(
    applyFrame(state, { t: "room.updated", room: { ...newer, revision: 3, paused: true } }).rooms[0]
      ?.paused,
  ).toBe(true);
});
