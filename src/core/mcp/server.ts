// The built-in MCP server (docs/ARCHITECTURE.md, section 8): POST /mcp/:mcpKey, or POST /mcp
// with the key as a Bearer token; stateless, tools only. The key identifies the calling
// session, so no tool takes a "who am I" argument.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  type CallToolResult,
  CancelledNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type { Session, Task } from "@shared/contracts";
import { MCP_PROGRESS_INTERVAL_MS } from "@shared/limits";
import type { z } from "zod";
import type { Connections } from "../connections/connections";
import type { Db } from "../db/db";
import { getSessionByMcpKey, getSessionMcpKey, getTask } from "../db/rows";
import { VERSION } from "../http/meta";
import { HttpError, type RouteModule } from "../http/server";
import type { McpServerSpec } from "../sessions/types";
import { BUILTIN_SERVER_NAME, builtinMcpSpec } from "./builtin";

export { BUILTIN_SERVER_NAME } from "./builtin";

/** Which tools a session gets: task sessions are `crew`, the setup chat is `setup`. */
export type McpRole = "crew" | "setup";

export interface McpToolContext {
  session: Session;
  /** The session's task; null for the setup chat. */
  task: Task | null;
  /** Aborted when the engine gives up on the call. */
  signal: AbortSignal;
}

/** A failure the agent can act on; its message is returned to the agent as is. */
export class ToolError extends Error {}

export interface McpTool<S extends z.ZodType = z.ZodType> {
  name: string;
  /** Read by the agent: say what the tool does and when to use it. */
  description: string;
  /** A zod object schema from src/shared; the SDK validates the call's arguments with it. */
  input: S;
  /** Whether a session sees the tool; listed always when omitted. */
  listed?(ctx: Omit<McpToolContext, "signal">): boolean;
  /** Returns the text the agent gets back. Throw ToolError (or HttpError) for a failure it can act on. */
  run(input: z.output<S>, ctx: McpToolContext): Promise<string> | string;
}

/** Keeps the type of `run`'s input tied to the schema. */
export const defineTool = <S extends z.ZodType>(tool: McpTool<S>): McpTool<S> => tool;

/**
 * Where tools are added, per role. Each feature registers its own tools from its own
 * folder (`registry.add("crew", finishTool(deps))`) before the core starts serving.
 */
export interface McpToolRegistry {
  add(role: McpRole, tool: McpTool): void;
  toolsFor(role: McpRole, ctx: Omit<McpToolContext, "signal">): McpTool[];
}

export function createMcpToolRegistry(): McpToolRegistry {
  const tools: Record<McpRole, McpTool[]> = { crew: [], setup: [] };
  return {
    add(role, tool) {
      if (tools[role].some((t) => t.name === tool.name)) {
        throw new Error(`MCP tool "${tool.name}" is registered twice for role ${role}`);
      }
      tools[role].push(tool);
    },
    toolsFor(role, ctx) {
      return tools[role].filter((tool) => tool.listed?.(ctx) ?? true);
    },
  };
}

const textResult = (text: string, isError = false): CallToolResult => ({
  content: [{ type: "text", text }],
  ...(isError ? { isError: true } : {}),
});

async function runTool(tool: McpTool, args: unknown, ctx: McpToolContext): Promise<CallToolResult> {
  try {
    return textResult(await tool.run(args, ctx));
  } catch (error) {
    if (error instanceof ToolError || error instanceof HttpError) {
      return textResult(error.message, true);
    }
    console.error(`[mcp] tool ${tool.name} failed:`, error);
    return textResult(
      "The tool failed inside the app. Try once more; if it fails again, tell the user.",
      true,
    );
  }
}

const jsonRpcError = (status: number, code: number, message: string, headers = {}) =>
  Response.json({ jsonrpc: "2.0", error: { code, message }, id: null }, { status, headers });

// The same answer for a key that never existed and one whose task is gone or archived.
const unknownKey = () => jsonRpcError(404, -32001, "Not found");

/** The key a request to `/mcp` carries as its Bearer token. */
const bearerKey = (req: Request) =>
  /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";

/**
 * POST /mcp/:mcpKey and POST /mcp (key as a Bearer token), plus 405 for GET and DELETE (no
 * sessions, no server-sent stream).
 */
