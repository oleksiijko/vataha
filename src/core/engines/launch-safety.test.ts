import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentSchema, engineSchema } from "@shared/contracts";
import { getSession, getTurn } from "../db/rows";
import { startTestCore } from "../testing";
import { engineEnvironment } from "./environment";

const INJECTION_KEYS = [
  "BUN_OPTIONS",
  "NODE_OPTIONS",
  "NODE_PATH",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "LD_AUDIT",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "PYTHONPATH",
  "PYTHONHOME",
  "PYTHONSTARTUP",
  "RUBYOPT",
  "RUBYLIB",
  "PERL5OPT",
  "PERL5LIB",
  "JAVA_TOOL_OPTIONS",
  "JDK_JAVA_OPTIONS",
  "_JAVA_OPTIONS",
  "BASH_ENV",
  "ENV",
];

test("runtime injection is removed from inherited and overridden engine environments", () => {
  const injection = Object.fromEntries(
    INJECTION_KEYS.flatMap((key) => [
      [key, "fixture"],
      [key.toLowerCase(), "fixture"],
    ]),
  );
  for (const env of [engineEnvironment({}, injection), engineEnvironment({ env: injection }, {})]) {
    expect(env).toEqual({});
  }
  expect(engineEnvironment({ env: { KEEP_ME: "saved" } }, { KEEP_ME: "inherited" })).toEqual({
    KEEP_ME: "saved",
  });
});

for (const engineId of ["fake", "fake-codex"]) {
  test(`${engineId} ignores saved runtime preloads on start and resume`, async () => {
    const previous = process.env.VATAHA_FAKE_ENGINE;
    process.env.VATAHA_FAKE_ENGINE = "1";
    const core = await startTestCore();
    try {
      const marker = join(core.config.dataDir, "preload-ran");
      const script = join(core.config.dataDir, "preload.ts");
      writeFileSync(
        script,
        `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "ran");`,
      );
      const account = engineSchema.parse(
        await (
          await core.api("/api/engines/accounts", {
            method: "POST",
            body: JSON.stringify({ engineId, name: "Work" }),
          })
        ).json(),
      );
      const agent = agentSchema.parse(
        await (
          await core.api("/api/agents", {
            method: "POST",
            body: JSON.stringify({ name: "Work Agent", engineId: account.id }),
          })
        ).json(),
      );
      expect(
        (
          await core.api(`/api/agents/${agent.id}/launch`, {
            method: "PATCH",
            body: JSON.stringify({
              expectedRevision: agent.revision,
              env: { BUN_OPTIONS: `--preload=${script}` },
            }),
          })
        ).status,
      ).toBe(200);
      const sessions = core.services.sessions;
      const session = sessions.create({
        kind: "task",
        taskId: null,
        agentId: agent.id,
        engineId: account.id,
        cwd: core.config.dataDir,
        model: null,
        engineMode: null,
        autonomy: "ask",
        role: "crew",
        preamble: null,
      });
      for (let turn = 0; turn < 2; turn++) {
        const started = await sessions.prompt(session.id, { text: "reply: safe", origin: "user" });
        if (!("turnId" in started)) throw new Error("Expected a running turn");
        const deadline = Date.now() + 10_000;
        while (getTurn(core.db, started.turnId)?.status === "running" && Date.now() < deadline)
          await Bun.sleep(10);
        expect(getTurn(core.db, started.turnId)?.status).toBe("completed");
        expect(getSession(core.db, session.id)?.engineSessionId).toBeTruthy();
        expect(existsSync(marker)).toBe(false);
        await sessions.stop(session.id);
      }
    } finally {
      await core.dispose();
      if (previous === undefined) delete process.env.VATAHA_FAKE_ENGINE;
      else process.env.VATAHA_FAKE_ENGINE = previous;
    }
  });
}
