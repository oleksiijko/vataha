import { expect, test } from "bun:test";
import { describeRule, formatLimit, rulesCannotStop } from "./config-display";

test("rules name the scope, decision and wildcard without hiding its reach", () => {
  expect(
    describeRule({
      scope: { agent: "Mira" },
      match: { command: ["bun", "test", "*"] },
      decision: "allow",
    }),
  ).toBe("Allow the command `bun test` with any arguments after it for Mira");
  expect(
    describeRule({ scope: {}, match: { kind: "edit", path: "src/**" }, decision: "deny" }),
  ).toBe("Refuse edit requests on src/** for every agent");
});

test("limits retain units and distinguish off from zero", () => {
  expect(formatLimit("taskTokenBudget", null)).toBe("off");
  expect(formatLimit("checkRounds", 0)).toBe("0");
  expect(formatLimit("taskTokenBudget", 10000)).toBe("10,000 tokens");
  expect(formatLimit("checkTimeoutMs", 60000)).toBe("1 min");
  expect(formatLimit("checkTimeoutMs", 10000)).toBe("10 s");
  expect(rulesCannotStop("Codex")).toBe(
    "Codex does not ask before acting, so this project's rules cannot stop it.",
  );
});
