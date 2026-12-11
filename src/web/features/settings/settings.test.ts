import { describe, expect, test } from "bun:test";
import type { PublicConnection } from "@shared/contracts";
import { sampleEngine } from "@/app/preview/sample-data";
import {
  commandError,
  formFromProject,
  pathError,
  toProjectPatch,
  validateProjectForm,
} from "@/features/projects/project-form";
import { sortErrors } from "@/lib/form-errors";
import {
  connectionFieldOf,
  emptyConnectionForm,
  formFromConnection,
  newSecretRow,
  toConnectionPatch,
  toNewConnection,
  validateConnectionForm,
} from "./connection-form";
import {
  argsWarning,
  engineClashError,
  engineIdFromName,
  toCustomEngine,
  validateEngineForm,
} from "./engine-form";
import {
  connectionAudience,
  connectionReach,
  driverChoices,
  engineHealth,
  NO_MCP_SENTENCE,
  WORK_FREELY_SENTENCE,
} from "./engine-status";
import { readSettingsLocation, settingsHref } from "./sections";

const NOW = 1_800_000_000_000;

describe("engineHealth", () => {
  test("says only what the core reported", () => {
    expect(engineHealth(sampleEngine("a", { status: null })).label).toBe("Checking…");
    expect(engineHealth(sampleEngine("a", { status: { installed: false } })).label).toBe(
      "Not installed",
    );
    expect(
      engineHealth(sampleEngine("a", { status: { problem: "timed out", loggedIn: false } })).label,
    ).toBe("Not answering");
    expect(engineHealth(sampleEngine("a", { status: { loggedIn: false } })).label).toBe(
      "Not signed in",
    );
    expect(engineHealth(sampleEngine("a", { status: { notice: "Upgrade" } })).label).toBe(
      "Needs attention",
    );
    expect(engineHealth(sampleEngine("a")).label).toBe("Signed in");
    // An engine that can't say whether it is signed in is never called signed in.
    expect(engineHealth(sampleEngine("a", { status: { loggedIn: null } })).label).toBe("Installed");
  });
});

describe("driverChoices", () => {
  const codexLine = { command: "codex", args: [], adapter: "codex" as const };
  const both = {
    exec: { followsRules: false, connections: "free-only" as const },
    acp: { followsRules: true, connections: "always" as const },
  };

  test("each driver is described by what the core reports for it", () => {
    const engine = sampleEngine("a", {
      drivers: ["exec", "acp"],
      driver: "exec",
      exec: codexLine,
      followsRules: false,
      capabilities: both,
    });
    const [exec, acp] = driverChoices(engine);
    expect(exec?.label).toBe("Command line");
    expect(exec?.sentence).toContain("Never stops to ask");
    expect(exec?.sentence).toContain("with “Ask first” it can read but not change files");
    expect(exec?.sentence).toContain(WORK_FREELY_SENTENCE);
    expect(acp?.label).toBe("Agent protocol");
    expect(acp?.sentence).toContain("can stop to ask you");
    expect(acp?.sentence).not.toContain("connections");
  });

  test("a driver not in use is described too, from its own flags", () => {
    const engine = sampleEngine("a", {
      drivers: ["acp", "exec"],
      driver: "acp",
      capabilities: both,
    });
    const exec = driverChoices(engine).find((c) => c.driver === "exec");
    expect(exec?.sentence).toContain("Never stops to ask");
    expect(exec?.sentence).toContain(WORK_FREELY_SENTENCE);
  });

  test("a driver that can't hand over connections says so", () => {
    const engine = sampleEngine("a", {
      drivers: ["acp", "exec"],
      driver: "exec",
      followsRules: false,
      mcp: false,
      capabilities: {
        acp: { followsRules: true, connections: "always" },
        exec: { followsRules: false, connections: "never" },
      },
    });
    const exec = driverChoices(engine).find((c) => c.driver === "exec");
    expect(exec?.sentence).toContain(NO_MCP_SENTENCE);
    expect(exec?.sentence).not.toContain(WORK_FREELY_SENTENCE);
  });

  test("a driver the core says nothing about claims nothing", () => {
    const engine = sampleEngine("a", {
      drivers: ["acp", "exec"],
      driver: "acp",
      capabilities: { acp: { followsRules: true, connections: "always" } },
    });
    const exec = driverChoices(engine).find((c) => c.driver === "exec");
    expect(exec?.sentence).toContain("Never stops to ask");
    expect(exec?.sentence).not.toContain("connections");
  });
});

