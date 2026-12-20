import { expect, test } from "bun:test";
import { failureSummary } from "./engine-session";

test("triage classifies failures without copying arbitrary credentials or control characters", () => {
  const secret = "unrecognizable-private-value";
  for (const [reason, expected] of [
    ["HTTP 401 Authentication failed", "could not sign in"],
    ["this login reached its time limit and cannot be renewed", "claude auth login"],
    ["Too many requests (429)", "rate limit"],
    ["ETIMEDOUT", "timed out"],
    ["ECONNRESET", "connection to the engine failed"],
    ["process exited with code 1", "stopped unexpectedly"],
    ["IneligibleTierError", "Google no longer serves"],
    [
      "The requested model is not supported when using Codex with a ChatGPT account.",
      "Command line",
    ],
    ['{"code":"model_not_found"}', "Choose another model"],
    ["unexpected response", "could not finish the turn"],
  ]) {
    const summary = failureSummary(
      `${reason}\n\x1b[31m Authorization: Bearer ${secret}\x00\u202e\nhttps://user:${secret}@host/?token=${secret}`,
    );
    expect(summary).toContain(expected ?? "");
    expect(summary.length).toBeLessThanOrEqual(180);
    expect(summary).not.toMatch(/\p{C}|\n/gu);
    expect(summary).not.toContain(secret);
    expect(failureSummary(summary)).toBe(summary);
  }
  expect(failureSummary(secret.repeat(100))).not.toContain(secret);
});
