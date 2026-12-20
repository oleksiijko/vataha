#!/usr/bin/env bun
/** Opt in with --live. Uses three real turns in an empty project and a disposable core. */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { agentSchema, itemsPageSchema, projectSchema, taskSchema } from "@shared/contracts";
import { randomHex } from "@shared/ids";
import { createApiClient } from "../src/cli/client";
import { getTask } from "../src/core/db/rows";
import { builtinEngines } from "../src/core/engines/registry";
import { type Core, startCore } from "../src/core/main";

async function exercise(core: Core, path: string) {
  const api = createApiClient(core.port, core.token);
  const project = await api("POST", "/api/projects", projectSchema, { path });
  const claude = await api("POST", "/api/agents", agentSchema, {
    name: "Claude",
    engineId: "claude-code",
    autonomy: "ask",
  });
  const codex = await api("POST", "/api/agents", agentSchema, {
    name: "Codex",
    engineId: "codex",
    autonomy: "ask",
  });
  const task = await api("POST", "/api/tasks", taskSchema, {
    title: "Verify context transfer",
    prompt:
      "Read-only handoff test. Use no tools. Reply only READY unless a later user message asks for a verification code. Then return only that code.",
    projectId: project.id,
    agentId: claude.id,
    isolation: "none",
  });
  const base = `/api/tasks/${task.id}`;
  let previousSession: string | undefined;
  let reply = "";
  for (const target of [claude, codex, claude]) {
    const started = Date.now();
    const expected = previousSession ? randomHex(6) : "READY";
    if (!previousSession) {
      await api("POST", `${base}/start`, taskSchema);
    } else {
      const approved = await api("POST", `${base}/launch`, taskSchema, {
        expectedSessionId: previousSession,
        agentId: target.id,
        expectedRevision: target.revision,
        handoff: `Previous reply: ${reply}\nVerification code: ${expected}`,
      });
      await api("POST", `${base}/send`, taskSchema, {
        text: "Return only the verification code from the handoff reference. Use no tools.",
        expectedRevision: approved.revision,
      });
    }
    while (true) {
      const current = getTask(core.db, task.id);
      if (!current) throw new Error("The test task disappeared.");
      if (current.status === "needs_you")
        throw new Error(
          `${target.name} stopped for ${current.attention?.kind}. Check engine sign-in and quota.`,
        );
      if (
        current.status === "review" &&
        current.launch &&
        current.launch.sessionId !== previousSession
      ) {
        if (current.launch.agentId !== target.id || current.launch.engineId !== target.engineId)
          throw new Error(`The new session did not use ${target.name}.`);
        previousSession = current.launch.sessionId;
        break;
      }
      if (Date.now() - started > 120_000) throw new Error(`${target.name} timed out.`);
      await Bun.sleep(200);
    }
    const { items } = await api("GET", `${base}/items`, itemsPageSchema);
    const last = items.findLast(
      (item) =>
        item.sessionId === previousSession &&
        item.kind === "agent_message" &&
        !item.nativeSessionId,
    );
    if (last?.kind !== "agent_message" || last.text.trim() !== expected)
      throw new Error(`${target.name} did not return the exact expected reply.`);
    reply = last.text.trim();
    console.log(
      `PASS ${target.name} · ${expected === "READY" ? "initial reply" : "handoff code"} · ${Date.now() - started} ms`,
    );
  }
}

const { values } = parseArgs({ options: { live: { type: "boolean" } } });
if (!values.live || process.env.VATAHA_FAKE_ENGINE === "1")
  throw new Error(
    "For real Claude Code and Codex calls, unset VATAHA_FAKE_ENGINE and pass --live.",
  );

const root = mkdtempSync(join(tmpdir(), "vataha-handoff-"));
try {
  const path = join(root, "project");
  mkdirSync(path);
  const dataDir = join(root, "data");
  process.env.VATAHA_DATA_DIR = dataDir;
  const engines = builtinEngines().filter(
    ({ definition }) => definition.id === "claude-code" || definition.id === "codex",
  );
  const core = await startCore(
    {
      port: 0,
      dataDir,
      uiDir: null,
      devUiOrigin: null,
      githubApiUrl: "http://127.0.0.1:1",
    },
    { engines },
  );
  try {
    await exercise(core, path);
  } finally {
    await core.stop();
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
