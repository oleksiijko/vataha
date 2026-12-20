import type {
  Agent,
  AgentColor,
  Attention,
  Engine,
  EngineStatus,
  State,
  Task,
  TaskStatus,
} from "@shared/contracts";

/**
 * Fake but schema-valid data for the dev-only preview route and the Playwright specs.
 * Never imported by production code. `sampleState(now)` dates everything relative to `now`
 * so relative times and "quiet for" read the same on every run.
 */

const id = (prefix: string, n: number) => `${prefix}${String(n).padStart(12 - prefix.length, "0")}`;

export const SAMPLE_PROJECT_ID = id("prj", 1);

const COLORS: AgentColor[] = ["red", "orange", "amber", "green", "teal", "blue", "violet", "pink"];
const AGENT_NAMES = ["Ada", "Bohdan", "Chen", "Dara", "Emeka", "Freya", "Gus", "Hana"];

function agent(n: number, now: number): Agent {
  return {
    revision: 0,
    id: id("agt", n),
    name: AGENT_NAMES[n] ?? `Agent ${n}`,
    engineId: n % 2 === 0 ? "claude-code" : "codex",
    model: null,
    engineMode: null,
    autonomy: "ask",
    instructions: "",
    skills: [],
    color: COLORS[n % COLORS.length] ?? "blue",
    createdAt: now - 86_400_000,
    updatedAt: now - 86_400_000,
  };
}

type TaskSeed = {
  title: string;
  status: TaskStatus;
  attention?: Attention;
  activity?: string;
  /** How long ago the core last reported anything. */
  agoMs?: number;
};

const TASKS: TaskSeed[] = [
  {
    title: "Approve running the migration on the staging database",
    status: "needs_you",
    attention: { kind: "permission", detail: "Run bun run migrate --env staging" },
  },
  {
    title: "Which date format should the export use?",
    status: "needs_you",
    attention: { kind: "question", detail: "ISO 8601 or the user's locale?" },
  },
  {
    title: "Review gate before the release notes go out",
    status: "needs_you",
    attention: { kind: "gate", detail: "Release flow waits for approval" },
  },
  {
    title: "Fix flaky checkout test",
    status: "needs_you",
    attention: { kind: "failed", detail: "Checks failed twice" },
  },
  {
    title: "Rename the billing module",
    status: "needs_you",
    attention: { kind: "interrupted", detail: "Vataha restarted mid-turn" },
  },
  {
    title: "Coordinate the API change with the mobile team",
    status: "needs_you",
    attention: { kind: "room_paused", detail: "Room paused after 12 messages" },
  },
  { title: "Add pagination to the audit log", status: "working", activity: "Editing audit.ts" },
  {
    title: "Investigate slow search queries on large workspaces with many archived projects",
    status: "working",
    activity: "Ran 3 commands",
    agoMs: 5 * 60_000,
  },
  { title: "Write onboarding copy", status: "review" },
  { title: "Upgrade the test runner", status: "review" },
  { title: "Draft the Q3 roadmap", status: "todo" },
  { title: "Remove the old feature flags", status: "done" },
];

function task(seed: TaskSeed, n: number, now: number): Task {
  const at = now - (seed.agoMs ?? (n + 1) * 7_000);
  return {
    id: id("tsk", n),
    kind: "single",
    parentTaskId: null,
    projectId: SAMPLE_PROJECT_ID,
    agentId: id("agt", n % AGENT_NAMES.length),
    title: seed.title,
    prompt: seed.title,
    status: seed.status,
    attention: seed.attention ?? null,
    activity: seed.activity ?? null,
    activityAt: at,
    checks: null,
    position: n,
    isolation: "worktree",
    baseRef: "main",
    baseSha: null,
    branch: null,
    worktreePath: null,
    roomId: null,
    flowBlockId: null,
    git: null,
    pullRequest: null,
    usage: null,
    createdAt: at - 3_600_000,
    updatedAt: at,
    archivedAt: null,
    readState: { outputSeq: 0, seenSeq: 0, revision: 0 },
    revision: 0,
  };
}

export function sampleState(now = Date.now()): State {
  return {
    dataDir: "/Users/sample/.vataha",
    projects: [
      {
        id: SAMPLE_PROJECT_ID,
        name: "Acme web",
        path: "/Users/sample/acme-web",
        setupCommand: "bun install",
        checkCommand: "bun test",
        createdAt: now - 86_400_000,
      },
      {
        id: id("prj", 2),
        name: "Acme mobile",
        path: "/Users/sample/acme-mobile",
        setupCommand: null,
        checkCommand: null,
        createdAt: now - 86_400_000,
      },
    ],
    agents: AGENT_NAMES.map((_, n) => agent(n, now)),
    tasks: TASKS.map((seed, n) => task(seed, n, now)),
    rooms: [
      {
        id: id("rom", 1),
        revision: 1,
        name: "API change",
        paused: false,
        pauseReason: null,
        pauseKind: null,
        createdAt: now - 3_600_000,
        members: [],
      },
    ],
    flows: [
      {
        id: id("flw", 1),
        revision: 1,
        name: "Release notes",
        graph: { blocks: [], edges: [], startBlockId: "", maxSteps: 20 },
        createdAt: now - 86_400_000,
        updatedAt: now - 86_400_000,
      },
    ],
    engines: [],
    assemblies: [],
  };
}

/**
 * An engine for specs: installed, signed in and on the agent protocol unless `overrides`
 * say otherwise. `status` overrides merge into the installed status.
 */
export function sampleEngine(
  id: string,
  overrides: Omit<Partial<Engine>, "status"> & { status?: Partial<EngineStatus> | null } = {},
): Engine {
  const { status, ...rest } = overrides;
  const driver = rest.driver ?? "acp";
  const followsRules = rest.followsRules ?? true;
  const connections = (rest.mcp ?? true) ? "always" : "never";
  return {
    id,
    label: id,
    revision: 1,
    launch: { command: id, args: [] },
    exec: null,
    drivers: ["acp"],
    requires: id,
    installHint: `Install ${id} with \`npm install -g ${id}\`.`,
    builtin: true,
    experimental: false,
    models: [],
    modes: [],
    driver: "acp",
    followsRules: true,
    mcp: true,
    modeSupport: {},
    capabilities: { [driver]: { followsRules, connections } },
    ...rest,
    status:
      status === null
        ? null
        : {
            installed: true,
            version: "1.0.0",
            problem: null,
            loggedIn: true,
            notice: null,
            checkedAt: Date.now(),
            ...status,
          },
  };
}
