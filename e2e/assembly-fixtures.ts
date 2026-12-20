import type { Page, WebSocketRoute } from "@playwright/test";
import {
  type Assembly,
  assemblySchema,
  type BusEventFrame,
  changesSchema,
  clientFrameSchema,
  type FinishPreview,
  finishPreviewSchema,
  itemsPageSchema,
  type Landing,
  landingSchema,
  landingsPageSchema,
  type PartState,
  serverFrameSchema,
  settingsViewSchema,
  setupViewSchema,
  stateSchema,
} from "../src/shared/contracts";
import { sampleState } from "../src/web/app/preview/sample-data";
import { openApp } from "./support";
import { baseTask, CHANGES, ENGINE } from "./task-fixtures";

export const ASSEMBLY_ID = "tsk000001000";
export const SOURCE_ID = "tsk000002000";
export const STATES: PartState[] = [
  "landed",
  "working",
  "waiting",
  "landing",
  "conflict",
  "checks_failed",
  "held",
  "blocked",
  "excluded",
  "queued",
  "todo",
  "unlanded",
];
export const PART_TITLES = [
  "API contracts",
  "Activity feed",
  "Browser tests",
  "Database indexes",
  "Shared types",
  "Search filters",
  "Resolve navigation",
  "Release notes",
  "Legacy styles",
  "Keyboard shortcuts",
  "Project notes",
  "Empty states",
];
export const partId = (index: number) => `tsk${String(1001 + index).padStart(9, "0")}`;
const NOW = 1_797_000_000_000;

export function landing(id: number, patch: Partial<Landing> = {}): Landing {
  const status = patch.status ?? "landed";
  return landingSchema.parse({
    id,
    revision: 1,
    refusalReason: null,
    droppedLinesTruncated: false,
    droppedLinesOmitted: 0,
    assemblyId: ASSEMBLY_ID,
    kind: "part",
    partId: partId(0),
    partTitle: "API contracts",
    status,
    counted: false,
    tipBefore: "a".repeat(40),
    tipAfter: status === "landed" ? "b".repeat(40) : null,
    partHead: "c".repeat(40),
    files: ["src/shared/contracts.ts"],
    conflictFiles: [],
    droppedLines: [],
    checkTail: null,
    detail: null,
    createdAt: NOW + id,
    startedAt: status === "queued" ? null : NOW + id + 1,
    endedAt: status === "queued" || status === "running" ? null : NOW + id + 2,
    ...patch,
  });
}

export function assemblyFixture(states: PartState[] = STATES) {
  const state = sampleState(NOW);
  const card = baseTask({
    id: ASSEMBLY_ID,
    kind: "assembly",
    title: "Ship the activity feed",
    prompt: "A live activity feed with safe pagination and keyboard navigation.",
    status: "working",
    agentId: null,
    roomId: null,
    usage: null,
    checks: null,
    updatedAt: NOW,
    branch: "vataha/feed-integration",
    worktreePath: "/projects/vataha/integration/activity-feed",
  });
  const source = baseTask({
    id: SOURCE_ID,
    title: "Build an activity feed",
    status: "todo",
    roomId: null,
    branch: null,
    worktreePath: null,
  });
  const tasks = states.map((partState, index) =>
    baseTask({
      id: partId(index),
      parentTaskId: ASSEMBLY_ID,
      title: PART_TITLES[index] ?? `Part ${index + 1}`,
      roomId: null,
      updatedAt: NOW,
      status:
        partState === "working"
          ? "working"
          : partState === "held"
            ? "needs_you"
            : ["waiting", "blocked", "todo"].includes(partState)
              ? "todo"
              : "review",
      attention:
        partState === "held"
          ? { kind: "landing", detail: "This resolution drops lines landed by `API contracts`." }
          : null,
    }),
  );
  const assembly: Assembly = {
    revision: 1,
    taskId: ASSEMBLY_ID,
    integrationBranch: "vataha/feed-integration",
    baseBranch: "main",
    verifiedTip: "b".repeat(40),
    folder: "/projects/vataha/integration/activity-feed",
    contract:
      "API contracts owns src/shared. Activity feed owns src/web. Preserve both sides when resolving conflicts.",
    paused: false,
    checksMode: "combined",
    tipCheck: { status: "passed", sha: "b".repeat(40), summary: null, at: NOW },
    updatedAt: NOW,
    overlaps: [],
    parts: states.map((partState, index) => ({
      taskId: partId(index),
      state: partState,
      dependsOn:
        partState === "waiting"
          ? [partId(1)]
          : partState === "blocked"
            ? [partId(8), partId(index === 0 ? 1 : 0)]
            : [],
      waitingFor: partState === "waiting" ? [partId(1)] : [],
      removedDependencies:
        partState === "blocked" ? [{ taskId: partId(8), title: "Legacy styles" }] : [],
      landedSha: partState === "landed" ? "c".repeat(40) : null,
      lastSyncedTip: null,
      pendingCommits:
        partState === "landed" || ["waiting", "blocked", "todo"].includes(partState) ? 0 : 2,
      attempts: partState === "held" ? 2 : 0,
      excluded: partState === "excluded",
      checkOutputs: [],
      lastLanding: ["landed", "landing", "conflict", "checks_failed", "held", "queued"].includes(
        partState,
      )
        ? landing(100 + index, {
            partId: partId(index),
            partTitle: tasks[index]?.title ?? "Part",
            status:
              partState === "landing"
                ? "running"
                : partState === "held"
                  ? "held_resolution"
                  : (partState as "landed" | "conflict" | "checks_failed" | "queued"),
            endedAt: partState === "landing" || partState === "queued" ? null : NOW + 200 + index,
            startedAt: partState === "queued" ? null : NOW + 100 + index,
            conflictFiles: partState === "conflict" ? ["src/shared/contracts.ts"] : [],
            checkTail:
              partState === "checks_failed" ? "bun test\n1 failed: cursor survives refresh" : null,
            detail:
              partState === "held"
                ? "This resolution drops lines landed by `API contracts`."
                : null,
            droppedLines:
              partState === "held"
                ? [
                    {
                      path: "src/web/navigation.ts",
                      lines: ["return restoreFocus(previous);"],
                      landedBy: { taskId: partId(0), title: "API contracts" },
                    },
                  ]
                : [],
          })
        : null,
    })),
  };
  state.tasks = [card, source, ...tasks];
  state.assemblies = [assembly];
  state.rooms = [];
  state.flows = [];
  state.engines = [ENGINE];
  const log = assembly.parts
    .flatMap((part) => (part.lastLanding ? [part.lastLanding] : []))
    .sort((a, b) => b.id - a.id);
  const preview: FinishPreview = {
    commits: 7,
    merge: { blocked: null },
    pullRequest: {
      blocked: null,
      title: "Ship the activity feed",
      body: "## Contract\nAPI contracts owns src/shared.\n\n## Landings\nAPI contracts landed.",
    },
  };
  return { state, assembly, card, source, log, preview };
}

