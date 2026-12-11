import { afterEach, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type EngineStatus, engineSchema } from "@shared/contracts";
import { REVISION_CONFLICT } from "@shared/revision";
import { createBus } from "../bus";
import { openDatabase } from "../db/db";
import { makeTempDir, startTestCore } from "../testing";
import { accountEntry, accountEnvironment, engineSetup } from "./accounts";
import type { EngineChoices } from "./acp-session";
import { engineEnvironment } from "./environment";
import {
  builtinEngines,
  createEngineRegistry,
  type EngineRegistryDeps,
  fakeEngine,
} from "./registry";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const ready = (version = "1.0"): EngineStatus => ({
  installed: true,
  version,
  loggedIn: null,
  problem: null,
  notice: null,
  checkedAt: Date.now(),
});
const reported = (id: string): EngineChoices => ({
  models: [{ id, name: id, description: null }],
  modes: [],
});
function setup(overrides: Partial<EngineRegistryDeps> = {}) {
  const dataDir = makeTempDir();
  const db = openDatabase(dataDir);
  const bus = createBus();
  const registry = createEngineRegistry({
    db,
    bus,
    dataDir,
    builtins: [fakeEngine()],
    detect: async () => ready(),
    ...overrides,
  });
  cleanups.push(async () => {
    await registry.dispose();
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { registry, db, bus, dataDir };
}

test("each engine kind uses the additional-account overrides, including Windows home variables", () => {
  const directory = makeTempDir();
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const inherited = {
    HOME: "other-home",
    USERPROFILE: "other-home",
    CODEX_HOME: "other-codex",
    GEMINI_CLI_HOME: "other-gemini",
    CLAUDE_CONFIG_DIR: "other-claude",
    ANTHROPIC_API_KEY: "fixture",
    OPENAI_API_KEY: "fixture",
    openai_api_key: "fixture",
  };
  for (const base of builtinEngines({})) {
    const definition = accountEntry(base, "account-test", {
      engineId: base.definition.id,
      name: "Work",
      directory,
      command: null,
    }).definition;
    const env = engineEnvironment(definition.launch, inherited);
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.openai_api_key).toBeUndefined();
    if (base.definition.id === "claude-code") {
      expect(env.CLAUDE_CONFIG_DIR).toBe(directory);
      expect(env.HOME).toBe("other-home");
    } else if (base.definition.id === "gemini") {
      expect(env.GEMINI_CLI_HOME).toBe(directory);
      expect(env.HOME).toBe("other-home");
    } else {
      expect(env.HOME).toBe(directory);
      expect(env.USERPROFILE).toBe(directory);
      expect(env.APPDATA).toBe(join(directory, "AppData", "Roaming"));
      if (base.definition.id === "codex") expect(env.CODEX_HOME).toBe(join(directory, ".codex"));
    }
    if (definition.exec)
      expect(engineEnvironment(definition.exec, inherited)).toMatchObject(
        accountEnvironment(base.definition.id, directory),
      );
  }
});

test("login instructions quote account folders and executables without changing the parent PowerShell", () => {
  const base = builtinEngines({}).find((entry) => entry.definition.id === "gemini");
  if (!base) throw new Error("missing Gemini definition");
  const definition = accountEntry(base, "account-test", {
    engineId: "gemini",
    name: "Work",
    directory: "/tmp/space ' quote $literal",
    command: "/tmp/cli ' quoted",
  }).definition;
  const posix = engineSetup(definition, "linux").loginCommand;
  expect(posix).toContain("GEMINI_CLI_HOME='/tmp/space '\"'\"' quote $literal'");
  expect(posix).toContain("'/tmp/cli '\"'\"' quoted'");
  const powershell = engineSetup(definition, "win32").loginCommand;
  expect(powershell).toStartWith("powershell.exe -NoProfile -Command '");
  expect(powershell).toContain("$env:GEMINI_CLI_HOME");
  expect(powershell).toContain("$literal");
});

test("accounts keep independent status, models, executable choices and durable folders", async () => {
  const { registry, db, dataDir } = setup({
    detect: async (definition) => ({
      ...ready(definition.requires),
      installed: definition.requires !== "missing-cli",
    }),
    discoverChoices: async (engine) => reported(engine.id),
  });
  const work = registry.addAccount({ engineId: "fake", name: "Work", command: null });
  const personal = registry.addAccount({
    engineId: "fake",
    name: "Personal",
    command: "missing-cli",
  });
  await registry.refresh();
  expect(work.account?.directory).toStartWith(join(dataDir, "accounts"));
  expect(existsSync(work.account?.directory ?? "")).toBe(true);
  expect(work.account?.directory).not.toBe(personal.account?.directory);
  expect(registry.get(work.id)?.status?.installed).toBe(true);
  expect(registry.get(personal.id)?.status?.installed).toBe(false);
  expect(registry.get(work.id)?.models).toEqual(reported(work.id).models);
  expect(registry.get(personal.id)?.models).toEqual([]);
  expect(registry.get("fake")?.models).toEqual(reported("fake").models);
  expect(() => registry.addAccount({ engineId: "fake", name: "WORK", command: null })).toThrow(
    "already exists",
  );
  const again = createEngineRegistry({
    db,
    bus: createBus(),
    builtins: [fakeEngine()],
    detect: async () => ready(),
  });
  expect(again.get(work.id)?.account).toEqual(work.account);
  expect(again.get(work.id)?.models).toEqual(reported(work.id).models);
  await again.dispose();
  registry.removeAccount(personal.id, personal.revision);
  expect(registry.get(personal.id)).toBeNull();
  expect(existsSync(personal.account?.directory ?? "")).toBe(true);
});

test("account writes and driver writes refuse stale revisions without altering configuration", async () => {
  const { registry } = setup();
  const account = registry.addAccount({ engineId: "fake", name: "Work", command: null });
  const updated = registry.updateAccount(account.id, {
    name: "Team",
    expectedRevision: account.revision,
  });
  expect(updated.revision).toBe(account.revision + 1);
  expect(() =>
    registry.updateAccount(account.id, { name: "Stale", expectedRevision: account.revision }),
  ).toThrow(REVISION_CONFLICT);
  expect(() => registry.removeAccount(account.id, account.revision)).toThrow(REVISION_CONFLICT);
  expect(() => registry.setDriver(account.id, "acp", account.revision)).toThrow(REVISION_CONFLICT);
  expect(registry.get(account.id)?.account?.name).toBe("Team");
  await registry.refresh();
});

test("models refresh after status changes and on demand, and failed refreshes retain reported choices", async () => {
  let version = "1.0";
  let calls = 0;
  let fail = false;
  const { registry } = setup({
    detect: async () => ready(version),
    discoverChoices: async () => {
      calls++;
      if (fail) throw new Error("fixture discovery failure");
      return reported(`model-${calls}`);
    },
  });
  await registry.refresh("fake");
  await registry.refresh("fake");
  expect(calls).toBe(1);
  version = "2.0";
  await registry.refresh("fake");
  expect(calls).toBe(2);
  expect((await registry.refreshModels("fake")).models).toEqual(reported("model-3").models);
  fail = true;
  const failure = await registry.refreshModels("fake");
  expect(failure.models).toEqual(reported("model-3").models);
  expect(failure.modelDiscovery?.problem).toContain("Check sign-in and try again");
});

test("removing and re-adding a custom engine clears discovery without accepting stale removal", async () => {
  const { registry } = setup();
  const input = { id: "custom", label: "Custom", command: process.execPath, args: [], env: {} };
  const custom = registry.addCustom(input);
  await registry.refresh(custom.id);
  registry.rememberChoices(custom.id, reported("old-model"));
  expect(() => registry.removeCustom(custom.id, custom.revision + 1)).toThrow(REVISION_CONFLICT);
  expect(registry.get(custom.id)?.models).toEqual(reported("old-model").models);
  registry.removeCustom(custom.id, custom.revision);
  const added = registry.addCustom(input);
  expect(added.models).toEqual([]);
  expect(added.modelDiscovery?.source).toBe("unknown");
  expect(added.revision).toBeGreaterThan(custom.revision);
});

test("a late discovery or old Session cannot overwrite an edited account", async () => {
  const started = Promise.withResolvers<void>();
  const old = Promise.withResolvers<EngineChoices>();
  const { registry } = setup({
    discoverChoices: async (engine) => {
      if (engine.account?.name === "Before") {
        started.resolve();
        return old.promise;
      }
      return reported("current");
    },
  });
  const account = registry.addAccount({ engineId: "fake", name: "Before", command: null });
  const refresh = registry.refresh(account.id);
  await started.promise;
  registry.updateAccount(account.id, { name: "After", expectedRevision: account.revision });
  await registry.refresh(account.id);
  old.resolve(reported("obsolete"));
  expect((await refresh)[0]?.account?.name).toBe("After");
  registry.rememberChoices(account.id, reported("old-session"), account.revision);
  await registry.dispose();
  expect(registry.get(account.id)?.models).toEqual(reported("current").models);
});

test("account HTTP boundaries validate revisions, protect used accounts and preserve fake mode", async () => {
  const previous = process.env.VATAHA_FAKE_ENGINE;
  process.env.VATAHA_FAKE_ENGINE = "1";
  const core = await startTestCore();
  try {
    const post = (body: unknown) =>
      core.api("/api/engines/accounts", { method: "POST", body: JSON.stringify(body) });
    expect((await post({ engineId: "claude-code", name: "Real" })).status).toBe(404);
    expect((await post({ engineId: "fake", name: "Escape", command: "claude" })).status).toBe(400);
    const response = await post({ engineId: "fake", name: "Work" });
    expect(response.status).toBe(201);
    const account = engineSchema.parse(await response.json());
    expect(
      (
        await core.api(`/api/engines/accounts/${account.id}`, {
          method: "PATCH",
          body: JSON.stringify({ name: "Missing revision" }),
        })
      ).status,
    ).toBe(400);
    const forbidden = await core.api(`/api/engines/accounts/${account.id}`, {
      method: "PATCH",
      body: JSON.stringify({ command: "claude", expectedRevision: account.revision }),
    });
    expect(forbidden.status).toBe(400);
    const created = await core.api("/api/agents", {
      method: "POST",
      body: JSON.stringify({ name: "Work Agent", engineId: account.id }),
    });
    expect(created.status).toBe(201);
    const removal = await core.api(`/api/engines/accounts/${account.id}`, {
      method: "DELETE",
      body: JSON.stringify({ expectedRevision: account.revision }),
    });
    expect(removal.status).toBe(409);
    expect(await removal.text()).toContain("used by an Agent");
    const refreshed = await core.api(`/api/engines/${account.id}/models/refresh`, {
      method: "POST",
    });
    expect(refreshed.status).toBe(200);
    expect(engineSchema.parse(await refreshed.json()).models.length).toBeGreaterThan(0);
  } finally {
    await core.dispose();
    if (previous === undefined) delete process.env.VATAHA_FAKE_ENGINE;
    else process.env.VATAHA_FAKE_ENGINE = previous;
  }
});
