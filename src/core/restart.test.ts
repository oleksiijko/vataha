import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { agentSchema, itemsPageSchema, projectSchema, taskSchema } from "@shared/contracts";
import { z } from "zod";
import { getTaskSession, listTurns } from "./db/rows";
import { killProcess, OWN_PROCESS_GROUP, stopProcessTree } from "./platform/process";
import { makeTempDir } from "./testing";

async function eventually<T>(read: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) return value;
    await Bun.sleep(20);
  }
  throw new Error("The core did not reach the expected state");
}

async function boot(dataDir: string) {
  const ready = join(dataDir, "ready.json");
  rmSync(ready, { force: true });
  const proc = Bun.spawn(
    [process.execPath, "--no-env-file", join(import.meta.dir, "fixtures/restart-core.ts")],
    {
      env: { ...process.env, VATAHA_DATA_DIR: dataDir, VATAHA_FAKE_ENGINE: "1" },
      detached: OWN_PROCESS_GROUP,
      stdout: "ignore",
      stderr: "pipe",
    },
  );
  const errors = new Response(proc.stderr).text();
  try {
    await eventually(async () => {
      if (proc.exitCode !== null) throw new Error(await errors);
      return existsSync(ready) ? true : undefined;
    });
    const { url } = z.object({ url: z.url() }).parse(JSON.parse(readFileSync(ready, "utf8")));
    const token = readFileSync(join(dataDir, "token"), "utf8").trim();
    return {
      proc,
      async api(path: string, body?: unknown): Promise<unknown> {
        const response = await fetch(`${url}${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
        const text = await response.text();
        return text ? JSON.parse(text) : null;
      },
      async stop() {
        const exitedOnItsOwn = proc.exitCode !== null || proc.signalCode !== null;
        await stopProcessTree(proc, 2_000);
        const stderr = await errors;
        // taskkill /F always leaves exit code 1 on Windows, so only an exit before stop() or a
        // failing POSIX shutdown (an exit code without a signal) means the core broke.
        const failedShutdown = process.platform !== "win32" && !proc.signalCode;
        if (proc.exitCode && (exitedOnItsOwn || failedShutdown)) throw new Error(stderr);
      },
    };
  } catch (error) {
    await stopProcessTree(proc, 0);
    await errors;
    throw error;
  }
}

for (const crash of [false, true]) {
  test(`a ${crash ? "killed" : "cleanly stopped"} core resumes every unfinished engine turn honestly`, async () => {
    const dataDir = makeTempDir("vataha-restart-");
    const folders: string[] = [];
    let core: Awaited<ReturnType<typeof boot>> | undefined;
    try {
      core = await boot(dataDir);
      const tasks: string[] = [];
      for (const [name, engineId, prompt, waiting] of [
        ["permission", "fake", "permission: Update packages", "permission"],
        ["question", "fake", 'mcp:ask_user {"question":"Which version?"}', "question"],
        ["mid-turn", "fake", "reply: started\ndelay: 60000", "agent_message"],
        ["exec", "fake-codex", "tool: started\ndelay: 60000", "tool_call"],
      ] as const) {
        const folder = makeTempDir("vataha-restart-project-");
        folders.push(folder);
        const project = projectSchema.parse(await core.api("/api/projects", { path: folder }));
        const agent = agentSchema.parse(
          await core.api("/api/agents", {
            name,
            engineId,
            autonomy: name === "permission" ? "ask" : "free",
          }),
        );
        const task = taskSchema.parse(
          await core.api("/api/tasks", {
            projectId: project.id,
            agentId: agent.id,
            prompt,
            isolation: "none",
          }),
        );
        tasks.push(task.id);
        await core.api(`/api/tasks/${task.id}/start`, {});
        const running = core;
        await eventually(async () => {
          const items = itemsPageSchema.parse(
            await running.api(`/api/tasks/${task.id}/items`),
          ).items;
          if (items.some((item) => item.kind === "notice" && item.level === "error")) {
            throw new Error(`${name}: ${JSON.stringify(items)}`);
          }
          return items.some((item) => item.kind === waiting) ? true : undefined;
        });
      }
      if (crash) await killProcess(core.proc);
      else await core.stop();
      core = await boot(dataDir);
      const recovered = z.array(taskSchema).parse(await core.api("/api/tasks"));
      const db = new Database(join(dataDir, "vataha.sqlite"), { readonly: true });
      try {
        for (const id of tasks) {
          const items = itemsPageSchema.parse(await core.api(`/api/tasks/${id}/items`)).items;
          const delivery = items.find(
            (item) =>
              item.kind === "question" &&
              item.purpose === "delivery_review" &&
              item.status === "pending",
          );
          expect(recovered.find((task) => task.id === id)).toMatchObject({
            status: "needs_you",
            attention: { kind: delivery ? "question" : "interrupted" },
            activity: null,
          });
          const session = getTaskSession(db, id);
          if (!session) throw new Error("Missing recovered session");
          expect(listTurns(db, session.id).map((turn) => turn.status)).toEqual(["interrupted"]);
          const uncertain = db
            .query("SELECT 1 FROM session_prompts WHERE session_id=?1 AND state='sending'")
            .get(session.id);
          expect(Boolean(delivery)).toBe(Boolean(uncertain));
          if (delivery?.kind === "question") {
            expect(delivery.options).toEqual(["Resend message", "Discard message"]);
            await core.api(`/api/questions/${delivery.requestId}/answer`, {
              answer: "Discard message",
            });
          }
          const question = items.find(
            (item) =>
              item.kind === "question" &&
              item.purpose !== "delivery_review" &&
              item.status === "pending",
          );
          if (question?.kind === "question")
            await core.api(`/api/questions/${question.requestId}/answer`, {
              answer: "Use version 2",
            });
          else await core.api(`/api/tasks/${id}/continue`, {});
        }
      } finally {
        db.close();
      }
      const restarted = core;
      await eventually(async () => {
        const after = z.array(taskSchema).parse(await restarted.api("/api/tasks"));
        // Both the original question and interrupted work can start real turns after review.
        const db = new Database(join(dataDir, "vataha.sqlite"), { readonly: true });
        try {
          return tasks.every((id) => {
            const session = getTaskSession(db, id);
            return session && listTurns(db, session.id).at(-1)?.status === "completed";
          }) && after.filter((task) => task.status === "review").length === 4
            ? true
            : undefined;
        } finally {
          db.close();
        }
      });
    } finally {
      await core?.stop();
      rmSync(dataDir, { recursive: true, force: true });
      for (const folder of folders) rmSync(folder, { recursive: true, force: true });
    }
  }, 45_000);
}
