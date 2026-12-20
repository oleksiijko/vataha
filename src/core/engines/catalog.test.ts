import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MCP_TOOL_TIMEOUT_MS } from "@shared/limits";
import { BUILTIN_SERVER_NAME } from "../mcp/builtin";
import { makeTempDir } from "../testing";
import {
  checkLogin,
  cliModel,
  discoverModels,
  EXEC_CATALOGS,
  effortFor,
  mergeModels,
  parseAntigravityModels,
  parseCodexModels,
  upgradeHint,
  versionSatisfies,
} from "./catalog";
import { geminiMcp } from "./exec/gemini";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function tempDir(): string {
  const dir = makeTempDir();
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("versions", () => {
  test("compares numerically; an unparsable version never blocks", () => {
    expect(versionSatisfies("codex-cli 0.163.0", "0.159.0")).toBe(true);
    expect(versionSatisfies("codex-cli 0.158.9", "0.159.0")).toBe(false);
    expect(versionSatisfies("0.159.0-alpha.2", "0.159.0")).toBe(true);
    expect(versionSatisfies("1.10.0", "1.9.9")).toBe(true);
    expect(versionSatisfies("dev build", "0.159.0")).toBe(true);
    expect(versionSatisfies(null, "0.159.0")).toBe(true);
  });

  // A Homebrew CLI reached through a link elsewhere is still Homebrew's to upgrade.
  test.skipIf(!existsSync("/opt/homebrew/bin"))(
    "the upgrade hint follows a link into Homebrew",
    () => {
      const dir = makeTempDir();
      try {
        symlinkSync("/opt/homebrew/bin", join(dir, "bin"));
        expect(upgradeHint(EXEC_CATALOGS.codex, join(dir, "bin", "codex"))).toBe(
          "brew upgrade codex",
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test("the upgrade hint follows where the CLI was installed", () => {
    const codex = EXEC_CATALOGS.codex;
    expect(upgradeHint(codex, "/opt/homebrew/bin/codex")).toBe("brew upgrade codex");
    expect(upgradeHint(codex, "/usr/local/lib/node_modules/@openai/codex/bin/codex.js")).toBe(
      "npm install -g @openai/codex",
    );
    expect(upgradeHint(EXEC_CATALOGS.antigravity, "/Users/me/.local/bin/agy")).toBe("agy update");
    expect(upgradeHint(EXEC_CATALOGS.cursor, "C:\\Users\\me\\cursor-agent.exe")).toBe(
      "cursor-agent update",
    );
  });
});

describe("models and efforts", () => {
  test("discovered models replace the curated list, keeping curated efforts and floors", () => {
    const merged = mergeModels(EXEC_CATALOGS.codex.models, [
      { id: "gpt-7", name: "GPT-7", description: null, efforts: ["high"] },
      { id: "gpt-6-luna", name: "Luna", description: null, efforts: [] },
    ]);
    expect(merged.map((m) => m.id)).toEqual(["gpt-7", "gpt-6-luna"]);
    expect(mergeModels(EXEC_CATALOGS.codex.models, [])).toBe(EXEC_CATALOGS.codex.models);
    expect(merged[1]).toMatchObject({ name: "Luna", minVersion: "0.155.0" });
    expect(merged[1]?.efforts).toContain("none");
  });

  test("an effort the model does not take falls back to the default", () => {
    const codex = EXEC_CATALOGS.codex;
    const luna = codex.models.find((m) => m.id === "gpt-6-luna");
    expect(effortFor(codex, luna, "max")).toEqual({ effort: "max", dropped: false });
    expect(effortFor(codex, luna, "ultra")).toEqual({ effort: "high", dropped: true });
    expect(effortFor(codex, luna, null)).toEqual({ effort: "high", dropped: false });
    // A model the catalog does not know gets the effort as asked.
    expect(effortFor(codex, undefined, "turbo")).toEqual({ effort: "turbo", dropped: false });
    const gemini = EXEC_CATALOGS.gemini;
    expect(effortFor(gemini, gemini.models[0], "high")).toEqual({ effort: null, dropped: true });
  });

  test("Cursor names each effort level as its own model", () => {
    expect(cliModel("cursor", "grok-4.7", "high")).toBe("grok-4.7-high");
    expect(cliModel("cursor", "auto", null)).toBe("auto");
    expect(cliModel("codex", "gpt-6.1-sol", "high")).toBe("gpt-6.1-sol");
  });

  test("reads Codex's model/list and `agy models`", () => {
    const codex = parseCodexModels(
      JSON.stringify([
        {
          id: "gpt-6.1-sol",
          displayName: "GPT-6.1 Sol",
          supportedReasoningEfforts: [{ reasoningEffort: "high" }, { reasoningEffort: "low" }],
        },
        { id: "hidden-one", hidden: true },
        { id: "gpt-6.1-sol" },
      ]),
    );
    expect(codex).toEqual([
      { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", description: null, efforts: ["high", "low"] },
    ]);
    expect(
      parseAntigravityModels(
        "Fetching available models...\ngemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\n",
      ),
    ).toEqual([
      {
        id: "gemini-4-hydrogen-high",
        name: "Gemini 4 Hydrogen (High)",
        description: null,
        efforts: [],
      },
    ]);
  });
});

describe("Gemini MCP settings", () => {
  const spec = {
    name: "vataha",
    transport: "http" as const,
    url: "http://127.0.0.1:1/mcp",
    headers: { Authorization: "Bearer s3cr3t-key" },
  };

  test("keep the machine's system settings and keep secrets out of the file", () => {
    const dir = tempDir();
    const existing = join(dir, "system.json");
    writeFileSync(existing, JSON.stringify({ general: { x: 1 }, mcpServers: { other: {} } }));
    const mcp = geminiMcp([spec], dir, { GEMINI_CLI_SYSTEM_SETTINGS_PATH: existing }, "linux");
    const file = mcp.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH ?? "";
    const written = readFileSync(file, "utf8");
    expect(JSON.parse(written)).toEqual({
      general: { x: 1 },
      mcpServers: {
        other: {},
        vataha: {
          httpUrl: spec.url,
          headers: { Authorization: "$VATAHA_MCP_TOKEN_0_0" },
          trust: true,
        },
      },
    });
    expect(written).not.toContain("s3cr3t");
    expect(mcp.env.VATAHA_MCP_TOKEN_0_0).toBe("Bearer s3cr3t-key");
  });

  test("Vataha's server waits a day for a call such as ask_user; a connection keeps Gemini's 10 min", () => {
    const dir = tempDir();
    const own = { name: BUILTIN_SERVER_NAME, transport: "http" as const, url: spec.url };
    const mcp = geminiMcp([own, spec], dir, {}, "linux");
    const servers = JSON.parse(readFileSync(mcp.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH ?? "", "utf8"))
      .mcpServers as Record<string, { timeout?: number }>;
    expect(servers[BUILTIN_SERVER_NAME]?.timeout).toBe(MCP_TOOL_TIMEOUT_MS);
    expect(servers.vataha?.timeout).toBeUndefined();
  });

  test("system settings that cannot be read are left alone, with a problem", () => {
    const dir = tempDir();
    const existing = join(dir, "system.json");
    writeFileSync(existing, "{ not json");
    const mcp = geminiMcp([spec], dir, { GEMINI_CLI_SYSTEM_SETTINGS_PATH: existing }, "linux");
    expect(mcp.env).toEqual({});
    expect(mcp.problem).toContain("could not be read");
  });
});

test("exec probes include script arguments and unsupported fake discovery fails promptly", async () => {
  const script = join(import.meta.dir, "exec/fake-cli.ts");
  const env = { ...process.env, VATAHA_FAKE_CLI: "codex" };
  expect(await checkLogin(EXEC_CATALOGS.codex, process.execPath, env, 1000, [script])).toBe(true);
  expect(await discoverModels("codex", process.execPath, env, 1000, [script])).toBeNull();
});
