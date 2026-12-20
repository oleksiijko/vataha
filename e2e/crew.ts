import { join } from "node:path";
import { type APIRequestContext, expect, type Locator, type Page } from "@playwright/test";
import type {
  Agent,
  Engine,
  Project,
  RoomMessage,
  RoomWithMembers,
  State,
  Task,
  TaskStatus,
} from "../src/shared/contracts";
import { roomWithMembersSchema } from "../src/shared/contracts";
import { sampleState } from "../src/web/app/preview/sample-data";
import { openApp, tempDir, token } from "./support";

/**
 * Fixtures for the Rooms and Agents specs: a crew state with engines and rooms in every
 * state, room messages served per room, and a small client for the real core.
 */

const MINUTE = 60_000;
export const NOW = Date.now();

const choice = (id: string, name: string, description: string | null = null) => ({
  id,
  name,
  description,
});

function engine(id: string, label: string, patch: Partial<Engine> = {}): Engine {
  return {
    id,
    label,
    revision: 1,
    launch: { command: id, args: [] },
    exec: null,
    drivers: ["acp"],
    requires: id,
    installHint: `Install it with: npm install -g ${id}`,
    builtin: true,
    experimental: false,
    status: {
      installed: true,
      version: "2.1.0",
      problem: null,
      loggedIn: null,
      notice: null,
      checkedAt: NOW,
    },
    models: [],
    modes: [],
    driver: "acp",
    followsRules: true,
    mcp: true,
    capabilities: { acp: { followsRules: true, connections: "always" } },
    modeSupport: {},
    ...patch,
  };
}

export const ENGINES: Engine[] = [
  engine("claude-code", "Claude Code", {
    installHint: "Install it with: npm install -g @anthropic-ai/claude-code",
    models: [choice("opus", "Opus"), choice("sonnet", "Sonnet")],
    modes: [
      choice("default", "Default", "Asks before each edit, as autonomy says."),
      choice("plan", "Plan", "Plans first and changes nothing until you approve."),
    ],
  }),
  engine("codex", "Codex", {
    installHint: "Install it with: npm install -g @openai/codex",
    status: {
      installed: false,
      version: null,
      problem: null,
      loggedIn: null,
      notice: null,
      checkedAt: NOW,
    },
  }),
];

const ROOM = "rom000000001";
const PAUSED_ROOM = "rom000000002";
export const SELF_PAUSE_REASON = "Agents woke each other 6 times in a row without you.";

/** The sample crew with engines, two rooms (one live, one paused by itself) and members. */
export function crewState(): State {
  const now = Date.now();
  const state = sampleState(now);
  const byTitle = (title: string): Task => {
    const task = state.tasks.find((t) => t.title === title);
    if (!task) throw new Error(`no sample task "${title}"`);
    return task;
  };
  const live = [
    byTitle("Coordinate the API change with the mobile team"),
    byTitle("Add pagination to the audit log"),
    byTitle("Write onboarding copy"),
  ];
  const paused = [byTitle("Upgrade the test runner"), byTitle("Remove the old feature flags")];
  const agentName = (task: Task) =>
    state.agents.find((a) => a.id === task.agentId)?.name ?? "agent";
  const member = (roomId: string, task: Task, lastRead: number) => ({
    roomId,
    taskId: task.id,
    handle: agentName(task),
    joinedAt: NOW - 50 * MINUTE,
    lastReadMessageId: lastRead,
  });
  // The live room's members speak for Ada, Bohdan and Chen, in that order.
  live.forEach((task, n) => {
    task.agentId = state.agents[n]?.id ?? task.agentId;
  });
  for (const task of live) task.roomId = ROOM;
  // The live room is not paused, so its member waits on a question, not on the room.
  for (const task of live) {
    if (task.attention?.kind === "room_paused") {
      task.attention = { kind: "question", detail: "Keep the old field for one release?" };
    }
  }
  // A paused room holds its reviewing members until it resumes (the core's rule).
  for (const task of paused) {
    if (task.status === "review") {
      task.status = "needs_you";
      task.attention = { kind: "room_paused", detail: SELF_PAUSE_REASON };
    }
  }
  // A fresh event, so the working member's live line reads as live, not "quiet for 1m".
  for (const task of live) if (task.status === "working") task.activityAt = now;
  for (const task of paused) task.roomId = PAUSED_ROOM;
  state.agents = state.agents.map((agent, n) =>
    n === 1
      ? { ...agent, autonomy: "free", model: "gpt-5", instructions: "Keep changes small." }
      : agent,
  );
  state.rooms = [
    {
      revision: 1,
      id: ROOM,
      name: "API change",
      paused: false,
      pauseReason: null,
      pauseKind: null,
      createdAt: NOW - 60 * MINUTE,
      members: live.map((task, n) => member(ROOM, task, n === 0 ? 205 : 0)),
    },
    {
      revision: 1,
      id: PAUSED_ROOM,
      name: "Release prep",
      paused: true,
      pauseReason: SELF_PAUSE_REASON,
      pauseKind: "wake-limit",
      createdAt: NOW - 120 * MINUTE,
      members: paused.map((task) => member(PAUSED_ROOM, task, 300)),
    },
  ];
  state.engines = ENGINES;
  return state;
}

