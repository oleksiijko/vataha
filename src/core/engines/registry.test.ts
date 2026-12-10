import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import type { BusEventFrame, EngineDefinition, EngineStatus } from "@shared/contracts";
import { ENGINE_DETECT_CACHE_MS } from "@shared/limits";
import { createBus } from "../bus";
import { type Db, openDatabase } from "../db/db";
import { makeTempDir, startTestCore, type TestCore } from "../testing";
import { detectEngine } from "./detect";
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
    const status = await detectEngine(definition("bun", process.execPath), ["--version"]);
    expect(status).toMatchObject({ installed: true, version: Bun.version, problem: null });
  });

  test("reports a version command that fails", async () => {
    const status = await detectEngine(definition("fails", process.execPath), [
      "-e",
      "process.exit(1)",
    ]);
    expect(status.installed).toBe(true);
    expect(status.problem).toContain("exited with code 1");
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
    expect(again.get("mine")?.models).toEqual([{ id: "m", name: "M", description: null }]);

    expect(() => again.removeCustom("one")).toThrow("built-in");
    expect(() => again.removeCustom("other")).toThrow("No custom engine");
    again.removeCustom("mine");
    expect(again.get("mine")).toBeNull();
    expect(removed).toEqual(["mine"]);
  });

  test("lists the fake engine only when VATAHA_FAKE_ENGINE=1", () => {
    expect(builtinEngines({}).map((e) => e.definition.id)).toEqual([
      "claude-code",
      "codex",
      "gemini",
      "antigravity",
      "grok-build",
    ]);
    const ids = builtinEngines({ VATAHA_FAKE_ENGINE: "1" }).map((e) => e.definition.id);
    expect(ids).toContain("fake");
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
    const [engine] = await registry.refresh("fake");
    expect(engine?.status).toMatchObject({ installed: true, problem: null });
  });
});

describe("engine routes", () => {
  let core: TestCore;

  test("serve the registry", async () => {
    core = await startTestCore();
    cleanups.push(() => core.dispose());

    const list = await core.api("/api/engines");
    expect(list.status).toBe(200);
    // The test core registers only the fake engine as a built-in.
    expect((await list.json()).map((e: { id: string }) => e.id)).toEqual(["fake"]);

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
    const engines: { id: string; status: EngineStatus | null }[] = await refreshed.json();
    expect(engines.find((e) => e.id === "custom-one")?.status?.installed).toBe(true);
    expect((await core.api("/api/engines/refresh?engineId=nope", { method: "POST" })).status).toBe(
      404,
    );

    const state = await (await core.api("/api/state")).json();
    expect(state.engines.map((e: { id: string }) => e.id)).toContain("custom-one");

    expect((await core.api("/api/engines/custom/fake", { method: "DELETE" })).status).toBe(400);
    expect((await core.api("/api/engines/custom/custom-one", { method: "DELETE" })).status).toBe(
      200,
    );
    expect((await core.api("/api/engines/custom/custom-one", { method: "DELETE" })).status).toBe(
      404,
    );
  });
});
