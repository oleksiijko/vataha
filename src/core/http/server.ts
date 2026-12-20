import { existsSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import type { BunRequest, Server } from "bun";
import type { z } from "zod";
import { isInside } from "../platform/paths";
import { ownsLoopbackClient } from "../platform/socket-owner";
import { allowedFor, checkOrigin, hasValidToken } from "./auth";
import type { SocketData, WsHub } from "./ws";

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface RouteContext {
  req: Request;
  /** Path parameters, e.g. `{ id }` for "/api/tasks/:id". */
  params: Record<string, string>;
  url: URL;
}

export interface Route {
  method: Method;
  /** A Bun route pattern under /api or /mcp, e.g. "/api/tasks/:id". */
  path: string;
  /** Lifecycle routes require the CLI credential. Health and key-protected MCP use "none". */
  auth?: "token" | "cli" | "none";
  /**
   * The answer may legitimately take longer than the idle timeout (an MCP tool call that
   * waits for the user, a stop that waits for a process): the request never times out.
   */
  waits?: true;
  handler: (ctx: RouteContext) => Response | Promise<Response>;
}

/**
 * The routes of one feature area. Each area exports a function that takes its
 * dependencies and returns its routes; `main.ts` spreads them into one list.
 */
export type RouteModule = readonly Route[];

/** Throw from a handler to answer `{ error: message }` with this status. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** More fields for the error body, next to `error`. */
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const json = (data: unknown, status = 200) => Response.json(data, { status });

const errorResponse = (status: number, error: string, details: Record<string, unknown> = {}) =>
  json({ ...details, error }, status);

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => (issue.path.length > 0 ? `${issue.path.join(".")}: ` : "") + issue.message)
    .join("; ");
}

/** Parses the JSON body with a schema; answers 400 with the reason when it does not fit. */
export async function readBody<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S>> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new HttpError(400, "The request body must be JSON");
  }
  const result = schema.safeParse(body);
  if (!result.success) throw new HttpError(400, describeIssues(result.error));
  return result.data;
}

/** Parses the query string with a schema (values arrive as strings; use z.coerce). */
export function readQuery<S extends z.ZodType>(url: URL, schema: S): z.infer<S> {
  const result = schema.safeParse(Object.fromEntries(url.searchParams));
  if (!result.success) throw new HttpError(400, describeIssues(result.error));
  return result.data;
}

const MAX_BODY_BYTES = 8 * 1024 * 1024;

// Applied to the UI's HTML; the app needs nothing outside its own origin.
const UI_HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export interface ServerOptions {
  /** 0 picks a free port. */
  port: number;
  token: string;
  browserToken?: string;
  routes: readonly Route[];
  hub: WsHub;
  /** Folder of the built UI to serve, or null when Vite serves it (development). */
  uiDir: string | null;
  /** Origin of the Vite dev server, allowed to call the core in development. */
  devUiOrigin: string | null;
  /** Seconds a connection may stay silent; Bun's default (10) when omitted. */
  idleTimeoutSeconds?: number;
}

