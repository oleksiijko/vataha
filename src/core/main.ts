import { homedir } from "node:os";
import { join } from "node:path";
import type { Server } from "bun";
import { type Bus, createBus } from "./bus";
import { connectionRoutes, createConnections } from "./connections/connections";
import { type Db, openDatabase, resolveDataDir } from "./db/db";
import { listItems } from "./db/rows";
import { type BuiltinEngine, createEngineRegistry, engineRoutes } from "./engines/registry";
import { flowRoutes, registerFlowTools } from "./flows/routes";
import { createFlowRunner, type FlowRunner } from "./flows/runner";
import { createFlowStore, type FlowStore } from "./flows/store";
import { loadOrCreateToken } from "./http/auth";
import { metaRoutes } from "./http/meta";
import { startServer } from "./http/server";
import { createWsHub, type SocketData } from "./http/ws";
import {
  createMcpServersFor,
  createMcpToolRegistry,
  type McpToolRegistry,
  mcpRoutes,
} from "./mcp/server";
import { registerCrewTools } from "./mcp/tools-crew";
import { onStopSignal } from "./platform/process";
import { createRoomService, type Rooms } from "./rooms/rooms";
import { roomRoutes } from "./rooms/routes";
import {
  createSessionManager,
  markInterruptedTurns,
  sessionRoutes,
} from "./sessions/session-manager";
import type { ItemPager, SessionManager } from "./sessions/types";
import { agentRoutes } from "./tasks/agents";
import { projectRoutes } from "./tasks/projects";
import { taskRoutes } from "./tasks/routes";
import { settingsRoutes } from "./tasks/settings";
import { createTaskService } from "./tasks/tasks";
import type { TaskRuntime } from "./tasks/types";

export const DEFAULT_PORT = 4747;
const BUILT_UI_DIR = join(import.meta.dir, "../../dist/web");

export interface CoreConfig {
  dataDir: string;
  /** 0 picks a free port (tests). */
  port: number;
  /** The built UI to serve, or null when Vite serves it. */
  uiDir: string | null;
  /** The Vite dev server's origin (VATAHA_DEV_UI); allowed to call the core in development. */
  devUiOrigin: string | null;
}

export interface Core {
  config: CoreConfig;
  /** The core's own origin, e.g. http://127.0.0.1:4747. */
  url: string;
  port: number;
  token: string;
  db: Db;
  bus: Bus;
  /** Where to open the UI, with the token in the fragment. */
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
}

export interface ServiceContext {
  db: Db;
  bus: Bus;
  dataDir: string;
}

/** Implementations a caller supplies instead of the built-in ones (tests pass fakes). */
export interface CoreServices {
  /** Replaces the session manager; items are then paged straight from the database. */
  sessions?: (ctx: ServiceContext) => SessionManager;
  /** The built-in engines; by default every supported engine (plus the fake one with VATAHA_FAKE_ENGINE=1). */
  engines?: BuiltinEngine[];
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
  return {
    // Development keeps its own data so an unfinished migration never touches ~/.vataha.
    dataDir: resolveDataDir(env, join(homedir(), devUiOrigin ? ".vataha-dev" : ".vataha")),
    port,
    uiDir: devUiOrigin ? null : BUILT_UI_DIR,
    devUiOrigin: devUiOrigin ? new URL(devUiOrigin).origin : null,
  };
}