export function room(state: State, name: string): RoomWithMembers {
  const found = state.rooms.find((r) => r.name === name);
  if (!found) throw new Error(`no room "${name}"`);
  return found;
}

function message(
  id: number,
  roomId: string,
  patch: Partial<RoomMessage> & Pick<RoomMessage, "text">,
): RoomMessage {
  return {
    id,
    roomId,
    sender: "user",
    senderTaskId: null,
    mentions: [],
    depth: 0,
    createdAt: NOW - (400 - id) * 15_000,
    ...patch,
  };
}

/** A conversation for each room: the live one long enough to page. */
export function crewMessages(state: State): Map<string, RoomMessage[]> {
  const live = room(state, "API change");
  const [ada, bohdan, chen] = live.members;
  const paused = room(state, "Release prep");
  if (!ada || !bohdan || !chen) throw new Error("the live room needs three members");
  const older = Array.from({ length: 60 }, (_, n) =>
    message(100 + n, live.id, {
      sender: "agent",
      senderTaskId: n % 2 === 0 ? bohdan.taskId : chen.taskId,
      text: `Checked part ${n + 1} of the endpoint list; nothing to change there.`,
      createdAt: NOW - 3 * 24 * 60 * MINUTE + n * MINUTE,
    }),
  );
  return new Map([
    [
      live.id,
      [
        ...older,
        message(201, live.id, {
          text: `@${ada.handle} the mobile team ships on Thursday. Can the new field land before then?`,
          mentions: [ada.taskId],
        }),
        message(202, live.id, {
          sender: "agent",
          senderTaskId: ada.taskId,
          text: `Yes. I'll keep the old field for one release so the app keeps working.\n@${bohdan.handle} can you add the new field to the audit log too?`,
          mentions: [bohdan.taskId],
        }),
        message(203, live.id, {
          sender: "agent",
          senderTaskId: bohdan.taskId,
          text: "On it. It goes in with the pagination change.",
        }),
        message(204, live.id, {
          sender: "agent",
          senderTaskId: bohdan.taskId,
          text: "Done in audit.ts; the tests pass.",
        }),
        message(205, live.id, {
          text: `Thanks. @${chen.handle} please mention the field in the onboarding copy.`,
          mentions: [chen.taskId],
        }),
        message(206, live.id, {
          sender: "system",
          text: `@${chen.handle} is done and was not woken.`,
        }),
      ],
    ],
    [
      paused.id,
      [
        message(301, paused.id, {
          sender: "system",
          text: `Room paused: ${SELF_PAUSE_REASON} Resume the room to let the agents continue.`,
        }),
      ],
    ],
  ]);
}

/**
 * Serves `GET /api/rooms/:id/messages` from `messages`, paged like the core: ascending,
 * `before` an id, `limit` the page size, `hasMore` when older ones exist.
 */
export async function serveMessages(
  page: Page,
  messages: Map<string, RoomMessage[]>,
  options: { delayMs?: number; status?: number } = {},
): Promise<void> {
  await page.route(/\/api\/rooms\/[^/]+\/messages/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const url = new URL(route.request().url());
    const roomId = url.pathname.split("/")[3] ?? "";
    if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
    if (options.status) {
      return route.fulfill({
        status: options.status,
        json: { error: "The room store is locked." },
      });
    }
    const before = Number(url.searchParams.get("before") ?? Number.POSITIVE_INFINITY);
    const limit = Number(url.searchParams.get("limit") ?? 100);
    const older = (messages.get(roomId) ?? []).filter((m) => m.id < before);
    return route.fulfill({
      json: { messages: older.slice(-limit), hasMore: older.length > limit },
    });
  });
}

/**
 * Opens a path whose screen starts with a dialog open (`?new=1`, `?agent=`): `openApp`
 * waits for the main navigation, which a modal layer hides from the accessibility tree.
 */
type OpenOptions = Parameters<typeof openApp>[2];

/**
 * Opens `path` on an injected state. The socket still signs in to the real core, but its
 * events are dropped: another spec's agents and engines must not fold into this state.
 */
export async function openCrew(page: Page, path: string, options: OpenOptions = {}): Promise<void> {
  if (options.state) {
    await page.routeWebSocket(/\/ws$/, (ws) => {
      const server = ws.connectToServer();
      server.onMessage((message) => {
        const frame: unknown = JSON.parse(String(message));
        const kind = typeof frame === "object" && frame !== null && "t" in frame ? frame.t : null;
        if (kind === "ready" || kind === "error" || kind === "task.watched") ws.send(message);
      });
    });
  }
  await openApp(page, path, options);
}

