import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Session } from "@shared/contracts";
import { graphProblems } from "@shared/flow-graph";
import { randomHex } from "@shared/ids";
import { stopRuntimeSchema } from "@shared/install";
import type { Server } from "bun";
import { type Advisor, createAdvisor } from "./advisor/advisor";
import { advisorRoutes } from "./advisor/routes";
import { assemblyRoutes } from "./assembly/routes";
import { type AssemblyService, createAssemblyService } from "./assembly/service";
import { SETUP_FLOW_TEMPLATES, type SetupFlows } from "./assistant/plan";
import { setupRoutes } from "./assistant/routes";
import { createSetupService } from "./assistant/setup";
import { registerSetupTools, setupPermissionPolicy } from "./assistant/tools";
import { type Bus, createBus } from "./bus";
import { agentLaunchRoutes, createAgentLaunch } from "./config/agent-launch";
import { bundleRoutes, type FlowBundleStore } from "./config/bundle";
import { createProjectConfig } from "./config/config";
import { connectionAccessRoutes, createConnectionAccess } from "./config/connection-access";
import { configRoutes } from "./config/routes";
import { connectionRoutes, createConnections } from "./connections/connections";
import { type Db, openDatabase, resolveDataDir } from "./db/db";
import { createMaintenance } from "./db/maintenance";
import { getProject, getSession, getTask, listItems, listTasks } from "./db/rows";
import { discoverAcpChoices } from "./engines/model-discovery";
import { type BuiltinEngine, createEngineRegistry, engineRoutes } from "./engines/registry";
import { skillRoutes } from "./engines/skills";
import type { EngineRegistry } from "./engines/types";
import { flowRoutes, registerFlowTools } from "./flows/routes";
import { createFlowRunner, type FlowRunner } from "./flows/runner";
import { createFlowStore, type FlowStore } from "./flows/store";
import { gitRoutes } from "./git/routes";
import { createGitService, type GitService } from "./git/service";
import { loadOrCreateToken } from "./http/auth";
import { metaRoutes } from "./http/meta";
import { HttpError, json, readBody, startServer } from "./http/server";
import { createWsHub, type SocketData } from "./http/ws";
import {
  createMcpServersFor,
  createMcpToolRegistry,
  type McpToolRegistry,
  mcpRoutes,
} from "./mcp/server";
import { registerCrewTools } from "./mcp/tools-crew";
import { createNoteService } from "./notes/notes";
import { noteRoutes, registerNoteTools } from "./notes/routes";
import { autostartRoutes } from "./platform/autostart";
import { bunChildArgs } from "./platform/bun-child";
import { envFileRefusal } from "./platform/env-files";
import { onStopSignal } from "./platform/process";
import { resourcePath } from "./platform/resources";
import { claimRuntimeState, removeRuntimeState } from "./platform/runtime-state";
import { createPermissionPolicy } from "./policy/policy";
import { createRoomService, type Rooms } from "./rooms/rooms";
import { roomRoutes } from "./rooms/routes";
import {
  createSessionManager,
  markInterruptedTurns,
  sessionRoutes,
} from "./sessions/session-manager";
import type { ItemPager, SessionManager } from "./sessions/types";
import { agentRoutes } from "./tasks/agents";
import { composerRoutes } from "./tasks/composer-tools";
import { fileRoutes } from "./tasks/files";
import { projectRoutes } from "./tasks/projects";
import { taskRoutes } from "./tasks/routes";
import { settingsRoutes } from "./tasks/settings";
import { createTaskService } from "./tasks/tasks";
import { projectInstructions } from "./tasks/text";
import type { TaskRuntime } from "./tasks/types";
import { createCloneService } from "./workspaces/clone";
import { worktreeRoutes } from "./workspaces/inventory";

export const DEFAULT_PORT = 4747;
const BUILT_UI_DIR = resourcePath("web") ?? join(import.meta.dir, "../../dist/web");

export interface CoreConfig {
  dataDir: string;
  /** 0 picks a free port (tests). */
  port: number;
  /** The built UI to serve, or null when Vite serves it. */
  uiDir: string | null;
  /** The Vite dev server's origin (VATAHA_DEV_UI); allowed to call the core in development. */
  devUiOrigin: string | null;
  /**
   * VATAHA_GITHUB_API_URL: a GitHub REST API on this computer called instead of
   * api.github.com (tests point it at a fake). With it set, the GitHub CLI's token is never
   * read.
   */
  githubApiUrl?: string | null;
}