describe("connectionReach", () => {
  const line = (adapter: "codex" | "gemini") => ({ command: adapter, args: [], adapter });
  const exec = (connections: "always" | "free-only" | "never") => ({
    driver: "exec" as const,
    drivers: ["exec" as const],
    followsRules: false,
    capabilities: { exec: { followsRules: false, connections } },
  });

  test("reads the driver's flags, never the adapter id", () => {
    expect(connectionReach(sampleEngine("a"))).toBe("always");
    expect(connectionReach(sampleEngine("a", { mcp: false }))).toBe("never");
    expect(connectionReach(sampleEngine("codex", { ...exec("always"), exec: line("codex") }))).toBe(
      "always",
    );
    expect(
      connectionReach(sampleEngine("gemini", { ...exec("free-only"), exec: line("gemini") })),
    ).toBe("free-only");
  });

  test("rows say “All agents” only when every installed engine gives every agent connections", () => {
    expect(connectionAudience([sampleEngine("a")])).toBe("All agents");
    expect(connectionAudience([sampleEngine("a"), sampleEngine("b", { mcp: false })])).toBe(
      "Agents whose engine can use connections",
    );
    const missing = sampleEngine("b", { mcp: false, status: { installed: false } });
    expect(connectionAudience([sampleEngine("a"), missing])).toBe("All agents");
  });

  test("the sentence says what Codex does under “Ask first”, and no more", () => {
    expect(WORK_FREELY_SENTENCE).toBe(
      "It uses your connections only for agents set to “Work freely”: under “Ask first” it refuses their tools, and the session's first message says which. Vataha's own tools work either way.",
    );
  });
});

describe("sortErrors", () => {
  const fieldOf = (path: string) => (path === "name" ? "name" : null);

  test("puts each core message next to its field", () => {
    expect(sortErrors("name: Required; config.url: Invalid URL", fieldOf)).toEqual({
      fields: { name: "Required." },
      form: "config.url: Invalid URL",
    });
  });

  test("a plain refusal belongs to the form", () => {
    expect(sortErrors("There is no folder at /x.", fieldOf)).toEqual({
      fields: {},
      form: "There is no folder at /x.",
    });
  });
});

const stdioConnection: PublicConnection = {
  id: "con000000001",
  name: "GitHub",
  transport: "stdio",
  enabled: true,
  createdAt: NOW,
  config: { command: "npx", args: ["-y", "server"], envKeys: ["GITHUB_TOKEN", "OLD"] },
};

const httpConnection: PublicConnection = {
  id: "con000000002",
  name: "Linear",
  transport: "http",
  enabled: true,
  createdAt: NOW,
  config: { url: "https://mcp.linear.app/…", headerNames: ["Authorization"] },
};

