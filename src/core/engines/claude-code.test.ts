import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { EngineStatus } from "@shared/contracts";
import pkg from "../../../package.json" with { type: "json" };
import { claudeCodeLaunch, claudeCodeStatus } from "./claude-code";
import { builtinEngines } from "./registry";

const claude = () => {
  const entry = builtinEngines({}).find((e) => e.definition.id === "claude-code");
  if (!entry) throw new Error("no Claude Code engine");
  return entry.definition;
};
const status = (version: string | null): EngineStatus => ({
  installed: true,
  version,
  problem: null,
  loggedIn: null,
  notice: null,
  checkedAt: 0,
});
const withOwnClaude = () => {
  const definition = claude();
  return {
    ...definition,
    launch: {
      ...definition.launch,
      env: { ...definition.launch.env, CLAUDE_CODE_EXECUTABLE: "/usr/local/bin/claude" },
    },
  };
};

describe("Claude Code", () => {
  test("runs the renamed adapter and names Vataha to Anthropic, never as the entrypoint", () => {
    const { launch } = claude();
    const entry = launch.args[0] ?? "";
    expect(entry).toEndWith(join("@agentclientprotocol", "claude-agent-acp", "dist", "index.js"));
    expect(existsSync(entry)).toBe(true);
    expect(launch.env?.CLAUDE_AGENT_SDK_CLIENT_APP).toBe(`vataha/${pkg.version}`);
    expect(launch.env).not.toHaveProperty("CLAUDE_CODE_ENTRYPOINT");
  });

  test("says when an API key in the environment takes over the billing", () => {
    expect(claudeCodeStatus(claude(), status("2.1.341 (Claude Code)"), {}).notice).toBeNull();
    expect(
      claudeCodeStatus(claude(), status("2.1.341 (Claude Code)"), { ANTHROPIC_API_KEY: "" }).notice,
    ).toBeNull();
    expect(
      claudeCodeStatus(claude(), status("2.1.341 (Claude Code)"), { ANTHROPIC_API_KEY: "sk-x" })
        .notice,
    ).toBe(
      "ANTHROPIC_API_KEY is set, so Claude Code bills that key at API rates instead of your Claude plan.",
    );
    expect(
      claudeCodeStatus(claude(), status("2.1.341 (Claude Code)"), { ANTHROPIC_AUTH_TOKEN: "t" })
        .notice,
    ).toBe(
      "ANTHROPIC_AUTH_TOKEN is set, so Claude Code bills that key at API rates instead of your Claude plan.",
    );
  });

  test("runs the user's claude only when it is new enough for the adapter, and says so", () => {
    const definition = withOwnClaude();
    expect(claudeCodeLaunch(definition.launch, "2.1.341 (Claude Code)").env).toHaveProperty(
      "CLAUDE_CODE_EXECUTABLE",
    );
    const old = claudeCodeLaunch(definition.launch, "2.1.302 (Claude Code)");
    expect(old.env).not.toHaveProperty("CLAUDE_CODE_EXECUTABLE");
    expect(old.env?.CLAUDE_AGENT_SDK_CLIENT_APP).toBe(`vataha/${pkg.version}`);
    expect(claudeCodeLaunch(definition.launch, null).env).not.toHaveProperty(
      "CLAUDE_CODE_EXECUTABLE",
    );
    expect(claudeCodeStatus(definition, status("2.1.302 (Claude Code)"), {}).notice).toContain(
      "older than the 2.1.328",
    );
    expect(claudeCodeStatus(definition, status("2.1.341 (Claude Code)"), {}).notice).toBeNull();
  });
});
