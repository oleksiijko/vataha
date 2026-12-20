import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { browserSessionSchema, healthSchema, stateSchema } from "@shared/contracts";
import { z } from "zod";
import pkg from "../../../package.json" with { type: "json" };
import { createBus } from "../bus";
import { EMPTY_BUN_CONFIG } from "../platform/bun-child";
import * as socketOwner from "../platform/socket-owner";
import { makeTempDir, startTestCore, type TestCore } from "../testing";
import { HttpError, json, type Route, readBody, startServer } from "./server";
import { createWsHub } from "./ws";

describe("core API", () => {
  let core: TestCore;
  beforeAll(async () => {
    core = await startTestCore();
  });
  afterAll(() => core.dispose());

  test("GET /api/health needs no token", async () => {
    const res = await fetch(`${core.url}/api/health`);
    expect(res.status).toBe(200);
    expect(healthSchema.parse(await res.json())).toEqual({ name: "vataha", version: pkg.version });
  });

  test("GET /api/state is empty on a fresh database, apart from the built-in engines", async () => {
    const res = await core.api("/api/state");
    expect(res.status).toBe(200);
    // The data folder is reported here, behind the token, and never by /api/health.
    expect(stateSchema.parse(await res.json())).toEqual({
      dataDir: core.config.dataDir,
      projects: [],
      agents: [],
      tasks: [],
      rooms: [],
      flows: [],
      engines: [expect.objectContaining({ id: "fake", builtin: true })],
      assemblies: [],
    });
  });

  test("start-up writes the empty config every Bun child reads instead of its folder's", () => {
    expect(readFileSync(join(core.config.dataDir, EMPTY_BUN_CONFIG), "utf8")).toBe("");
  });

  test("GET /api/state refuses a missing or wrong token", async () => {
    const missing = await fetch(`${core.url}/api/state`);
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({ error: expect.stringContaining("token") });
    const wrong = await fetch(`${core.url}/api/state`, {
      headers: { Authorization: `Bearer ${"0".repeat(64)}` },
    });
    expect(wrong.status).toBe(401);
  });

  test("a core without a UI does not issue browser credentials", async () => {
    const res = await fetch(`${core.url}/api/browser-session`, {
      method: "POST",
      headers: {
        Origin: core.url,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
      },
    });
    expect(res.status).toBe(404);
  });

  test("requests from another origin or host name are refused", async () => {
    const foreign = await core.api("/api/state", { headers: { Origin: "https://evil.example" } });
    expect(foreign.status).toBe(403);
    const rebound = await core.api("/api/state", { headers: { Host: "evil.example" } });
    expect(rebound.status).toBe(403);
    const localhost = await fetch(`http://localhost:${core.port}/api/health`);
    expect(localhost.status).toBe(200);
  });

  test("unknown /api and /mcp paths answer JSON 404, never the UI, and never echo the path", async () => {
    const key = "k".repeat(32);
    for (const [method, path] of [
      ["GET", "/api/nope"],
      ["GET", `/mcp/${key}/extra`],
      ["PUT", `/mcp/${key}`],
    ] as const) {
      const res = await core.api(path, { method });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body).toEqual({ error: expect.any(String) });
      // An MCP key is a secret; a mistyped method must not reflect it into a log or page.
      expect(body.error).not.toContain(path);
    }
  });
});

describe("route helpers", () => {
  const token = "c".repeat(64);
  const echo = z.object({ name: z.string().min(1) });
  const routes: Route[] = [
    {
      method: "POST",
      path: "/api/echo",
      handler: async ({ req }) => json(await readBody(req, echo), 201),
    },
    {
      method: "GET",
      path: "/api/things/:id",
      handler: ({ params }) => {
        if (params.id === "missing") throw new HttpError(404, "No such thing");
        if (params.id === "crash") throw new Error("internal detail");
        return json({ id: params.id });
      },
    },
  ];
  const server = startServer({
    port: 0,
    token,
    routes,
    hub: createWsHub({ bus: createBus(), token }),
    uiDir: null,
    devUiOrigin: null,
  });
  afterAll(() => server.stop(true));
  const call = (path: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...init.headers },
    });

  test("bodies are validated with the route's schema", async () => {
    const ok = await call("/api/echo", { method: "POST", body: JSON.stringify({ name: "x" }) });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toEqual({ name: "x" });

    const invalid = await call("/api/echo", { method: "POST", body: JSON.stringify({ name: "" }) });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: expect.stringContaining("name") });

    const notJson = await call("/api/echo", { method: "POST", body: "{" });
    expect(notJson.status).toBe(400);
  });

  test("path params, HttpError and unexpected errors", async () => {
    expect(await (await call("/api/things/abc")).json()).toEqual({ id: "abc" });
    const missing = await call("/api/things/missing");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "No such thing" });
    const logged = spyOn(console, "error").mockImplementation(() => {});
    const crash = await call("/api/things/crash");
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
    expect(crash.status).toBe(500);
    expect(JSON.stringify(await crash.json())).not.toContain("internal detail");
  });

  test("a route registered twice, or outside /api and /mcp, is refused", () => {
    const hub = createWsHub({ bus: createBus(), token });
    const base = { port: 0, token, hub, uiDir: null, devUiOrigin: null };
    const route = routes[0] as Route;
    expect(() => startServer({ ...base, routes: [route, route] })).toThrow(/registered twice/);
    expect(() => startServer({ ...base, routes: [{ ...route, path: "/echo" }] })).toThrow(
      /must live under/,
    );
  });

  test("a taken port gives a readable error", () => {
    const hub = createWsHub({ bus: createBus(), token });
    expect(() =>
      startServer({
        port: server.port ?? 0,
        token,
        routes: [],
        hub,
        uiDir: null,
        devUiOrigin: null,
      }),
    ).toThrow(/Port \d+ is in use/);
  });
});

