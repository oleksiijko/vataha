import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  agentSchema,
  type BusEventFrame,
  type EngineDefinition,
  type EngineStatus,
  engineSchema,
  projectSchema,
  taskSchema,
} from "@shared/contracts";
import { ENGINE_DETECT_CACHE_MS } from "@shared/limits";
import { createBus } from "../bus";
import { type Db, openDatabase } from "../db/db";
import { makeTempDir, startTestCore, type TestCore } from "../testing";
import { AcpSession } from "./acp-session";
import { execReadiness } from "./catalog";
import { detectEngine } from "./detect";
import { openEngineSession } from "./engine-session";
import { type BuiltinEngine, builtinEngines, createEngineRegistry, fakeEngine } from "./registry";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDb(): Db {
  const dir = makeTempDir();
  const db = openDatabase(dir);
  cleanups.push(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

const definition = (id: string, requires: string): EngineDefinition => ({
  id,
  label: id,
  launch: { command: requires, args: [] },
  exec: null,
  drivers: ["acp"],
  requires,
  installHint: "install it",
  builtin: true,
});

describe("detectEngine", () => {
  test("reports a binary that is not on PATH", async () => {
    const status = await detectEngine(definition("x", "vataha-no-such-binary"), ["--version"]);
    expect(status).toMatchObject({ installed: false, version: null });
    expect(status.problem).toContain("vataha-no-such-binary");
  });

  test("reads the first line of the version output", async () => {
    const status = await detectEngine(definition("bun", process.execPath), ["--version"], {
      driver: "exec",
    });
    expect(status).toMatchObject({ installed: true, version: Bun.version, problem: null });
  });

  test("reports a version command that fails", async () => {
    const status = await detectEngine(definition("fails", process.execPath), [
      "-e",
      "process.exit(1)",
    ]);
    expect(status.installed).toBe(false);
    expect(status.problem).toContain("exited with code 1");
  });

  test("Claude sign-in checks use the account environment and keep unknown responses distinct", async () => {
    const dir = makeTempDir();
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const account = {
      ...definition("account-claude", process.execPath),
      account: { engineId: "claude-code", name: "Test", directory: dir, command: null },
      launch: { command: process.execPath, args: [], env: { CLAUDE_CONFIG_DIR: dir } },
    };
    for (const [auth, loggedIn] of [
      [{ code: 0, out: '{"authMethod":"claude.ai","email":"fixture"}' }, true],
      [{ code: 1, out: '{"authMethod":"none"}' }, false],
      [{ code: 1, out: '{"authMethod":"claude.ai"}' }, null],
      [{ code: 0, out: "Old CLI help" }, null],
      [null, null],
    ] as const) {
      const status = await detectEngine(account, ["--version"], {
        driver: "exec",
        runAuthStatus: async (argv, env) => {
          expect(argv.slice(1)).toEqual(["auth", "status"]);
          expect(env.CLAUDE_CONFIG_DIR).toBe(dir);
          return auth;
        },
      });
      expect(status.loggedIn).toBe(loggedIn);
      expect(status.notice).toEqual(
        loggedIn === null ? expect.stringContaining("could not be checked") : null,
      );
      expect(JSON.stringify(status)).not.toContain("fixture");
    }
  });

  test("gives up on a version command that hangs", async () => {
    const started = Date.now();
    const status = await detectEngine(
      definition("hangs", process.execPath),
      ["-e", "setTimeout(() => {}, 30000)"],
      { timeoutMs: 200 },
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(status.problem).toContain("did not answer");
  });
});

describe("engine registry", () => {
  function counting(status: Partial<EngineStatus> = {}) {
    const calls: string[] = [];
    const detect: typeof detectEngine = async (def, _args, options) => {
      calls.push(def.id);
      return {
        installed: true,
        version: "1.0",
        problem: null,
        loggedIn: null,
        notice: null,
        checkedAt: options?.now?.() ?? 0,
        ...status,
      };
    };
    return { calls, detect };
  }

  const builtin = (id: string): BuiltinEngine => ({
    definition: definition(id, id),
    versionArgs: ["--version"],
    experimental: false,
  });

  test("answers from the cache and refreshes stale results in the background", async () => {
    let clock = 1_000;
    const { calls, detect } = counting();
    const bus = createBus();
    const events: BusEventFrame[] = [];
    bus.onAny((frame) => events.push(frame));
    const registry = createEngineRegistry({
      db: tempDb(),
      bus,
      builtins: [builtin("one")],
      detect,
      now: () => clock,
    });
    cleanups.push(() => registry.dispose());

    expect(registry.list()[0]?.status).toBeNull();
    registry.list(); // the first detection is still running: no second one
    await Bun.sleep(5);
    expect(calls).toEqual(["one"]);
    expect(registry.list()[0]?.status?.version).toBe("1.0");
    expect(events.filter((e) => e.t === "engine.updated")).toHaveLength(1);

    clock += ENGINE_DETECT_CACHE_MS - 1;
    registry.list();
    await Bun.sleep(5);
    expect(calls).toHaveLength(1);

    clock += 1;
    registry.list();
    await Bun.sleep(5);
    expect(calls).toHaveLength(2);
    // Same result: no event.
    expect(events.filter((e) => e.t === "engine.updated")).toHaveLength(1);

    await registry.refresh("one");
    expect(calls).toHaveLength(3);
    expect(registry.refresh("nope")).rejects.toThrow("Unknown engine");
  });

  test("stores custom engines and the choices engines report", async () => {
    const { detect } = counting();
    const db = tempDb();
    const bus = createBus();
    const removed: string[] = [];
    bus.on("engine.removed", ({ engineId }) => removed.push(engineId));
    const registry = createEngineRegistry({ db, bus, builtins: [builtin("one")], detect });
    cleanups.push(() => registry.dispose());

    const custom = registry.addCustom({
      id: "mine",
      label: "Mine",
      command: "my-agent",
      args: ["--acp"],
      env: { A: "1" },
    });
    expect(custom).toMatchObject({ id: "mine", builtin: false, launch: { args: ["--acp"] } });
    expect(() =>
      registry.addCustom({ id: "one", label: "x", command: "x", args: [], env: {} }),
    ).toThrow("already exists");
    expect(() =>
      registry.addCustom({ id: "fake", label: "x", command: "x", args: [], env: {} }),
    ).toThrow("already exists");

    registry.rememberChoices("mine", {
      models: [{ id: "m", name: "M", description: null }],
      modes: [],
    });
    // A new registry over the same database sees both.
    const again = createEngineRegistry({ db, bus, builtins: [builtin("one")], detect });
    cleanups.push(() => again.dispose());
    expect(again.get("mine")?.models).toEqual([{ id: "m", name: "M", description: null }]);

    expect(() => again.removeCustom("one", 1)).toThrow("built-in");
    expect(() => again.removeCustom("other", 1)).toThrow("No custom engine");
    again.removeCustom("mine", 1);
    expect(again.get("mine")).toBeNull();
    expect(removed).toEqual(["mine"]);
  });

  test("lists the fake engine only when VATAHA_FAKE_ENGINE=1", () => {
    expect(builtinEngines({}).map((e) => e.definition.id)).toEqual([
      "claude-code",
      "codex",
      "gemini",
      "cursor",
      "antigravity",
      "grok-build",
    ]);
    const ids = builtinEngines({ VATAHA_FAKE_ENGINE: "1" }).map((e) => e.definition.id);
    expect(ids).toEqual([
      "fake",
      "fake-codex",
      "fake-gemini",
      "fake-cursor",
      "fake-antigravity",
      "fake-two-drivers",
    ]);
    // The fake engine with both drivers, so specs never switch a real engine's driver.
    const two = builtinEngines({ VATAHA_FAKE_ENGINE: "1" }).find(
      (e) => e.definition.id === "fake-two-drivers",
    );
    expect(two?.definition.drivers).toEqual(["exec", "acp"]);
    expect(builtinEngines({}).some((e) => e.definition.id === "fake-two-drivers")).toBe(false);
    expect(builtinEngines({}).find((e) => e.definition.id === "grok-build")?.experimental).toBe(
      true,
    );
  });

  test("detects the fake engine for real", async () => {
    const registry = createEngineRegistry({
      db: tempDb(),
      bus: createBus(),
      builtins: [fakeEngine()],
    });
    cleanups.push(() => registry.dispose());
    const [engine] = await registry.refresh("fake");
    expect(engine?.status).toMatchObject({ installed: true, problem: null });
  });

  test("Claude task sessions keep their tools but only load MCP servers supplied by Vataha", async () => {
    const registry = createEngineRegistry({
      db: tempDb(),
      bus: createBus(),
      builtins: builtinEngines({}),
      detect: counting().detect,
    });
    cleanups.push(() => registry.dispose());
    const engine = registry.get("claude-code");
    if (!engine) throw new Error("missing Claude Code");
    const open = spyOn(AcpSession, "open").mockRejectedValue(new Error("launch captured"));
    try {
      const server = { name: "docs", transport: "http" as const, url: "http://127.0.0.1:1" };
      for (const resumeId of [null, "existing-session"]) {
        await expect(
          openEngineSession(engine, {
            cwd: import.meta.dir,
            mcpServers: [server],
            resumeId,
            model: null,
            mode: null,
            autonomy: "ask",
            bunArgs: () => [],
            handlers: {
              onEvent: mock(),
              onSessionId: mock(),
              onExit: mock(),
              onPermission: async () => null,
            },
          }),
        ).rejects.toThrow("launch captured");
        const call = open.mock.calls.at(-1)?.[0];
        expect(call?.meta).toEqual({ claudeCode: { options: { strictMcpConfig: true } } });
        expect(call?.mcpServers).toEqual([server]);
      }
      expect(engine.toolsOff).toEqual({
        claudeCode: { options: { strictMcpConfig: true, tools: [] } },
      });
    } finally {
      open.mockRestore();
    }
  });

  test("defaults codex, gemini and cursor to the command line; Antigravity stays on ACP", () => {
    const registry = createEngineRegistry({
      db: tempDb(),
      bus: createBus(),
      builtins: builtinEngines({}),
      detect: counting().detect,
      readiness: async (_def, status) => ({ status, discovered: [] }),
    });
    cleanups.push(() => registry.dispose());
    const drivers = Object.fromEntries(registry.list().map((e) => [e.id, e.driver]));
    expect(drivers).toEqual({
      "claude-code": "acp",
      codex: "exec",
      gemini: "exec",
      cursor: "exec",
      antigravity: "acp",
      "grok-build": "acp",
    });
    expect(registry.get("codex")).toMatchObject({ followsRules: false, mcp: true });
    expect(registry.get("antigravity")).toMatchObject({ followsRules: true, mcp: true });
    // Project rules reach an engine only through its permission requests: the driver decides.
    expect(registry.get("codex")?.followsRules).toBe(false);
    expect(registry.get("codex", "acp")?.followsRules).toBe(true);
    expect(registry.get("antigravity")?.followsRules).toBe(true);
    expect(registry.get("antigravity", "exec")?.followsRules).toBe(false);
    // Each driver says what it does with rules and connections, so the UI never reads an
    // adapter id: Codex's command line hands connections only to agents that work freely.
    expect(registry.get("codex")?.capabilities).toEqual({
      exec: { followsRules: false, connections: "free-only" },
      acp: { followsRules: true, connections: "always" },
    });
    expect(registry.get("gemini")?.capabilities.exec).toEqual({
      followsRules: false,
      connections: "always",
    });
    expect(registry.get("cursor")?.capabilities.exec?.connections).toBe("never");
    expect(registry.get("claude-code")?.capabilities).toEqual({
      acp: { followsRules: true, connections: "always" },
    });
  });

  test("switches the driver, stores it and detects the driver's launch line", async () => {
    const db = tempDb();
    const launched: string[] = [];
    const detect: typeof detectEngine = async (def) => {
      launched.push(def.launch.command);
      return {
        installed: true,
        version: "codex-cli 0.150.0",
        problem: null,
        loggedIn: null,
        notice: null,
        checkedAt: 0,
      };
    };
    const make = () => {
      const registry = createEngineRegistry({
        db,
        bus: createBus(),
        builtins: builtinEngines({}).filter((e) => e.definition.id === "codex"),
        detect,
        readiness: async (definition, status) => ({
          status: { ...status, loggedIn: false, notice: `checked ${definition.exec?.adapter}` },
          discovered: [{ id: "gpt-7", name: "GPT-7", description: null, efforts: ["high"] }],
        }),
      });
      cleanups.push(() => registry.dispose());
      return registry;
    };
    const registry = make();
    const [exec] = await registry.refresh("codex");
    expect(launched).toEqual(["codex"]);
    expect(exec?.status).toMatchObject({ loggedIn: false, notice: "checked codex" });
    expect(exec?.models[0]?.id).toBe("gpt-7");

    expect(registry.setDriver("codex", "acp", 1).driver).toBe("acp");
    await registry.refresh("codex");
    expect(launched.at(-1)).toContain("codex-acp");
    expect(make().get("codex")?.driver).toBe("acp");
    expect(() => registry.setDriver("codex", "exec", 2)).not.toThrow();
    expect(() => make().setDriver("nope", "exec", 1)).toThrow("Unknown engine");
  });

  test("refuses a driver the engine lacks", () => {
    const registry = createEngineRegistry({
      db: tempDb(),
      bus: createBus(),
      builtins: [fakeEngine()],
    });
    cleanups.push(() => registry.dispose());
    expect(() => registry.setDriver("fake", "exec", 1)).toThrow("has no exec driver");
  });
});

describe("execReadiness", () => {
  test("an unavailable Codex quota leaves model discovery and login intact", async () => {
    const codex = builtinEngines({}).find((e) => e.definition.id === "codex");
    if (!codex) throw new Error("no codex");
    const ready = await execReadiness(
      { ...codex.definition, exec: { command: process.execPath, args: [], adapter: "codex" } },
      {
        installed: true,
        version: "codex-cli 0.163.0",
        problem: null,
        loggedIn: null,
        notice: null,
        checkedAt: 0,
      },
      {
        checkLogin: async () => true,
        discoverModels: async () => [
          { id: "reported", name: "Reported", description: null, efforts: [] },
        ],
        readCodexQuota: async () => {
          throw new Error("quota unsupported");
        },
      },
    );
    expect(ready.status.loggedIn).toBe(true);
    expect(ready.discovered?.[0]?.id).toBe("reported");
    expect(ready.quota).toBeNull();
  });

  test("reports a signed-out CLI and one too old for the default model", async () => {
    const codex = builtinEngines({}).find((e) => e.definition.id === "codex");
    if (!codex) throw new Error("no codex");
    const definition = {
      ...codex.definition,
      exec: { command: process.execPath, args: [], adapter: "codex" as const },
    };
    const { status, discovered } = await execReadiness(
      definition,
      {
        installed: true,
        version: "codex-cli 0.150.0",
        problem: null,
        loggedIn: null,
        notice: null,
        checkedAt: 0,
      },
      { checkLogin: async () => false, discoverModels: async () => [] },
    );
    expect(discovered).toEqual([]);
    expect(status.loggedIn).toBe(false);
    expect(status.notice).toContain("Not signed in. Sign in with `codex login`.");
    expect(status.notice).toContain("GPT-6.1 Sol needs Codex 0.159.0 or newer");
  });
});

describe("engine routes", () => {
  let core: TestCore;

  test("fake mode refuses real engines, saved custom commands and stale task launches", async () => {
    const previous = process.env.VATAHA_FAKE_ENGINE;
    const dataDir = makeTempDir();
    const projectDir = makeTempDir();
    const marker = join(dataDir, "real-engine-launched");
    const script = join(dataDir, "sentinel.ts");
    writeFileSync(script, `await Bun.write(${JSON.stringify(marker)}, "launched");`);
    const db = openDatabase(dataDir);
    db.query("INSERT INTO settings (key, value) VALUES (?1, ?2)").run(
      "engines.custom",
      JSON.stringify([
        { id: "saved-real", label: "Real", command: process.execPath, args: [script], env: {} },
      ]),
    );
    db.close();
    process.env.VATAHA_FAKE_ENGINE = "1";
    let isolated: TestCore | undefined;
    try {
      isolated = await startTestCore({ dataDir }, { engines: builtinEngines({}) });
      const response = await isolated.api("/api/engines/refresh", { method: "POST" });
      const engines: { id: string }[] = await response.json();
      expect(engines.map((engine) => engine.id)).toEqual(
        builtinEngines({ VATAHA_FAKE_ENGINE: "1" }).map((entry) => entry.definition.id),
      );
      for (const engineId of ["claude-code", "codex", "saved-real"]) {
        expect(
          (await isolated.api(`/api/engines/refresh?engineId=${engineId}`, { method: "POST" }))
            .status,
        ).toBe(404);
        expect(
          (
            await isolated.api("/api/agents", {
              method: "POST",
              body: JSON.stringify({ name: engineId, engineId }),
            })
          ).status,
        ).toBe(400);
      }
      expect(
        (
          await isolated.api("/api/engines/custom", {
            method: "POST",
            body: JSON.stringify({
              id: "new-real",
              label: "Real",
              command: process.execPath,
              args: [script],
            }),
          })
        ).status,
      ).toBe(409);
      const project = projectSchema.parse(
        await (
          await isolated.api("/api/projects", {
            method: "POST",
            body: JSON.stringify({ path: projectDir }),
          })
        ).json(),
      );
      const agent = agentSchema.parse(
        await (
          await isolated.api("/api/agents", {
            method: "POST",
            body: JSON.stringify({ name: "Old agent", engineId: "fake" }),
          })
        ).json(),
      );
      const task = taskSchema.parse(
        await (
          await isolated.api("/api/tasks", {
            method: "POST",
            body: JSON.stringify({
              projectId: project.id,
              agentId: agent.id,
              prompt: "Reply",
              isolation: "none",
            }),
          })
        ).json(),
      );
      // Simulate a task retained from a previous launch outside fake mode.
      isolated.db
        .query("UPDATE agents SET engine_id = ?1 WHERE id = ?2")
        .run("saved-real", agent.id);
      const failure = Promise.withResolvers<void>();
      const unlisten = isolated.bus.on("task.updated", ({ task: changed }) => {
        if (changed.id === task.id && changed.status === "needs_you") failure.resolve();
      });
      try {
        const started = await isolated.api(`/api/tasks/${task.id}/start`, { method: "POST" });
        expect(started.ok).toBe(true);
        await failure.promise;
      } finally {
        unlisten();
      }
      const items = await isolated.api(`/api/tasks/${task.id}/items`);
      expect(await items.text()).toContain('The engine \\"saved-real\\" no longer exists');
      expect(existsSync(marker)).toBe(false);
    } finally {
      if (isolated) await isolated.dispose();
      else rmSync(dataDir, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
      if (previous === undefined) delete process.env.VATAHA_FAKE_ENGINE;
      else process.env.VATAHA_FAKE_ENGINE = previous;
    }
  });

  test("fake mode preserves an explicitly empty engine registry", async () => {
    const previous = process.env.VATAHA_FAKE_ENGINE;
    process.env.VATAHA_FAKE_ENGINE = "1";
    let isolated: TestCore | undefined;
    try {
      isolated = await startTestCore({}, { engines: [] });
      const response = await isolated.api("/api/engines/refresh", { method: "POST" });
      expect(response.ok).toBe(true);
      expect(await response.json()).toEqual([]);
      expect(
        (
          await isolated.api("/api/setup/send", {
            method: "POST",
            body: JSON.stringify({ text: "This cannot launch an engine" }),
          })
        ).status,
      ).toBe(409);
    } finally {
      if (isolated) await isolated.dispose();
      if (previous === undefined) delete process.env.VATAHA_FAKE_ENGINE;
      else process.env.VATAHA_FAKE_ENGINE = previous;
    }
  });

  test("a new engine's arguments are checked as commands; a saved one still loads", async () => {
    const zwsp = "--a\u200bcp";
    const routes = await startTestCore();
    cleanups.push(() => routes.dispose());
    // Through the route, the input schema refuses it and names the character.
    const response = await routes.api("/api/engines/custom", {
      method: "POST",
      body: JSON.stringify({ id: "hidden-arg", label: "Hidden", command: "x", args: [zwsp] }),
    });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("U+200B (zero width space)");
    // An engine saved before the check is read back, never dropped.
    const db = tempDb();
    db.query("INSERT INTO settings (key, value) VALUES (?1, ?2)").run(
      "engines.custom",
      JSON.stringify([{ id: "old", label: "Old", command: "old-agent", args: [zwsp], env: {} }]),
    );
    const registry = createEngineRegistry({
      db,
      bus: createBus(),
      builtins: [],
      detect: async () => ({
        installed: false,
        version: null,
        problem: null,
        loggedIn: null,
        notice: null,
        checkedAt: 0,
      }),
    });
    cleanups.push(() => registry.dispose());
    expect(registry.get("old")?.launch.args).toEqual([zwsp]);
  });

  test("serve the registry", async () => {
    core = await startTestCore();
    cleanups.push(() => core.dispose());

    const list = await core.api("/api/engines");
    expect(list.status).toBe(200);
    // The test core registers only the fake engine as a built-in.
    expect((await list.json()).map((e: { id: string }) => e.id)).toEqual(["fake"]);

    // Bun answers --version but exits instead of speaking ACP. Discovery must fail
    // normally even when that exit races an asynchronous write to its stdin.
    const body = { id: "custom-one", label: "Custom", command: process.execPath, args: [] };
    const created = await core.api("/api/engines/custom", {
      method: "POST",
      body: JSON.stringify(body),
    });
    expect(created.status).toBe(201);
    expect((await created.json()).id).toBe("custom-one");
    const twice = await core.api("/api/engines/custom", {
      method: "POST",
      body: JSON.stringify(body),
    });
    expect(twice.status).toBe(409);

    const refreshed = await core.api("/api/engines/refresh?engineId=custom-one", {
      method: "POST",
    });
    expect(refreshed.status).toBe(200);
    const engines = engineSchema.array().parse(await refreshed.json());
    expect(engines.find((e) => e.id === "custom-one")?.status?.installed).toBe(false);
    expect(engines.find((e) => e.id === "custom-one")?.status?.problem).toContain("launch command");
    expect((await core.api("/api/engines/refresh?engineId=nope", { method: "POST" })).status).toBe(
      404,
    );

    const state = await (await core.api("/api/state")).json();
    expect(state.engines.map((e: { id: string }) => e.id)).toContain("custom-one");

    expect(
      (
        await core.api("/api/engines/custom/fake", {
          method: "DELETE",
          body: JSON.stringify({ expectedRevision: 1 }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await core.api("/api/engines/custom/custom-one", {
          method: "DELETE",
          body: JSON.stringify({ expectedRevision: 1 }),
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await core.api("/api/engines/custom/custom-one", {
          method: "DELETE",
          body: JSON.stringify({ expectedRevision: 1 }),
        })
      ).status,
    ).toBe(404);
  });
});