/** Starts the HTTP server on 127.0.0.1. Throws when the port is taken. */
export function startServer(options: ServerOptions): Server<SocketData> {
  let allowed = allowedFor(options.port, options.devUiOrigin);
  const guard = (req: Request): Response | null => {
    const problem = checkOrigin(req, allowed);
    return problem ? errorResponse(403, problem) : null;
  };

  const table: Record<
    string,
    Partial<Record<Method, (req: BunRequest, srv: Server<SocketData>) => Promise<Response>>>
  > = {};
  for (const route of options.routes) {
    if (!/^\/(api|mcp)(\/|$)/.test(route.path)) {
      throw new Error(`Route ${route.path} must live under /api or /mcp`);
    }
    const methods = table[route.path] ?? {};
    if (methods[route.method])
      throw new Error(`Route ${route.method} ${route.path} is registered twice`);
    methods[route.method] = async (req, srv) => {
      if (route.waits) srv.timeout(req, 0);
      const blocked = guard(req);
      if (blocked) return blocked;
      const browserToken = route.auth === "cli" ? undefined : options.browserToken;
      if (route.auth !== "none" && !hasValidToken(req, options.token, browserToken)) {
        return errorResponse(401, "Missing or wrong token. Reload Vataha or run vataha open.");
      }
      try {
        return await route.handler({ req, params: req.params, url: new URL(req.url) });
      } catch (error) {
        if (error instanceof HttpError) {
          return errorResponse(error.status, error.message, error.details);
        }
        console.error(`[http] ${route.method} ${route.path} failed:`, error);
        return errorResponse(
          500,
          "Something went wrong in the core. Its terminal output has the details.",
        );
      }
    };
    table[route.path] = methods;
  }

  let server: Server<SocketData>;
  try {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: options.port,
      maxRequestBodySize: MAX_BODY_BYTES,
      ...(options.idleTimeoutSeconds === undefined
        ? {}
        : { idleTimeout: options.idleTimeoutSeconds }),
      routes: table,
      websocket: options.hub.websocket,
      fetch(req, srv) {
        const blocked = guard(req);
        if (blocked) return blocked;
        const url = new URL(req.url);
        if (url.pathname === "/ws") {
          if (options.hub.upgrade(req, srv)) return undefined;
          return errorResponse(400, "Expected a WebSocket upgrade");
        }
        if (
          url.pathname === "/api/browser-session" &&
          req.method === "POST" &&
          options.browserToken
        ) {
          return browserSession(req, srv, options.browserToken, options.devUiOrigin);
        }
        if (/^\/(api|mcp)(\/|$)/.test(url.pathname)) {
          // Never the path: a mistyped method on /mcp/:mcpKey would reflect the secret key.
          return errorResponse(404, "No such route");
        }
        return serveUi(options.uiDir, url.pathname);
      },
    });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EADDRINUSE") {
      throw new Error(`Port ${options.port} is in use. Stop the other process or set VATAHA_PORT.`);
    }
    throw error;
  }
  options.hub.attach(server);
  // With port 0 the real port is known only now.
  allowed = allowedFor(server.port ?? options.port, options.devUiOrigin);
  return server;
}

/** Called only after the Host/Origin allowlist. Never send the on-disk CLI token. */
async function browserSession(
  req: Request,
  srv: Server<SocketData>,
  token: string,
  devUiOrigin: string | null,
): Promise<Response> {
  const peer = srv.requestIP(req);
  const origin = req.headers.get("origin");
  const devClient = req.headers.get("x-vataha-dev-client-port");
  if (
    origin !== `http://${req.headers.get("host")}` ||
    (devUiOrigin ? origin !== devUiOrigin : devClient !== null) ||
    req.headers.get("sec-fetch-site") !== "same-origin" ||
    req.headers.get("content-type") !== "application/json" ||
    peer?.address !== "127.0.0.1" ||
    !srv.port
  ) {
    return errorResponse(403, "Open Vataha in a local browser tab.");
  }
  try {
    if (devUiOrigin) {
      const port = Number(devClient);
      if (
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535 ||
        !(await ownsLoopbackClient(port, Number(new URL(devUiOrigin).port)))
      ) {
        return errorResponse(403, "Open the local Vataha development URL.");
      }
    }
    if (!(await ownsLoopbackClient(peer.port, srv.port))) {
      return errorResponse(403, "Cannot verify the local browser. Run vataha open.");
    }
  } catch {
    return errorResponse(503, "Local browser verification failed. Run vataha open.");
  }
  return Response.json(
    { token },
    {
      headers: {
        "Cache-Control": "no-store",
        "Cross-Origin-Resource-Policy": "same-origin",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

/** Serves the built UI: files as they are, any other path the single-page app's index. */
async function serveUi(uiDir: string | null, pathname: string): Promise<Response> {
  if (uiDir === null) return new Response("Not found", { status: 404 });
  const index = resolve(uiDir, "index.html");
  if (!existsSync(index)) {
    return new Response("The UI is not built yet. Run `bun run build`, then reload.", {
      status: 503,
    });
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return new Response("Bad path", { status: 400 });
  }
  const file = resolve(uiDir, `.${decoded}`);
  const inside = isInside(file, resolve(uiDir));
  if (inside && file !== index && existsSync(file) && statSync(file).isFile()) {
    const immutable = file.includes(`${sep}assets${sep}`);
    return new Response(Bun.file(file), {
      headers: {
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      },
    });
  }
  // A missing asset is a 404; only page paths fall back to the app.
  if (file !== index && extname(decoded) !== "") return new Response("Not found", { status: 404 });
  return new Response(Bun.file(index), {
    headers: {
      ...UI_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}
