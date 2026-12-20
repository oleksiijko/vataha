import { afterEach, expect, test } from "bun:test";
import { existsSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import {
  agentSchema,
  type EngineStatus,
  engineAccountPatchSchema,
  engineSchema,
  newAgentSchema,
  projectSchema,
  taskSchema,
} from "@shared/contracts";
import { REVISION_CONFLICT } from "@shared/revision";
import { createBus } from "../bus";
import { openDatabase } from "../db/db";
import { createAgent, updateAgent } from "../tasks/agents";
import { makeTempDir, startTestCore } from "../testing";
import { accountEntry, accountEnvironment, engineSetup } from "./accounts";
import type { EngineChoices } from "./acp-session";
import { discoverModels, execReadiness } from "./catalog";
import { engineEnvironment } from "./environment";
import {
  builtinEngines,
  createEngineRegistry,
  type EngineRegistryDeps,
  fakeEngine,
  fakeExecEngine,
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

test("a name-only account PATCH preserves its executable and a revision-only PATCH is rejected", async () => {
  const core = await startTestCore();
  try {
    const created = await core.api("/api/engines/accounts", {
      method: "POST",
      body: JSON.stringify({ engineId: "fake", name: "Before", command: process.execPath }),
    });
    const account = engineSchema.parse(await created.json());
    const renamed = await core.api(`/api/engines/accounts/${account.id}`, {
      method: "PATCH",
      body: JSON.stringify({ name: "After", expectedRevision: account.revision }),
    });
    expect(renamed.status).toBe(200);
    const updated = engineSchema.parse(await renamed.json());
    expect(updated.account?.command).toBe(process.execPath);
    const empty = await core.api(`/api/engines/accounts/${account.id}`, {
      method: "PATCH",
      body: JSON.stringify({ expectedRevision: updated.revision }),
    });
    expect(empty.status).toBe(400);
    const reset = await core.api(`/api/engines/accounts/${account.id}`, {
      method: "PATCH",
      body: JSON.stringify({ command: null, expectedRevision: updated.revision }),
    });
    expect(reset.status).toBe(200);
    expect(engineSchema.parse(await reset.json()).account?.command).toBeNull();
  } finally {
    await core.dispose();
  }
});

test("an account PATCH must name a real field", () => {
  expect(engineAccountPatchSchema.safeParse({ expectedRevision: 1 }).success).toBe(false);
});

for (const damage of ["missing", "symlink", "alias", "home"] as const) {
  test(`account detection refuses a ${damage} root before probing the engine`, async () => {
    let probes = 0;
    const { registry, db } = setup({
      detect: async () => {
        probes++;
        return ready();
      },
    });
    const first = registry.addAccount({ engineId: "fake", name: "First", command: null });
    const second = registry.addAccount({ engineId: "fake", name: "Second", command: null });
    await registry.refresh();
    const directory = second.account?.directory;
    if (!directory || !first.account) throw new Error("Missing account fixture");
    rmSync(directory, { recursive: true });
    if (damage === "symlink") symlinkSync(first.account.directory, directory, "junction");
    if (damage === "alias" || damage === "home") {
      db.query("UPDATE engine_accounts SET directory = ? WHERE id = ?").run(
        damage === "home" ? homedir() : `${first.account.directory}${sep}.`,
        second.id,
      );
    }
    const reloaded = createEngineRegistry({
      db,
      bus: createBus(),
      builtins: [fakeEngine()],
      detect: async () => {
        probes++;
        return ready();
      },
    });
    try {
      const before = probes;
      const [checked] = await reloaded.refresh(second.id);
      expect(checked?.status?.installed).toBe(false);
      expect(checked?.status?.problem).toContain('Account "Second"');
      expect(checked?.status?.problem).toContain("Restore its private folder");
      expect(probes).toBe(before);
    } finally {
      await reloaded.dispose();
    }
  });
}

test("shared Agent mutations reject unknown engines and deleted accounts without saving or emitting", () => {
  const { registry: engines, db, bus } = setup();
  const deps = { engines, db, bus };
  const account = engines.addAccount({ engineId: "fake", name: "Deleted", command: null });
  const agent = createAgent(deps, newAgentSchema.parse({ name: "Existing", engineId: "fake" }));
  engines.removeAccount(account.id, account.revision);
  const events: string[] = [];
  bus.on("agent.updated", ({ agent }) => events.push(agent.id));
  for (const engineId of [account.id, "unknown-engine"]) {
    expect(() => createAgent(deps, newAgentSchema.parse({ name: "Stale", engineId }))).toThrow(
      "Choose an available engine or account",
    );
    expect(() => updateAgent(deps, agent, { engineId, expectedRevision: agent.revision })).toThrow(
      "Choose an available engine or account",
    );
  }
  expect(db.query("SELECT engine_id FROM agents WHERE id = ?").get(agent.id)).toEqual({
    engine_id: "fake",
  });
  expect(db.query("SELECT COUNT(*) AS count FROM agents").get()).toEqual({ count: 1 });
  expect(events).toEqual([]);
});

test("account deletion and Agent creation race without leaving a dangling reference", async () => {
  const core = await startTestCore();
  try {
    for (const deleteFirst of [true, false]) {
      const account = engineSchema.parse(
        await (
          await core.api("/api/engines/accounts", {
            method: "POST",
            body: JSON.stringify({ engineId: "fake", name: `Race ${deleteFirst}` }),
          })
        ).json(),
      );
      const remove = () =>
        core.api(`/api/engines/accounts/${account.id}`, {
          method: "DELETE",
          body: JSON.stringify({ expectedRevision: account.revision }),
        });
      const create = () =>
        core.api("/api/agents", {
          method: "POST",
          body: JSON.stringify({ name: `Race ${deleteFirst}`, engineId: account.id }),
        });
      const results = await Promise.all(deleteFirst ? [remove(), create()] : [create(), remove()]);
      const removal = results[deleteFirst ? 0 : 1];
      const creation = results[deleteFirst ? 1 : 0];
      if (removal?.status === 204) {
        expect(creation?.status).toBe(400);
      } else {
        expect(removal?.status).toBe(409);
        expect(creation?.status).toBe(201);
      }
      const stale = await core.api("/api/agents", {
        method: "POST",
        body: JSON.stringify({ name: `Missing ${deleteFirst}`, engineId: "missing-account" }),
      });
      expect(stale.status).toBe(400);
      const good = agentSchema.parse(
        await (
          await core.api("/api/agents", {
            method: "POST",
            body: JSON.stringify({ name: `Good ${deleteFirst}`, engineId: "fake" }),
          })
        ).json(),
      );
      expect(
        (
          await core.api(`/api/agents/${good.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              engineId: "missing-account",
              expectedRevision: good.revision,
            }),
          })
        ).status,
      ).toBe(400);
    }
  } finally {
    await core.dispose();
  }
});

test("account removal names every dependent Agent and saved Task session", async () => {
  const core = await startTestCore();
  const projectDir = makeTempDir();
  try {
    const account = engineSchema.parse(
      await (
        await core.api("/api/engines/accounts", {
          method: "POST",
          body: JSON.stringify({ engineId: "fake", name: "Billing" }),
        })
      ).json(),
    );
    let agentId = "";
    for (const name of ["Billing Agent", "Audit Agent"]) {
      const response = await core.api("/api/agents", {
        method: "POST",
        body: JSON.stringify({ name, engineId: account.id }),
      });
      expect(response.status).toBe(201);
      agentId = agentSchema.parse(await response.json()).id;
    }
    const project = projectSchema.parse(
      await (
        await core.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ path: projectDir }),
        })
      ).json(),
    );
    const task = taskSchema.parse(
      await (
        await core.api("/api/tasks", {
          method: "POST",
          body: JSON.stringify({
            projectId: project.id,
            agentId,
            title: "Reconcile invoices",
            prompt: "Review invoices",
            isolation: "none",
          }),
        })
      ).json(),
    );
    for (const kind of ["task", "setup"] as const) {
      core.services.sessions.create({
        kind,
        taskId: kind === "task" ? task.id : null,
        engineId: account.id,
        cwd: core.config.dataDir,
        model: null,
        engineMode: null,
        autonomy: "ask",
        role: kind === "task" ? "crew" : "setup",
        preamble: null,
      });
    }
    const removal = await core.api(`/api/engines/accounts/${account.id}`, {
      method: "DELETE",
      body: JSON.stringify({ expectedRevision: account.revision }),
    });
    expect(removal.status).toBe(409);
    const message = await removal.text();
    for (const label of ["Billing Agent", "Audit Agent", "Reconcile invoices", "Setup chat"])
      expect(message).toContain(label);
  } finally {
    await core.dispose();
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("failed exec discovery retains reported models and publishes a retryable problem", async () => {
  let failure: "exit" | "throw" | null = null;
  const { registry, dataDir } = setup({
    builtins: [fakeExecEngine("codex")],
    readiness: (definition, status) =>
      execReadiness(definition, status, {
        checkLogin: async () => true,
        discoverModels: async () => {
          if (failure === "throw") throw new Error("fixture secret from stderr");
          if (failure === "exit") return discoverModels("codex", join(dataDir, "missing-cli"), {});
          return [{ id: "private-model", name: "Private", description: null, efforts: ["high"] }];
        },
      }),
  });
  await registry.refresh("fake-codex");
  for (const reason of ["exit", "throw"] as const) {
    failure = reason;
    const engine = await registry.refreshModels("fake-codex");
    expect(engine.models.map(({ id }) => id)).toEqual(["private-model"]);
    expect(engine.modelDiscovery?.source).toBe("reported");
    expect(engine.modelDiscovery?.problem).toContain("Check sign-in and try again");
    expect(JSON.stringify(engine)).not.toContain("fixture secret");
  }
  failure = null;
  expect((await registry.refreshModels("fake-codex")).modelDiscovery?.problem).toBeNull();
});

test("exec model discovery distinguishes a failed command from an unsupported list", async () => {
  const { dataDir } = setup();
  for (const adapter of ["codex", "antigravity"] as const) {
    expect(await discoverModels(adapter, join(dataDir, "missing-cli"), {})).toBeNull();
  }
  expect(await discoverModels("gemini", join(dataDir, "missing-cli"), {})).toEqual([]);
});

test("a delayed non-engine Agent edit cannot restore a deleted account from its old snapshot", () => {
  const { registry: engines, db, bus } = setup();
  const deps = { engines, db, bus };
  const account = engines.addAccount({ engineId: "fake", name: "Old", command: null });
  const before = createAgent(deps, newAgentSchema.parse({ name: "Before", engineId: account.id }));
  const current = updateAgent(deps, before, {
    engineId: "fake",
    expectedRevision: before.revision,
  });
  engines.removeAccount(account.id, account.revision);
  expect(() =>
    updateAgent(deps, before, { name: "Renamed", expectedRevision: before.revision }),
  ).toThrow("This changed since you opened it. Reload to see the latest.");
  const renamed = updateAgent(deps, current, {
    name: "Renamed",
    expectedRevision: current.revision,
  });
  expect(renamed.engineId).toBe("fake");
});

test("background exec recovery announces that the discovery problem cleared even with unchanged models", async () => {
  let failure = false;
  const { registry, bus } = setup({
    builtins: [fakeExecEngine("codex")],
    readiness: async (_definition, status) => ({
      status,
      discovered: failure
        ? null
        : [{ id: "private", name: "Private", description: null, efforts: [] }],
    }),
  });
  await registry.refresh("fake-codex");
  failure = true;
  await registry.refresh("fake-codex");
  const problems: (string | null | undefined)[] = [];
  bus.on("engine.updated", ({ engine }) => problems.push(engine.modelDiscovery?.problem));
  failure = false;
  await registry.refresh("fake-codex");
  expect(problems).toEqual([null]);
});

test("enablement is revision guarded, account scoped, and survives a registry restart", async () => {
  const { registry, db, bus, dataDir } = setup();
  const account = registry.addAccount({ engineId: "fake", name: "Spare", command: null });
  const disabled = registry.setEnabled(account.id, false, account.revision);
  expect(disabled.enabled).toBe(false);
  expect(() => registry.validateAccount(account.id)).toThrow("disabled");
  expect(() => registry.validateAccount("fake")).not.toThrow();
  expect(() => registry.setEnabled(account.id, true, account.revision)).toThrow(REVISION_CONFLICT);
  const another = createEngineRegistry({
    db,
    bus,
    dataDir,
    builtins: [fakeEngine()],
    detect: async () => ready(),
  });
  try {
    expect(another.get(account.id)?.enabled).toBe(false);
    expect(another.setEnabled(account.id, true, disabled.revision).enabled).toBe(true);
  } finally {
    await another.dispose();
  }
});

test("quota snapshots preserve absent values, replace previous pools and reject old configurations", () => {
  const { registry } = setup();
  const engine = registry.get("fake");
  if (!engine) throw new Error("Missing fixture engine");
  const quota = {
    pools: [
      {
        poolId: "plan",
        meters: [{ meterId: "weekly", window: "P7D", resetsAt: "2030-01-01T00:00:00Z" }],
      },
    ],
    checkedAt: 123,
  };
  registry.rememberQuota(engine.id, quota, engine.revision);
  expect(registry.get(engine.id)?.quota).toEqual(quota);
  expect(registry.get(engine.id)?.quota?.pools[0]?.meters[0]?.usedPercent).toBeUndefined();
  const next = registry.setEnabled(engine.id, false, engine.revision);
  registry.rememberQuota(engine.id, { pools: [], checkedAt: 124 }, engine.revision);
  expect(registry.get(engine.id)?.quota?.pools).toHaveLength(1);
  registry.rememberQuota(engine.id, { pools: [], checkedAt: 125 }, next.revision);
  expect(registry.get(engine.id)?.quota?.pools).toHaveLength(0);
});
