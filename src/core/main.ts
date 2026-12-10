import { homedir } from "node:os";
import { join } from "node:path";
import type { Server } from "bun";
import { type Bus, createBus } from "./bus";
import { connectionRoutes, createConnections } from "./connections/connections";
import { type Db, openDatabase, resolveDataDir } from "./db/db";
import { listItems } from "./db/rows";
import { createEngineRegistry, engineRoutes } from "./engines/registry";
import { loadOrCreateToken } from "./http/auth";
import { metaRoutes } from "./http/meta";
import { startServer } from "./http/server";
import { createWsHub, type SocketData } from "./http/ws";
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
  stop(): Promise<void>;
}

export interface ServiceContext {
  db: Db;
  bus: Bus;
  dataDir: string;
}

/** Implementations a caller supplies instead of the built-in ones (tests pass fakes). */
export interface CoreServices {
  sessions?: (ctx: ServiceContext) => SessionManager;
  pageItems?: (ctx: ServiceContext) => ItemPager;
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

/** Opens the database, applies migrations, and serves HTTP and the WebSocket. */
export async function startCore(config: CoreConfig, services: CoreServices = {}): Promise<Core> {
  const db = openDatabase(config.dataDir);
  let server: Server<SocketData> | null = null;
  let tasks: TaskRuntime | null = null;
  try {
    const token = loadOrCreateToken(config.dataDir);
    const bus = createBus();
    const hub = createWsHub({ bus, token });
    const engines = createEngineRegistry({ db, bus });

    const ctx: ServiceContext = { db, bus, dataDir: config.dataDir };
    let sessions: SessionManager;
    let pageItems: ItemPager;
    if (services.sessions) {
      sessions = services.sessions(ctx);
      pageItems = services.pageItems?.(ctx) ?? ((id, page) => listItems(db, id, page));
    } else {
      const manager = createSessionManager({ db, bus, engines });
      sessions = manager;
      pageItems = services.pageItems?.(ctx) ?? manager.pageItems;
    }
    tasks = createTaskService({ ...ctx, sessions });
    const taskRuntime = tasks;

    // Feature areas add their routes here: one import and one line each.
    const connections = createConnections(db);
    const routes = [
      ...metaRoutes({ db, engines: () => engines.list() }),
      ...engineRoutes({ engines }),
      ...sessionRoutes({ sessions }),
      ...projectRoutes({ db, bus }),
      ...agentRoutes({ db, bus }),
      ...settingsRoutes({ db }),
      ...taskRoutes({ db, tasks: taskRuntime, pageItems }),
      ...connectionRoutes({ connections }),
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
    return {
      config,
      url,
      port,
      token,
      db,
      bus,
      uiUrl: `${config.devUiOrigin ?? url}/#token=${token}`,
      async stop() {
        try {
          taskRuntime.dispose();
          await sessions.stopAll();
        } finally {
          hub.close();
          await running.stop(true);
          db.close();
        }
      },
    };
  } catch (error) {
    tasks?.dispose();
    await server?.stop(true);
    db.close();
    throw error;
  }
}

/** Starts the core and stops it cleanly on SIGINT or SIGTERM. */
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
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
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