export interface Core {
  config: CoreConfig;
  /** The core's own origin, e.g. http://127.0.0.1:4747. */
  url: string;
  port: number;
  token: string;
  db: Db;
  bus: Bus;
  /** Public address of the local UI. */
  uiUrl: string;
  /** The services, for features that build on them (flows, the setup chat) and for tests. */
  services: CoreRuntime;
  stop(): Promise<void>;
}

/** What `startCore` built. Wave 2 streams create their services from these. */
export interface CoreRuntime {
  sessions: SessionManager;
  tasks: TaskRuntime;
  rooms: Rooms;
  /** Add MCP tools here before the first engine session opens. */
  mcpTools: McpToolRegistry;
  /** Saved flows; `createFlow(graph, name)` is how the setup chat makes one. */
  flows: FlowStore;
  /** Running flows (section 10). */
  flowRuns: FlowRunner;
  assemblies: AssemblyService;
  /** Commit, push, pull requests and git status (section 21). */
  git: GitService;
}

export interface ServiceContext {
  db: Db;
  bus: Bus;
  dataDir: string;
}

/** Implementations a caller supplies instead of the built-in ones (tests pass fakes). */
export interface CoreServices {
  /** Test transport for Git hosting; production uses the provider HTTPS APIs. */
  hostingRequest?: (url: string, init: RequestInit) => Promise<Response>;
  runtime?: { instanceId: string; shutdown: (reason: string) => void };
  /** Replaces the session manager; items are then paged straight from the database. */
  sessions?: (ctx: ServiceContext) => SessionManager;
  /** Fake mode replaces nonempty definitions with fake engines; an empty list stays empty. */
  engines?: BuiltinEngine[];
  /**
   * Section 19: where export and import read and write flows. The flows service passes its
   * own store; until then flows are read and written straight from the `flows` table.
   */
  flowBundleStore?: (ctx: ServiceContext) => FlowBundleStore;
  /** What the setup chat creates flows with; without it, plans that need a flow are refused. */
  setupFlows?: SetupFlows;
}

/** Reads VATAHA_PORT, VATAHA_DATA_DIR and VATAHA_DEV_UI. Throws on a malformed value. */
export function configFromEnv(env: Record<string, string | undefined> = process.env): CoreConfig {
  const rawPort = env.VATAHA_PORT?.trim();
  const port = rawPort ? Number(rawPort) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`VATAHA_PORT must be a port number, got "${rawPort}"`);
  }
  const devUiOrigin = env.VATAHA_DEV_UI?.trim() || null;
  if (devUiOrigin !== null && !URL.canParse(devUiOrigin)) {
    throw new Error(
      `VATAHA_DEV_UI must be an origin like http://127.0.0.1:5174, got "${devUiOrigin}"`,
    );
  }
  const githubApiUrl = env.VATAHA_GITHUB_API_URL?.trim() || null;
  if (githubApiUrl !== null && !isLoopbackUrl(githubApiUrl)) {
    throw new Error(
      `VATAHA_GITHUB_API_URL is for tests and must point at this computer (http or https on 127.0.0.1, localhost or [::1]), got "${githubApiUrl}"`,
    );
  }
  return {
    // Development keeps its own data so an unfinished migration never touches ~/.vataha.
    dataDir: resolveDataDir(env, join(homedir(), devUiOrigin ? ".vataha-dev" : ".vataha")),
    port,
    uiDir: devUiOrigin ? null : BUILT_UI_DIR,
    devUiOrigin: devUiOrigin ? new URL(devUiOrigin).origin : null,
    githubApiUrl,
  };
}

/** The token travels to this URL: a test API on this computer, never another host. */
function isLoopbackUrl(raw: string): boolean {
  if (!URL.canParse(raw)) return false;
  const url = new URL(raw);
  return (
    !url.username &&
    !url.password &&
    ["http:", "https:"].includes(url.protocol) &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  );
}

