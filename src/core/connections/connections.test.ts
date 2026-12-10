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
    // Everything after the origin can carry a secret; the URL is write-only.
    expect(tracker.config).toEqual({
      url: "https://mcp.example.com/…",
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
  expect(removed.status).toBe(204);
  expect(getConnection(kit.db, created.id)).toBeNull();
  expect((await call("DELETE", `/api/connections/${created.id}`)).status).toBe(404);
  expect((await call("PATCH", "/api/connections/nope", { enabled: true })).status).toBe(404);
});

test("a URL is answered as its origin only, whatever carries the secret", () => {
  const url = (raw: string) => {
    const created = connections.create({
      name: `c${Math.random()}`,
      transport: "http",
      config: { url: raw, headers: {} },
      enabled: true,
    });
    return created.transport === "http" ? created.config.url : "";
  };
  expect(url("https://mcp.example.com/sse?sk_live_BARE")).toBe("https://mcp.example.com/…");
  expect(url("https://mcp.example.com/u/PATHSECRET/sse")).toBe("https://mcp.example.com/…");
  expect(url("https://mcp.example.com/#frag")).toBe("https://mcp.example.com/…");
  expect(url("http://127.0.0.1:9000")).toBe("http://127.0.0.1:9000/");
});

test("PATCH merges a config: omitted parts are kept, a null value removes a key", async () => {
  const http = connections.create({
    name: "Tracker",
    transport: "http",
    config: { url: "https://old.example.com/mcp", headers: { Authorization: "Bearer keep-me" } },
    enabled: true,
  });
  const stdio = connections.create({
    name: "Files",
    transport: "stdio",
    config: { command: "npx", args: ["files"], env: { TOKEN: "t1", OLD: "x" } },
    enabled: true,
  });
  const stored = (id: string) => getConnection(kit.db, id)?.config;

  expect(
    (
      await call("PATCH", `/api/connections/${http.id}`, {
        config: { url: "https://new.example.com/mcp" },
      })
    ).status,
  ).toBe(200);
  expect(stored(http.id)).toEqual({
    url: "https://new.example.com/mcp",
    headers: { Authorization: "Bearer keep-me" },
  });
  await call("PATCH", `/api/connections/${http.id}`, {
    config: { headers: { "X-Team": "core", Authorization: null } },
  });
  expect(stored(http.id)).toEqual({
    url: "https://new.example.com/mcp",
    headers: { "X-Team": "core" },
  });

  await call("PATCH", `/api/connections/${stdio.id}`, { config: { env: { OLD: null, NEW: "n" } } });
  expect(stored(stdio.id)).toEqual({
    command: "npx",
    args: ["files"],
    env: { TOKEN: "t1", NEW: "n" },
  });
  await call("PATCH", `/api/connections/${stdio.id}`, { config: { args: [] } });
  expect(stored(stdio.id)).toEqual({ command: "npx", args: [], env: { TOKEN: "t1", NEW: "n" } });

  // A field of the other transport is refused, and nothing changes.
  expect(
    (await call("PATCH", `/api/connections/${stdio.id}`, { config: { headers: { A: "b" } } }))
      .status,
  ).toBe(400);
  expect(
    (await call("PATCH", `/api/connections/${http.id}`, { config: { command: "evil" } })).status,
  ).toBe(400);
  expect(stored(http.id)).toEqual({
    url: "https://new.example.com/mcp",
    headers: { "X-Team": "core" },
  });
});
