import type { Page, Route } from "@playwright/test";
import type { Changes, Engine, Item, RoomMessage, State, Task } from "../src/shared/contracts";
import { SAMPLE_PROJECT_ID } from "../src/web/app/preview/sample-data";
import { openApp, SAMPLE } from "./support";

/** The task page with injected state: a task, its items, changes and room, all served locally. */

export const TASK_ID = "tsk000000099";
export const ROOM_ID = "rom000000001";
const now = Date.now();

export const ENGINE: Engine = {
  revision: 1,
  id: "claude-code",
  label: "Claude Code",
  launch: { command: "claude-code-acp", args: [] },
  exec: null,
  drivers: ["acp"],
  driver: "acp",
  followsRules: true,
  mcp: true,
  capabilities: { acp: { followsRules: true, connections: "always" } },
  modeSupport: {},
  requires: "claude",
  installHint: "Run `claude` once in a terminal to sign in.",
  builtin: true,
  experimental: false,
  status: {
    installed: true,
    version: "2.1.0",
    problem: null,
    loggedIn: true,
    notice: null,
    checkedAt: now,
  },
  models: [
    { id: "sonnet", name: "Sonnet", description: null },
    { id: "opus", name: "Opus", description: null },
  ],
  modes: [{ id: "default", name: "Ask before edits", description: null }],
};

export function baseTask(overrides: Partial<Task> = {}): Task {
  return {
    id: TASK_ID,
    kind: "single",
    parentTaskId: null,
    projectId: SAMPLE_PROJECT_ID,
    agentId: "agt000000000",
    title: "Add pagination to the audit log",
    prompt: "Add pagination to the audit log. It loads every row today.",
    status: "review",
    attention: null,
    activity: null,
    activityAt: now - 30_000,
    checks: { status: "passed", rounds: 1 },
    position: 99,
    isolation: "worktree",
    baseRef: "main",
    baseSha: "4f1c2d3e4f1c2d3e4f1c2d3e4f1c2d3e4f1c2d3e",
    branch: "vataha/add-pagination-tsk000",
    worktreePath: "/Users/sample/.vataha/worktrees/tsk000000099",
    roomId: ROOM_ID,
    flowBlockId: null,
    git: null,
    pullRequest: null,
    usage: { inputTokens: 48_200, outputTokens: 6_100, totalTokens: 54_300 },
    createdAt: now - 3_600_000,
    updatedAt: now - 30_000,
    archivedAt: null,
    readState: { outputSeq: 0, seenSeq: 0, revision: 0 },
    revision: 0,
    ...overrides,
  };
}

export const CHANGES: Changes = {
  headSha: "f".repeat(40),
  comparable: true,
  baseSha: "4f1c2d3e4f1c2d3e4f1c2d3e4f1c2d3e4f1c2d3e",
  files: [
    {
      path: "src/audit/paginate.ts",
      oldPath: null,
      status: "modified",
      added: 3,
      removed: 1,
      binary: false,
    },
    {
      path: "src/audit/list.test.ts",
      oldPath: null,
      status: "added",
      added: 4,
      removed: 0,
      binary: false,
    },
  ],
  diff: [
    "diff --git a/src/audit/paginate.ts b/src/audit/paginate.ts",
    "index 1111111..2222222 100644",
    "--- a/src/audit/paginate.ts",
    "+++ b/src/audit/paginate.ts",
    "@@ -1,3 +1,5 @@ export function paginate",
    "-export function paginate(rows: Row[]) {",
    "-  return rows;",
    "+export function paginate(rows: Row[], page = 1, size = 50) {",
    "+  const start = (page - 1) * size;",
    "+  return rows.slice(start, start + size);",
    " }",
    "diff --git a/src/audit/list.test.ts b/src/audit/list.test.ts",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/src/audit/list.test.ts",
    "@@ -0,0 +1,4 @@",
    '+test("pages", () => {',
    "+  expect(paginate(rows, 2)).toHaveLength(50);",
    "+});",
    "+",
    "",
  ].join("\n"),
};

export const ROOM_MESSAGES: RoomMessage[] = [1, 2, 3].map((id) => ({
  id,
  roomId: ROOM_ID,
  sender: id === 2 ? "user" : "agent",
  senderTaskId: id === 2 ? null : "tsk000000001",
  text:
    [
      "The API now returns a cursor.",
      "Mobile ships on Friday.",
      "Cursor pagination is live on staging.",
    ][id - 1] ?? "",
  mentions: [],
  depth: 0,
  createdAt: now - (4 - id) * 60_000,
}));

type Setup = {
  task?: Partial<Task>;
  items?: Item[];
  changes?: Changes;
  /** Merged into the agent's engine; `null` removes the engine from the state. */
  engine?: Partial<Engine> | null;
  /** Holds every items page this long, to show the loading state. */
  itemsDelayMs?: number;
  /** Answers the items requests instead of `items`. */
  serveItems?: (route: Route) => Promise<void>;
  serveSavedMessages?: (route: Route) => Promise<void>;
  theme?: "light" | "dark";
};

/** Opens the task page with everything it fetches served from `setup`. */
export async function openTask(page: Page, setup: Setup = {}): Promise<Task> {
  const task = baseTask(setup.task);
  const items = setup.items ?? [];
  const state: State = structuredClone(SAMPLE);
  state.tasks.push(task);
  const [ada] = state.agents;
  if (ada) state.agents[0] = { ...ada, model: "sonnet", engineMode: "default" };
  state.engines = setup.engine === null ? [] : [{ ...ENGINE, ...setup.engine }];
  const [room] = state.rooms;
  if (room) {
    state.rooms[0] = {
      ...room,
      members: [
        {
          roomId: ROOM_ID,
          taskId: "tsk000000001",
          handle: "bohdan",
          joinedAt: now,
          lastReadMessageId: 0,
        },
      ],
    };
  }

  await page.route(`**/api/tasks/${task.id}/items**`, async (route) => {
    if (setup.serveItems) return setup.serveItems(route);
    const url = new URL(route.request().url());
    const before = url.searchParams.get("before");
    const limit = Number(url.searchParams.get("limit") ?? 100);
    const older = before === null ? items : items.filter((item) => item.seq < Number(before));
    const pageItems = older.slice(-limit);
    if (setup.itemsDelayMs) await new Promise((resolve) => setTimeout(resolve, setup.itemsDelayMs));
    await route.fulfill({ json: { items: pageItems, hasMore: older.length > pageItems.length } });
  });
  await page.route(`**/api/tasks/${task.id}/saved-messages`, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    if (setup.serveSavedMessages) return setup.serveSavedMessages(route);
    return route.fulfill({ json: { revision: 0, messages: [] } });
  });
  await page.route(`**/api/tasks/${task.id}/changes`, (route) =>
    route.fulfill({ json: setup.changes ?? CHANGES }),
  );
  await page.route(`**/api/rooms/${ROOM_ID}/messages**`, (route) =>
    route.fulfill({ json: { messages: ROOM_MESSAGES, hasMore: false } }),
  );
  await openApp(page, `/tasks/${task.id}`, { state, theme: setup.theme });
  // The page's code loads on first visit; keys pressed before it replaces the skeleton are lost.
  await page.getByRole("status", { name: "Loading the task" }).waitFor({ state: "detached" });
  return task;
}
