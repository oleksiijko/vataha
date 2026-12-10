import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PublicConnection } from "@shared/contracts";
import { getConnection } from "../db/rows";
import { type Kit, openKit, type Served, serve } from "../rooms/test-kit";
import { type Connections, connectionRoutes, createConnections } from "./connections";

let kit: Kit;
let connections: Connections;
let served: Served;
const SECRETS = ["env-secret-1", "header-secret-2", "url-pass-3", "query-secret-4", "user-5"];

beforeEach(() => {
  kit = openKit();
  connections = createConnections(kit.db);
  served = serve(kit.bus, connectionRoutes({ connections }));
});

afterEach(async () => {
  await served.stop();
  kit.close();
});

const call = (method: string, path: string, body?: unknown) =>
  served.api(path, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

test("connections are stored with their secrets and never answered or logged with them", async () => {
  const bodies: string[] = [];
  const logged: string[] = [];
  const keep = { log: console.log, warn: console.warn, error: console.error };
  for (const level of ["log", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => logged.push(args.map(String).join(" "));
  }
  const record = async (response: Response) => {
    const text = await response.text();
    bodies.push(text);
    return { status: response.status, body: JSON.parse(text) as unknown };
  };

  try {
    const stdio = await record(
      await call("POST", "/api/connections", {
        name: "Files",
        transport: "stdio",
        config: { command: "npx", args: ["files-server"], env: { TOKEN: "env-secret-1" } },
      }),
    );
    expect(stdio.status).toBe(201);
    const files = stdio.body as PublicConnection;
    expect(files).toMatchObject({
      name: "Files",
      enabled: true,
      transport: "stdio",
      config: { command: "npx", args: ["files-server"], envKeys: ["TOKEN"] },
    });

    const http = await record(
      await call("POST", "/api/connections", {
        name: "Tracker",
        transport: "http",
        config: {
          url: "https://user-5:url-pass-3@mcp.example.com/v1?key=query-secret-4&key=again",
          headers: { Authorization: "Bearer header-secret-2" },
        },
      }),
    );
    const tracker = http.body as PublicConnection;
    expect(tracker.config).toEqual({
      url: "https://***:***@mcp.example.com/v1?key=***&key=***",
      headerNames: ["Authorization"],
    });

    await record(await call("GET", "/api/connections"));
    await record(await call("PATCH", `/api/connections/${tracker.id}`, { enabled: false }));
    const clash = await record(
      await call("PATCH", `/api/connections/${files.id}`, { name: "tracker" }),
    );
    expect(clash.status).toBe(409);
    const wrongShape = await record(
      await call("PATCH", `/api/connections/${tracker.id}`, {
        config: { command: "x", args: [], env: { X: "env-secret-1" } },
      }),
    );
    expect(wrongShape.status).toBe(400);
    const replaced = await record(
      await call("PATCH", `/api/connections/${files.id}`, {
        config: { command: "uvx", args: [], env: { TOKEN: "env-secret-1", MORE: "x" } },
      }),
    );
    expect((replaced.body as PublicConnection).config).toEqual({
      command: "uvx",
      args: [],
      envKeys: ["TOKEN", "MORE"],
    });
    const invalid = await record(
      await call("POST", "/api/connections", {
        name: "Bad",
        transport: "http",
        config: { url: "ftp://query-secret-4", headers: {} },
      }),
    );
    expect(invalid.status).toBe(400);
  } finally {
    Object.assign(console, keep);
  }

  for (const secret of SECRETS) {
    for (const body of bodies) expect(body).not.toContain(secret);
    for (const line of logged) expect(line).not.toContain(secret);
  }
  // Stored whole, for the engines.
  const stored = connections.enabled();
  expect(stored).toHaveLength(1);
  expect(stored[0]?.config).toEqual({
    command: "uvx",
    args: [],
    env: { TOKEN: "env-secret-1", MORE: "x" },
  });
});

test("a connection can be disabled and deleted", async () => {
  const created = connections.create({
    name: "Files",
    transport: "stdio",
    enabled: true,
    config: { command: "npx", args: [], env: {} },
  });
  expect(connections.enabled()).toHaveLength(1);
  expect(connections.update(created.id, { enabled: false }).enabled).toBe(false);
  expect(connections.enabled()).toEqual([]);
  const removed = await call("DELETE", `/api/connections/${created.id}`);
  expect(removed.status).toBe(200);
  expect(getConnection(kit.db, created.id)).toBeNull();
  expect((await call("DELETE", `/api/connections/${created.id}`)).status).toBe(404);
  expect((await call("PATCH", "/api/connections/nope", { enabled: true })).status).toBe(404);
});