export async function serveAssembly(page: Page, fixture = assemblyFixture()) {
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket("**/ws", (socket) => {
    sockets.push(socket);
    socket.onMessage((message) => {
      const frame = clientFrameSchema.parse(JSON.parse(String(message)));
      if (frame.t === "auth") socket.send(JSON.stringify({ t: "ready" }));
      if (frame.t === "watch.task") socket.send(JSON.stringify({ ...frame, t: "task.watched" }));
    });
  });
  await page.route("**/api/state", (route) =>
    route.fulfill({ json: stateSchema.parse(fixture.state) }),
  );
  await page.route("**/api/settings", (route) =>
    route.fulfill({
      json: settingsViewSchema.parse({ revision: 0, defaultAgentId: fixture.source.agentId }),
    }),
  );
  await page.route("**/api/setup", (route) =>
    route.fulfill({ json: setupViewSchema.parse({ session: null, items: [] }) }),
  );
  await page.route("**/api/tasks/*/items**", (route) =>
    route.fulfill({ json: itemsPageSchema.parse({ items: [], hasMore: false }) }),
  );
  await page.route("**/api/tasks/*/changes", (route) =>
    route.fulfill({ json: changesSchema.parse(CHANGES) }),
  );
  await page.route(`**/api/assemblies/${ASSEMBLY_ID}`, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: assemblySchema.parse(fixture.assembly) })
      : route.fallback(),
  );
  await page.route(`**/api/assemblies/${ASSEMBLY_ID}/landings**`, (route) => {
    const url = new URL(route.request().url());
    const before = Number(url.searchParams.get("before") ?? Number.POSITIVE_INFINITY);
    const limit = Number(url.searchParams.get("limit") ?? 30);
    const entries = fixture.log.filter((entry) => entry.id < before);
    return route.fulfill({
      json: landingsPageSchema.parse({
        landings: entries.slice(0, limit),
        hasMore: entries.length > limit,
      }),
    });
  });
  await page.route(`**/api/assemblies/${ASSEMBLY_ID}/finish`, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: finishPreviewSchema.parse(fixture.preview) })
      : route.fallback(),
  );
  return {
    fixture,
    open: (path = `/tasks/${ASSEMBLY_ID}`, theme: "light" | "dark" = "light") =>
      openApp(page, path, { sample: false, theme }),
    send: (frame: BusEventFrame) => {
      for (const socket of sockets) socket.send(JSON.stringify(serverFrameSchema.parse(frame)));
    },
    disconnect: () => sockets.at(-1)?.close(),
    update: (patch: Partial<Assembly> = {}) => {
      fixture.assembly = assemblySchema.parse({
        ...fixture.assembly,
        ...patch,
        updatedAt: fixture.assembly.updatedAt + 1,
        revision: fixture.assembly.revision + 1,
      });
      fixture.state.assemblies = [fixture.assembly];
      return fixture.assembly;
    },
  };
}