describe("idle timeout", () => {
  // The server's idle timeout is 1 s here instead of Bun's default 10 s; Bun checks it
  // every 4 s, so a route that waits 5.5 s is past it.
  const token = "c".repeat(64);
  const slow = async () => {
    await Bun.sleep(5_500);
    return json({ ok: true });
  };
  const server = startServer({
    port: 0,
    token,
    routes: [
      { method: "POST", path: "/api/slow", handler: slow },
      { method: "POST", path: "/mcp/:key", auth: "none", waits: true, handler: slow },
    ],
    hub: createWsHub({ bus: createBus(), token }),
    uiDir: null,
    devUiOrigin: null,
    idleTimeoutSeconds: 1,
  });
  afterAll(() => server.stop(true));
  const post = (path: string) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });

  test("a route that waits is never cut, however long it takes", async () => {
    const res = await post("/mcp/some-key");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  }, 20_000);

  test("other routes keep the idle timeout", async () => {
    expect(
      await post("/api/slow").then(
        () => "answered",
        () => "cut",
      ),
    ).toBe("cut");
  });
});

describe("built UI", () => {
  const uiDir = makeTempDir();
  const outside = makeTempDir();
  let core: TestCore;
  beforeAll(async () => {
    mkdirSync(join(uiDir, "assets"));
    writeFileSync(join(uiDir, "index.html"), "<!doctype html><title>Vataha</title>");
    writeFileSync(join(uiDir, "assets", "app.js"), "console.log(1)");
    writeFileSync(join(outside, "secret.txt"), "secret");
    core = await startTestCore(
      { uiDir },
      {
        runtime: {
          instanceId: crypto.randomUUID(),
          shutdown: () => {
            throw new Error("Unexpected stop");
          },
        },
      },
    );
  });
  afterAll(async () => {
    await core.dispose();
    rmSync(uiDir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  const get = (path: string) => fetch(`${core.url}${path}`);

  const session = (headers: Record<string, string>) =>
    fetch(`${core.url}/api/browser-session`, { method: "POST", headers });
  const browserHeaders = () => ({
    Origin: core.url,
    "Sec-Fetch-Site": "same-origin",
    "Content-Type": "application/json",
  });

  test("a direct visit gets a temporary UI credential without exposing the install token", async () => {
    expect(new URL(core.uiUrl).hash.length).toBe(0);
    const res = await session(browserHeaders());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = browserSessionSchema.parse(await res.json());
    expect(body.token === core.token).toBe(false);
    const headers = { Authorization: `Bearer ${body.token}` };
    expect((await fetch(`${core.url}/api/state`, { headers })).status).toBe(200);
    expect((await core.api("/api/runtime")).status).toBe(200);
    expect((await fetch(`${core.url}/api/runtime`, { headers })).status).toBe(401);
    expect((await fetch(`${core.url}/api/runtime/stop`, { method: "POST", headers })).status).toBe(
      401,
    );
    expect((await get("/api/state")).status).toBe(401);
  });

  test("only a same-origin request from the UI can start a browser session", async () => {
    const headers = browserHeaders();
    for (const attempt of [
      {},
      { ...headers, Origin: "null" },
      { ...headers, Origin: "https://example.org" },
      { ...headers, Origin: `http://localhost:${core.port}` },
      { ...headers, Host: "example.org" },
      { ...headers, "Sec-Fetch-Site": "cross-site" },
      { ...headers, "Sec-Fetch-Site": "same-site" },
      { ...headers, "Content-Type": "text/plain" },
      { ...headers, "X-Vataha-Dev-Client-Port": "5174" },
    ]) {
      expect((await session(attempt)).status).toBe(403);
    }
    expect((await get("/api/browser-session")).status).toBe(404);
  });

  test("another OS user or a failed owner lookup cannot get the browser key", async () => {
    const lookup = spyOn(socketOwner, "ownsLoopbackClient");
    try {
      lookup.mockResolvedValueOnce(false);
      expect((await session(browserHeaders())).status).toBe(403);
      lookup.mockRejectedValueOnce(new Error("Process lookup unavailable"));
      expect((await session(browserHeaders())).status).toBe(503);
    } finally {
      lookup.mockRestore();
    }
  });

  test("page paths get the app's index with a strict CSP", async () => {
    for (const path of ["/", "/tasks/abc", "/index.html"]) {
      const res = await get(path);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("<title>Vataha</title>");
      expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
    }
  });

  test("files are served as they are; missing files are 404", async () => {
    const asset = await get("/assets/app.js");
    expect(await asset.text()).toBe("console.log(1)");
    expect(asset.headers.get("cache-control")).toContain("immutable");
    expect((await get("/assets/missing.js")).status).toBe(404);
  });

  test("paths cannot leave the UI folder", async () => {
    // An encoded slash survives URL normalisation and reaches the server as "../".
    const res = await get(`/..%2F${basename(outside)}%2Fsecret.txt`);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toBe("secret");
  });

  test("a link in the UI folder to a file outside it is not served", async () => {
    // Windows needs a privilege for a file symlink; the folder check is the same there.
    if (process.platform === "win32") return;
    symlinkSync(join(outside, "secret.txt"), join(uiDir, "assets", "leak.js"));
    const res = await get("/assets/leak.js");
    expect(res.status).toBe(404);
    expect(await res.text()).not.toBe("secret");
  });

  test("an unbuilt UI says how to build it", async () => {
    const empty = await startTestCore({ uiDir: join(uiDir, "nothing-here") });
    try {
      const res = await fetch(`${empty.url}/`);
      expect(res.status).toBe(503);
      expect(await res.text()).toContain("bun run build");
    } finally {
      await empty.dispose();
    }
  });
});