/** Opens the database, applies migrations, starts every service and serves HTTP and the WebSocket. */
export async function startCore(config: CoreConfig, services: CoreServices = {}): Promise<Core> {
  const db = openDatabase(config.dataDir);
  let maintenance: ReturnType<typeof createMaintenance> | null = null;
  let server: Server<SocketData> | null = null;
  let tasks: TaskRuntime | null = null;
  let rooms: Rooms | null = null;
  let advisor: Advisor | null = null;
  let flowRuns: FlowRunner | null = null;
  let assemblies: AssemblyService | null = null;
  let gitService: GitService | null = null;
  let clones: ReturnType<typeof createCloneService> | null = null;
  let engineRegistry: EngineRegistry | null = null;
  try {
    const token = loadOrCreateToken(config.dataDir);
    const browserToken = config.uiDir || config.devUiOrigin ? randomHex() : undefined;
    // Writes the empty config every Bun child reads instead of its task folder's; each
    // launch writes it again if it went missing.
    bunChildArgs(config.dataDir);
    const bus = createBus();
    const hub = createWsHub({
      bus,
      token,
      browserToken,
      taskForSession: (id) => getSession(db, id)?.taskId ?? null,
    });
    const ctx: ServiceContext = { db, bus, dataDir: config.dataDir };

    const engines = createEngineRegistry({
      db,
      bus,
      dataDir: config.dataDir,
      discoverChoices: (engine) => discoverAcpChoices(engine, config.dataDir),
      ...(services.engines ? { builtins: services.engines } : {}),
    });
    engineRegistry = engines;
    const connections = createConnections(db);
    // Section 19: project configuration, per-agent launch settings, connection access.
    const projectConfig = createProjectConfig({ db, bus });
    const launch = createAgentLaunch(db, bus);
    const access = createConnectionAccess(db);
    // Known once the server listens; engines read it when their session opens, never before.
    let coreUrl = "";
    const mcpServersFor = createMcpServersFor({
      db,
      baseUrl: () => coreUrl,
      connections,
      allowed: access.allows,
    });
    const notes = createNoteService({ db, bus });
    let sessions: SessionManager;
    let recoverSessionDispatches: (() => Session[]) | null = null;
    let pageItems: ItemPager;
    if (services.sessions) {
      sessions = services.sessions(ctx);
      pageItems = (sessionId, page) => listItems(db, sessionId, page);
    } else {
      const manager = createSessionManager({
        db,
        bus,
        engines,
        dataDir: config.dataDir,
        mcpServersFor,
        // The setup chat's own policy first; task sessions go on to the project rules.
        permissionPolicy: setupPermissionPolicy(
          createPermissionPolicy({ db, rulesFor: projectConfig.rulesFor }),
        ),
        launchExtras: launch.extrasFor,
        beforeTurn: async (session, fresh, replay) =>
          assemblies?.beforeTurn(session, fresh, replay) ?? null,
        // A task session's preamble is followed by the project's instructions, then the
        // project notes, both read when it is sent; the task's prompt comes last.
        preambleContext: async (session, prompt) => {
          if (session.taskId === null) return null;
          const task = getTask(db, session.taskId);
          const project = task ? getProject(db, task.projectId) : null;
          const parts = [
            project ? projectInstructions(projectConfig.settingsFor(project).instructions) : null,
            await notes.promptSection(session.taskId, prompt),
            assemblies?.preambleContext(session.taskId) ?? null,
          ].filter((part) => part !== null);
          return parts.length > 0 ? parts.join("\n\n") : null;
        },
      });
      sessions = manager;
      recoverSessionDispatches = manager.recoverDispatches;
      pageItems = manager.pageItems;
    }
    const taskRuntime = createTaskService({
      ...ctx,
      sessions,
      settingsFor: projectConfig.settingsFor,
      launchExtras: launch.extrasFor,
      engines,
    });
    tasks = taskRuntime;
    clones = createCloneService({ db, bus, dataDir: config.dataDir, tasks: taskRuntime });
    const git = createGitService({
      db,
      bus,
      tasks: taskRuntime,
      githubApiUrl: config.githubApiUrl ?? null,
      hostingRequest: services.hostingRequest,
      appOpen: () => hub.clients() > 0,
      followsRules: (engineId) => engines.get(engineId)?.followsRules ?? true,
    });
    gitService = git;
    // A raised limit of working tasks starts waiting tasks at once.
    projectConfig.onChange((projectId) => taskRuntime.releaseSlots(projectId));
    const roomService = createRoomService({
      db,
      bus,
      tasks: taskRuntime,
      sessions,
      limitsFor: projectConfig.limitsFor,
    });
    rooms = roomService;
    const mcpTools = createMcpToolRegistry();
    registerCrewTools(mcpTools, { db, rooms: roomService, tasks: taskRuntime, sessions });
    registerNoteTools(mcpTools, { notes });
    const flows = createFlowStore({ db, bus });
    const flowRunner = createFlowRunner({
      db,
      bus,
      tasks: taskRuntime,
      rooms: roomService,
      sessions,
      engines,
      store: flows,
      launchExtras: launch.extrasFor,
      maxStepsFor: (projectId) => projectConfig.limitsFor(projectId).flowMaxSteps,
    });
    flowRuns = flowRunner;
    registerFlowTools(mcpTools, flowRunner);
    const advisorService = createAdvisor({
      db,
      bus,
      // The check command may come from the approved project file, not the projects row.
      checkCommandOf: (project) => projectConfig.settingsFor(project).checkCommand,
      followsRules: (agent) => engines.get(agent.engineId)?.followsRules ?? true,
      engineLabelOf: (agent) => engines.get(agent.engineId)?.label ?? agent.engineId,
      hasDenyRule: (projectId) =>
        projectConfig.rulesFor(projectId).some((rule) => rule.decision === "deny"),
    });
    advisor = advisorService;
    const setupFlows: SetupFlows = services.setupFlows ?? {
      createFlow: (graph, name) => flows.createFlow(graph, name),
      validateFlowGraph: (graph) => graphProblems(graph).join(" ") || null,
      templates: SETUP_FLOW_TEMPLATES,
    };
    const setup = createSetupService({
      ...ctx,
      engines,
      sessions,
      pageItems,
      tasks: taskRuntime,
      rooms: roomService,
      connections,
      flows: setupFlows,
      commandsLocked: projectConfig.commandsLocked,
    });
    registerSetupTools(mcpTools, { db, engines, connections, flows: setupFlows, setup });

    const assemblyService = createAssemblyService({
      ...ctx,
      tasks: taskRuntime,
      rooms: roomService,
      engines,
      settingsFor: projectConfig.settingsFor,
      pullRequests: git,
    });
    assemblies = assemblyService;
    taskRuntime.attachAssembly(assemblyService);

    maintenance = createMaintenance(db, () =>
      listTasks(db).some((task) => taskRuntime.isActive(task.id)),
    );
    // Feature areas add their routes here: one import and one line each.
    const routes = [
      ...metaRoutes({ db, dataDir: config.dataDir, engines: () => engines.list() }),
      ...engineRoutes({ engines }),
      ...skillRoutes({ db, engines }),
      ...sessionRoutes({ sessions }),
      ...worktreeRoutes(db, config.dataDir),
      ...clones.routes,
      ...projectRoutes({
        db,
        bus,
        dataDir: config.dataDir,
        commandsLocked: projectConfig.commandsLocked,
      }),
      ...agentRoutes({ db, bus, engines }),
      ...settingsRoutes({ db, onProviderResumeChange: () => taskRuntime.rearmAutoResumes() }),
      ...maintenance.routes,
      ...autostartRoutes(config.dataDir, config.port),
      ...(services.runtime
        ? [
            {
              method: "GET" as const,
              path: "/api/runtime",
              auth: "cli" as const,
              handler: () => json({ pid: process.pid, instanceId: services.runtime?.instanceId }),
            },
            {
              method: "POST" as const,
              path: "/api/runtime/stop",
              auth: "cli" as const,
              handler: async ({ req }: { req: Request }) => {
                const body = await readBody(req, stopRuntimeSchema);
                if (body.instanceId !== services.runtime?.instanceId)
                  throw new HttpError(
                    409,
                    "The running instance changed. Run vataha status and try again.",
                  );
                setTimeout(() => services.runtime?.shutdown("Stop requested"), 50);
                return json({ ok: true });
              },
            },
          ]
        : []),
      ...composerRoutes(db),
      ...fileRoutes(db),
      ...taskRoutes({ db, bus, tasks: taskRuntime, pageItems }),
      ...assemblyRoutes({ db, assemblies: assemblyService }),
      ...gitRoutes({ git, db }),
      ...roomRoutes({ rooms: roomService }),
      ...flowRoutes({ store: flows, runner: flowRunner }),
      ...connectionRoutes({ connections }),
      ...noteRoutes({ db, notes }),
      ...setupRoutes({ setup }),
      ...mcpRoutes({ db, registry: mcpTools }),
      ...advisorRoutes({ advisor: advisorService }),
      ...configRoutes({ config: projectConfig }),
      ...agentLaunchRoutes({ launch }),
      ...connectionAccessRoutes({ access }),
      ...bundleRoutes({
        db,
        engines,
        bus,
        flows: services.flowBundleStore?.(ctx) ?? flows,
        launch,
      }),
    ];
    // After the task service subscribed to the bus, so it hears about these turns.
    markInterruptedTurns(db, bus);

    server = startServer({
      port: config.port,
      token,
      browserToken,
      routes,
      hub,
      uiDir: config.uiDir,
      devUiOrigin: config.devUiOrigin,
    });
    const running = server;
    const port = running.port ?? config.port;
    const url = `http://127.0.0.1:${port}`;
    coreUrl = url;
    await assemblyService.recover();
    for (const session of recoverSessionDispatches?.() ?? []) {
      try {
        if (session.taskId !== null) {
          const task = getTask(db, session.taskId);
          const resumed =
            task?.status === "todo"
              ? taskRuntime.begin(session.taskId)
              : taskRuntime.beginResume(session.taskId);
          await resumed.done;
        } else sessions.release(session.id);
      } catch (error) {
        sessions.addNotice(session.id, {
          level: "error",
          text: `The unsent message could not resume. Continue when the problem is fixed: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
    // Tasks that waited for a slot when the core stopped start now, in their order.
    taskRuntime.releaseSlots();
    taskRuntime.rearmAutoResumes();
    return {
      config,
      url,
      port,
      token,
      db,
      bus,
      uiUrl: `${config.devUiOrigin ?? url}/`,
      services: {
        sessions,
        tasks: taskRuntime,
        rooms: roomService,
        mcpTools,
        flows,
        flowRuns: flowRunner,
        assemblies: assemblyService,
        git,
      },
      async stop() {
        try {
          await maintenance?.dispose();
          setup.dispose();
          await clones?.dispose();
          await git.dispose();
          flowRunner.dispose();
          advisorService.dispose();
          roomService.dispose();
          // Hold session queues before a finishing landing can release their prompts.
          await Promise.all([assemblyService.dispose(), taskRuntime.dispose(), sessions.stopAll()]);
        } finally {
          hub.close();
          await running.stop(true);
          await engines.dispose();
          db.close();
        }
      },
    };
  } catch (error) {
    await maintenance?.dispose();
    await clones?.dispose();
    await gitService?.dispose();
    flowRuns?.dispose();
    advisor?.dispose();
    await assemblies?.dispose();
    rooms?.dispose();
    await tasks?.dispose();
    await server?.stop(true);
    await engineRegistry?.dispose();
    db.close();
    throw error;
  }
}

/** Starts the core and stops it cleanly when asked to (Ctrl+C, SIGTERM, Ctrl+Break…). */
export async function serveUntilSignal(
  config: CoreConfig,
  services: CoreServices = {},
): Promise<Core> {
  const instanceId = randomUUID();
  claimRuntimeState(config.dataDir, { pid: process.pid, port: config.port, instanceId });
  let core: Core;
  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`\n${signal} received, stopping Vataha…`);
    core.stop().then(
      () => {
        removeRuntimeState(config.dataDir, instanceId);
        process.exit(0);
      },
      (error: unknown) => {
        console.error("Vataha did not stop cleanly:", error);
        process.exit(1);
      },
    );
  };
  try {
    core = await startCore(config, { ...services, runtime: { instanceId, shutdown } });
  } catch (error) {
    removeRuntimeState(config.dataDir, instanceId);
    throw error;
  }
  process.on("exit", () => removeRuntimeState(config.dataDir, instanceId));
  onStopSignal(shutdown);
  return core;
}

if (import.meta.main) {
  try {
    const refusal = envFileRefusal(process.cwd(), process.execArgv);
    if (refusal) throw new Error(refusal);
    const core = await serveUntilSignal(configFromEnv());
    console.log(`Vataha core on ${core.url} (data in ${core.config.dataDir})`);
    console.log(`Open ${core.uiUrl}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