describe("connection form", () => {
  test("requires a name and a command, or a web address", () => {
    const errors = validateConnectionForm(emptyConnectionForm(), false);
    expect(errors.name).toBeDefined();
    expect(errors.command).toBeDefined();
    const web = validateConnectionForm({ ...emptyConnectionForm("http"), name: "x" }, false);
    expect(web.url).toBeDefined();
    expect(
      validateConnectionForm({ ...emptyConnectionForm("http"), name: "x", url: "ftp://a" }, false)
        .url,
    ).toContain("https://");
  });

  test("an edit may leave the address empty to keep it", () => {
    const form = formFromConnection(httpConnection);
    expect(form.url).toBe("");
    expect(validateConnectionForm(form, true)).toEqual({});
  });

  test("secret rows need a unique name and a value", () => {
    const row = { ...newSecretRow("TOKEN") };
    const dup = { ...newSecretRow("TOKEN"), value: "x" };
    const form = { ...emptyConnectionForm(), name: "a", command: "npx", secrets: [row, dup] };
    const errors = validateConnectionForm(form, false);
    expect(errors.rows?.[row.rowId]?.value).toBe("Enter a value.");
    expect(errors.rows?.[dup.rowId]?.name).toBe("This name is already in the list.");
  });

  test("a new connection sends its secrets once", () => {
    const form = {
      ...emptyConnectionForm(),
      name: " GitHub ",
      command: "npx",
      args: "-y\n\n server ",
      secrets: [{ ...newSecretRow("GITHUB_TOKEN"), value: "ghp_secret" }],
    };
    expect(toNewConnection(form)).toEqual({
      name: "GitHub",
      transport: "stdio",
      enabled: true,
      config: { command: "npx", args: ["-y", "server"], env: { GITHUB_TOKEN: "ghp_secret" } },
    });
  });

  test("an edit sends only what changed: kept secrets are not named", () => {
    const form = formFromConnection(stdioConnection);
    expect(toConnectionPatch(form, stdioConnection)).toBeNull();

    const [token, old] = form.secrets;
    if (!token || !old) throw new Error("expected two stored secrets");
    const edited = {
      ...form,
      args: "-y\nserver\n--verbose",
      secrets: [
        { ...token, action: "replace" as const, value: "new" },
        { ...old, action: "remove" as const },
        { ...newSecretRow("OLD"), value: "again" },
      ],
    };
    expect(toConnectionPatch(edited, stdioConnection)).toEqual({
      config: { args: ["-y", "server", "--verbose"], env: { GITHUB_TOKEN: "new", OLD: "again" } },
    });
  });

  test("an edited web address replaces the saved one; an empty one keeps it", () => {
    const form = formFromConnection(httpConnection);
    expect(toConnectionPatch({ ...form, name: "Linear 2" }, httpConnection)).toEqual({
      name: "Linear 2",
    });
    expect(
      toConnectionPatch({ ...form, url: "https://new.example.com/mcp" }, httpConnection),
    ).toEqual({ config: { url: "https://new.example.com/mcp" } });
  });

  test("core paths map to fields", () => {
    expect(connectionFieldOf("config.url")).toBe("url");
    expect(connectionFieldOf("config.env.TOKEN")).toBe("secrets");
    expect(connectionFieldOf("config.args.3")).toBe("args");
    expect(connectionFieldOf("transport")).toBeNull();
  });
});

describe("engine form", () => {
  test("the id comes from the name's Latin letters and digits", () => {
    expect(engineIdFromName("My Agent 2")).toBe("my-agent-2");
    expect(engineIdFromName("  Café  Bot!")).toBe("cafe-bot");
    expect(engineIdFromName("a".repeat(60))).toHaveLength(40);
  });

  test("a name with none, or a reserved id, gets a generated id that stays the same", () => {
    const idRule = /^[a-z0-9][a-z0-9-]{0,39}$/;
    for (const name of ["Ватага", "---", "!!!", "Fake", "fake!"]) {
      const id = engineIdFromName(name);
      expect(id).toMatch(idRule);
      expect(id).toStartWith("engine-");
      expect(engineIdFromName(name)).toBe(id);
    }
    expect(engineIdFromName("Ватага")).not.toBe(engineIdFromName("Чайка"));
    expect(validateEngineForm({ name: "Ватага", command: "x", args: "" })).toEqual({});
    expect(validateEngineForm({ name: "!!", command: "x", args: "" })).toEqual({});
  });

  test("a clash names the engine that has the id", () => {
    const claude = sampleEngine("claude-code", { label: "Claude Code" });
    expect(engineClashError(engineIdFromName("Claude  code!"), [claude])).toBe(
      "This name clashes with the engine “Claude Code”. Pick another name.",
    );
    expect(engineClashError("gone", [claude])).toBe(
      "An engine with this name already exists. Pick another name.",
    );
  });

  test("validates and builds the request", () => {
    expect(validateEngineForm({ name: "", command: "", args: "" })).toEqual({
      name: "Give the engine a name.",
      command: "Enter the program that starts the engine.",
    });
    expect(toCustomEngine({ name: "Local Agent", command: " agent ", args: "--acp\n" })).toEqual({
      id: "local-agent",
      label: "Local Agent",
      command: "agent",
      args: ["--acp"],
      env: {},
    });
  });

  test("an argument with an invisible character is refused, naming it", () => {
    const form = { name: "Local", command: "agent", args: "--acp\n--mo\u200bde" };
    expect(validateEngineForm(form).args).toBe(
      "Argument 2: Remove the invisible character U+200B (zero width space) at position 5.",
    );
  });

  test("a saved engine whose argument today's check refuses gets a warning", () => {
    const custom = (args: string[]) =>
      sampleEngine("old", { builtin: false, launch: { command: "old", args } });
    expect(argsWarning(custom(["--acp", "--mo\u202ede"]))).toBe(
      "Argument 2: Remove the invisible character U+202E (right-to-left override) at position 5.",
    );
    expect(argsWarning(custom(["--acp"]))).toBeNull();
  });
});