export function mcpRoutes(deps: {
  db: Db;
  registry: McpToolRegistry;
  /** How often a running call sends progress; MCP_PROGRESS_INTERVAL_MS unless a test says. */
  progressEveryMs?: number;
}): RouteModule {
  const progressEveryMs = deps.progressEveryMs ?? MCP_PROGRESS_INTERVAL_MS;
  // Each request gets its own server, so a client's notifications/cancelled arrives at a
  // server that never saw the call. Calls in flight are kept here, per session, by their
  // JSON-RPC id, so the cancellation can reach them.
  const inFlight = new Map<string, AbortController>();
  const callKey = (sessionId: string, requestId: string | number) =>
    `${sessionId}\u0000${typeof requestId}:${requestId}`;
  const notAllowed = () =>
    jsonRpcError(405, -32000, "Method not allowed. This server answers POST only.", {
      Allow: "POST",
    });
  const post = async (req: Request, key: string): Promise<Response> => {
    const session = getSessionByMcpKey(deps.db, key);
    if (!session) return unknownKey();
    const task = session.taskId ? getTask(deps.db, session.taskId) : null;
    if (session.kind === "task" && (task === null || task.archivedAt !== null)) {
      return unknownKey();
    }

    const role: McpRole = session.kind === "task" ? "crew" : "setup";
    const server = new McpServer({ name: BUILTIN_SERVER_NAME, version: VERSION });
    server.server.onerror = (error) => console.warn(`[mcp] ${error.message}`);
    server.server.setNotificationHandler(CancelledNotificationSchema, (notification) => {
      const { requestId } = notification.params;
      if (requestId !== undefined) inFlight.get(callKey(session.id, requestId))?.abort();
    });
    for (const tool of deps.registry.toolsFor(role, { session, task })) {
      server.registerTool(
        tool.name,
        { description: tool.description, inputSchema: tool.input },
        async (args: unknown, extra) => {
          // The engine gives up by cancelling the call or by dropping the connection.
          const own = new AbortController();
          const key = callKey(session.id, extra.requestId);
          inFlight.set(key, own);
          const signal = AbortSignal.any([own.signal, extra.signal, req.signal]);
          // Progress keeps a long call (ask_user) alive in an engine that gives up on a
          // silent one: Claude Code does after 5 minutes on HTTP. Only a client that asked
          // for progress gets it.
          const progressToken = extra._meta?.progressToken;
          let progress = 0;
          const beat =
            progressToken === undefined
              ? null
              : setInterval(() => {
                  progress += 1;
                  extra
                    .sendNotification({
                      method: "notifications/progress",
                      params: { progressToken, progress },
                    })
                    .catch((error: unknown) =>
                      console.warn(`[mcp] progress for ${tool.name} was not sent:`, error),
                    );
                }, progressEveryMs);
          try {
            return await runTool(tool, args, { session, task, signal });
          } finally {
            if (beat) clearInterval(beat);
            if (inFlight.get(key) === own) inFlight.delete(key);
          }
        },
      );
    }
    // Stateless: a fresh server per request. Answers stream as SSE, which carries a
    // keep-alive comment while a long call such as ask_user waits for the user.
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      server.close().catch((error: unknown) => console.warn("[mcp] could not close:", error));
    };
    req.signal.addEventListener("abort", close, { once: true });
    await server.connect(transport);
    const response = await transport.handleRequest(req);
    if (response.body === null) {
      close();
      return response;
    }
    // Closed once the answer is sent, or when the client goes away.
    const body = response.body.pipeThrough(new TransformStream({ flush: close }));
    return new Response(body, response);
  };
  return ["/mcp/:mcpKey", "/mcp"].flatMap((path) => [
    {
      method: "POST" as const,
      path,
      auth: "none" as const,
      // ask_user waits for the user, for as long as they take.
      waits: true,
      handler: ({ req, params }: { req: Request; params: Record<string, string> }) =>
        post(req, params.mcpKey ?? bearerKey(req)),
    },
    { method: "GET" as const, path, auth: "none" as const, handler: notAllowed },
    { method: "DELETE" as const, path, auth: "none" as const, handler: notAllowed },
  ]);
}

/** Server names engines accept: letters, digits, dashes and underscores. */
function serverName(name: string, taken: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "connection";
  let candidate = base;
  for (let n = 2; taken.has(candidate); n++) candidate = `${base}-${n}`;
  taken.add(candidate);
  return candidate;
}

/**
 * The MCP servers for an engine session: the built-in server (its URL carries the
 * session's key) followed by every enabled connection.
 */
export function createMcpServersFor(deps: {
  db: Db;
  /** The core's origin, e.g. http://127.0.0.1:4747; read when a session starts. */
  baseUrl: () => string;
  connections: Pick<Connections, "enabled">;
  /** Section 19: whether the session's agent gets the connection; every one when omitted. */
  allowed?: (connectionId: string, sessionId: string) => boolean;
}): (session: Session) => McpServerSpec[] {
  return (session) => {
    const key = getSessionMcpKey(deps.db, session.id);
    if (key === null) throw new Error(`Session ${session.id} has no MCP key`);
    const taken = new Set([BUILTIN_SERVER_NAME]);
    const builtin = builtinMcpSpec(deps.baseUrl(), key);
    // The setup chat gets only its own tools; the user's connections are for task work.
    if (session.kind !== "task") return [builtin];
    const allowed = deps.allowed ?? (() => true);
    const external = deps.connections
      .enabled()
      .filter((c) => allowed(c.id, session.id))
      .map((c): McpServerSpec => {
        const name = serverName(c.name, taken);
        return c.transport === "stdio"
          ? { name, transport: "stdio", ...c.config }
          : { name, transport: "http", ...c.config };
      });
    return [builtin, ...external];
  };
}