/** Opens the database, applies migrations, starts every service and serves HTTP and the WebSocket. */
export async function startCore(config: CoreConfig, services: CoreServices = {}): Promise<Core> {
  const db = openDatabase(config.dataDir);
  let server: Server<SocketData> | null = null;
  let tasks: TaskRuntime | null = null;
  let rooms: Rooms | null = null;
  let flowRuns: FlowRunner | null = null;
  try {
    const token = loadOrCreateToken(config.dataDir);
    const bus = createBus();
    const hub = createWsHub({ bus, token });
    const ctx: ServiceContext = { db, bus, dataDir: config.dataDir };

    const engines = createEngineRegistry({
      db,
      bus,
      ...(services.engines ? { builtins: services.engines } : {}),
    });
    const connections = createConnections(db);
    // Known once the server listens; engines read it when their session opens, never before.
    let coreUrl = "";
    const mcpServersFor = createMcpServersFor({ db, baseUrl: () => coreUrl, connections });
    let sessions: SessionManager;
    let pageItems: ItemPager;
    if (services.sessions) {
      sessions = services.sessions(ctx);
      pageItems = (sessionId, page) => listItems(db, sessionId, page);
    } else {
      const manager = createSessionManager({ db, bus, engines, mcpServersFor });
      sessions = manager;
      pageItems = manager.pageItems;
    }
    const taskRuntime = createTaskService({ ...ctx, sessions });
    tasks = taskRuntime;
    const roomService = createRoomService({ db, bus, tasks: taskRuntime, sessions });
    rooms = roomService;
    const mcpTools = createMcpToolRegistry();
    registerCrewTools(mcpTools, { db, rooms: roomService, tasks: taskRuntime, sessions });
    const flows = createFlowStore({ db, bus });
    const flowRunner = createFlowRunner({
      db,
      bus,
      tasks: taskRuntime,
      rooms: roomService,
      sessions,
      engines,
      store: flows,
    });
    flowRuns = flowRunner;
    registerFlowTools(mcpTools, flowRunner);

    // Feature areas add their routes here: one import and one line each.
    const routes = [
      ...metaRoutes({ db, engines: () => engines.list() }),
      ...engineRoutes({ engines }),
      ...sessionRoutes({ sessions }),
      ...projectRoutes({ db, bus, dataDir: config.dataDir }),
      ...agentRoutes({ db, bus }),
      ...settingsRoutes({ db }),
      ...taskRoutes({ db, tasks: taskRuntime, pageItems }),
      ...roomRoutes({ rooms: roomService }),
      ...flowRoutes({ store: flows, runner: flowRunner }),
      ...connectionRoutes({ connections }),
      ...mcpRoutes({ db, registry: mcpTools }),
    ];
    // After the task service subscribed to the bus, so it hears about these turns.
    markInterruptedTurns(db, bus);

    server = startServer({
      port: config.port,
      token,
      routes,
      hub,
      uiDir: config.uiDir,
      devUiOrigin: config.devUiOrigin,
    });
    const running = server;
    const port = running.port ?? config.port;
    const url = `http://127.0.0.1:${port}`;
    coreUrl = url;
    return {
      config,
      url,
      port,
      token,
      db,
      bus,
      uiUrl: `${config.devUiOrigin ?? url}/#token=${token}`,
      services: {
        sessions,
        tasks: taskRuntime,
        rooms: roomService,
        mcpTools,
        flows,
        flowRuns: flowRunner,
      },
      async stop() {
        try {
          flowRunner.dispose();
          roomService.dispose();
          await taskRuntime.dispose();
          await sessions.stopAll();
        } finally {
          hub.close();
          await running.stop(true);
          db.close();
        }
      },
    };
  } catch (error) {
    flowRuns?.dispose();
    rooms?.dispose();
    await tasks?.dispose();
    await server?.stop(true);
    db.close();
    throw error;
  }
}

/** Starts the core and stops it cleanly when asked to (Ctrl+C, SIGTERM, Ctrl+Break…). */
export async function serveUntilSignal(config: CoreConfig): Promise<Core> {
  const core = await startCore(config);
  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`\n${signal} received, stopping Vataha…`);
    core.stop().then(
      () => process.exit(0),
      (error: unknown) => {
        console.error("Vataha did not stop cleanly:", error);
        process.exit(1);
      },
    );
  };
  onStopSignal(shutdown);
  return core;
}

if (import.meta.main) {
  try {
    const core = await serveUntilSignal(configFromEnv());
    console.log(`Vataha core on ${core.url} (data in ${core.config.dataDir})`);
    console.log(`Open ${core.uiUrl}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