export async function openWithDialog(
  page: Page,
  path: string,
  options: OpenOptions = {},
): Promise<void> {
  await openCrew(page, "/", options);
  await page.goto(path);
}

// ─── The real core (VATAHA_FAKE_ENGINE=1) ───────────────────────────────────────────────

/** A client for the real core the specs run against. */
export function core(request: APIRequestContext) {
  const headers = { Authorization: `Bearer ${token()}` };
  const call = async <T>(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    data?: unknown,
  ) => {
    const roomTarget = /^\/api\/rooms\/([^/]+)\/(members|messages|pause|resume)$/.exec(path);
    if (method === "POST" && roomTarget) {
      const fields = (data ?? {}) as Record<string, unknown>;
      if (!("expectedRevision" in fields)) {
        const room = roomWithMembersSchema
          .array()
          .parse(await call("GET", "/api/rooms"))
          .find((room) => room.id === roomTarget[1]);
        data = { ...fields, expectedRevision: room?.revision ?? 1 };
      }
    }
    const target = /^\/api\/projects\/([^/]+)\/(config(?:\/(?:save|approve))?|rules)$/.exec(path);
    if (
      target &&
      (method === "PUT" ||
        (method === "POST" && (target[2] === "config/save" || target[2] === "config/approve")))
    ) {
      const fields = (data ?? {}) as Record<string, unknown>;
      if (!("expectedRevision" in fields)) {
        const current = await call<{ revision: number }>(
          "GET",
          `/api/projects/${target[1]}/config`,
        );
        data = { ...fields, expectedRevision: current.revision };
      }
    }
    const agentTarget = /^\/api\/agents\/([^/]+)(?:\/launch)?$/.exec(path);
    if (agentTarget && (method === "PATCH" || method === "DELETE")) {
      const fields = (data ?? {}) as Record<string, unknown>;
      if (!("expectedRevision" in fields)) {
        const agent = (await call<Agent[]>("GET", "/api/agents")).find(
          (entry) => entry.id === agentTarget[1],
        );
        data = { ...fields, expectedRevision: agent?.revision ?? 0 };
      }
    }
    const response = await request.fetch(path, { method, headers, data });
    if (!response.ok())
      throw new Error(`${method} ${path}: ${response.status()} ${await response.text()}`);
    const text = await response.text();
    return (text === "" ? null : JSON.parse(text)) as T;
  };
  const unique = () => Math.random().toString(36).slice(2, 7);
  const api = {
    call,
    unique,
    project: () =>
      call<Project>("POST", "/api/projects", {
        path: tempDir("project-"),
      }),
    agent: (name: string) =>
      call<Agent>("POST", "/api/agents", { name, engineId: "fake", autonomy: "free" }),
    /** A task in its own project folder: isolation "none" allows one writer per folder. */
    task: async (agent: Agent, title: string, prompt: string) =>
      call<Task>("POST", "/api/tasks", {
        prompt,
        title,
        projectId: (await api.project()).id,
        agentId: agent.id,
        isolation: "none",
      }),
    getTask: async (id: string) => {
      const task = (await call<Task[]>("GET", "/api/tasks")).find((t) => t.id === id);
      if (!task) throw new Error(`no task ${id}`);
      return task;
    },
    /** Waits until the task reaches `status` (and, when given, after `since`). */
    status: async (taskId: string, status: TaskStatus, since = 0) => {
      await expect
        .poll(
          async () => {
            const task = await api.getTask(taskId);
            return task.status === status && task.updatedAt >= since;
          },
          { timeout: 20_000, intervals: [100, 200, 300] },
        )
        .toBe(true);
    },
    start: async (task: Task) => {
      const since = Date.now();
      await call("POST", `/api/tasks/${task.id}/start`);
      await api.status(task.id, "review", since);
    },
  };
  return api;
}

// ─── Screenshots ─────────────────────────────────────────────────────────────────────────

/**
 * With VATAHA_SHOTS_DIR set, saves the page in light and dark at 1440 and 390 wide as
 * `<name>-<width>-<theme>.png`. An optional anchor is scrolled into view at each size. Restores 1440 × 900 and the system
 * theme afterwards.
 */
export async function shoot(
  page: Page,
  name: string,
  anchor?: Locator,
  prepare?: () => Promise<void>,
): Promise<void> {
  const dir = process.env.VATAHA_SHOTS_DIR;
  if (!dir) return;
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      if (anchor) await anchor.scrollIntoViewIfNeeded();
      if (prepare) await prepare();
      await page.waitForTimeout(200);
      await page.screenshot({
        path: join(dir, `${name}-${width}-${colorScheme}.png`),
        fullPage: width === 390,
      });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: null, reducedMotion: null });
}