describe("project form", () => {
  test("a path must be absolute or under the home folder", () => {
    expect(pathError("")).not.toBeNull();
    expect(pathError("code/app")).toBe("Use the full path, starting with / or ~/.");
    expect(pathError("~/code/app")).toBeNull();
    expect(pathError("/srv/app")).toBeNull();
    expect(pathError("C:\\code\\app")).toBeNull();
  });

  test("commands are one line", () => {
    expect(commandError("bun install\nbun test")).toBe("Use one line.");
    expect(commandError("bun test")).toBeNull();
    expect(commandError("")).toBeNull();
  });

  test("an edit sends only what changed; an emptied command is removed", () => {
    const project = {
      id: "prj000000001",
      name: "Acme",
      path: "/srv/acme",
      setupCommand: "bun install",
      checkCommand: null,
      createdAt: NOW,
    };
    const form = { name: "Acme", setupCommand: "bun install", checkCommand: "" };
    expect(toProjectPatch(form, project)).toBeNull();
    expect(
      toProjectPatch({ ...form, setupCommand: "  ", checkCommand: "bun test" }, project),
    ).toEqual({ setupCommand: null, checkCommand: "bun test" });
    expect(validateProjectForm({ ...form, name: " " }).name).toBe("Give the project a name.");
  });

  test("the patch is against the project the form was filled from, not the live one", () => {
    const base = {
      id: "prj000000001",
      name: "Acme",
      path: "/srv/acme",
      setupCommand: null,
      checkCommand: "bun run old",
      createdAt: NOW,
    };
    // Another window changed the check command; here only the name was edited.
    const live = { ...base, checkCommand: "bun run new" };
    const form = { ...formFromProject(base), name: "Acme renamed" };
    expect(toProjectPatch(form, base)).toEqual({ name: "Acme renamed" });
    expect(toProjectPatch(formFromProject(live), base)).toEqual({ checkCommand: "bun run new" });
  });
});

describe("settings location", () => {
  test("reads and writes the section and project", () => {
    expect(readSettingsLocation(new URLSearchParams(""))).toEqual({
      section: "general",
      projectId: null,
    });
    expect(readSettingsLocation(new URLSearchParams("section=nope"))).toEqual({
      section: "general",
      projectId: null,
    });
    expect(readSettingsLocation(new URLSearchParams("section=projects&project=p1"))).toEqual({
      section: "projects",
      projectId: "p1",
    });
    expect(readSettingsLocation(new URLSearchParams("section=engines&project=p1")).projectId).toBe(
      null,
    );
    expect(settingsHref("projects", "p1")).toBe("/settings?section=projects&project=p1");
    expect(settingsHref("engines", "p1")).toBe("/settings?section=engines");
  });
});
