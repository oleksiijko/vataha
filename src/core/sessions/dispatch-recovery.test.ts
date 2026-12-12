import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { createBus } from "../bus";
import { openDatabase } from "../db/db";
import { createEngineRegistry, fakeEngine } from "../engines/registry";
import { bunChildArgs } from "../platform/bun-child";
import { OWN_PROCESS_GROUP, stopOnCoreExit, stopProcessTree } from "../platform/process";
import { makeTempDir } from "../testing";
import { headOf } from "../workspaces/git";
import { makeRepo } from "../workspaces/test-repo";
import { createSessionManager, markInterruptedTurns } from "./session-manager";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

for (const { point, answer } of [
  { point: "before-launch", answer: null },
  { point: "frozen-launch", answer: null },
  { point: "after-spawn", answer: null },
  { point: "after-send", answer: "Resend message" },
  { point: "after-send", answer: "Discard message" },
  { point: "after-ack", answer: null },
  { point: "before-send", answer: "Resend message" },
  { point: "before-ack", answer: "Resend message" },
] as const) {
  test(`held prompt recovery after a process crash at ${point} (${answer ?? "automatic"})`, async () => {
    const dataDir = makeTempDir();
    const repo = await makeRepo();
    cleanups.push(() => {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    });
    const initial = await headOf(repo);
    const child = Bun.spawn(
      [
        process.execPath,
        ...bunChildArgs(dataDir),
        join(import.meta.dir, "prompt-crash-child.ts"),
        dataDir,
        repo,
        point,
      ],
      {
        cwd: repo,
        env: { ...process.env, VATAHA_DATA_DIR: dataDir },
        stdout: "pipe",
        stderr: "pipe",
        detached: OWN_PROCESS_GROUP,
      },
    );
    const forget = stopOnCoreExit(child);
    try {
      const [code, stderr] = await Promise.all([
        child.exited,
        new Response(child.stderr).text(),
        new Response(child.stdout).text(),
      ]);
      expect(stderr).toBe("");
      expect(code).toBe(77);
    } finally {
      await stopProcessTree(child);
      forget();
    }
    const db = openDatabase(dataDir);
    const bus = createBus();
    const engines = createEngineRegistry({ db, bus, builtins: [fakeEngine()] });
    const receiptFile = join(dataDir, "received.jsonl");
    const received = () =>
      existsSync(receiptFile)
        ? readFileSync(receiptFile, "utf8")
            .trim()
            .split(/\r?\n/)
            .map((line) => z.array(z.string()).parse(JSON.parse(line)).join(" | "))
        : [];
    const replays: boolean[] = [];
    const create = () =>
      createSessionManager({
        db,
        bus,
        engines,
        dataDir,
        beforeTurn: async (_session, _fresh, replay) => {
          replays.push(replay);
          return null;
        },
        launchExtras: () => ({ args: [], env: { VATAHA_FAKE_PROMPT_LOG: receiptFile } }),
      });
    let manager = create();
    cleanups.push(async () => {
      await manager.stopAll();
      await engines.dispose();
      db.close();
    });
    markInterruptedTurns(db, bus);
    const sessionId = readFileSync(join(dataDir, "session-id"), "utf8");
    const expected: [string, string] = [
      "echo-prompt\nFIRST_HELD_INPUT",
      "echo-prompt\nSECOND_HELD_INPUT",
    ];
    const context = "ORIGINAL_CONTEXT\n\n";
    const delivered: [string, string] = [
      `PERSISTED_INSTRUCTIONS | ${context}${expected[0]}`,
      expected[1],
    ];
    // Before launch no full text blocks have been persisted yet.
    if (point === "before-launch") delivered[0] = `PERSISTED_INSTRUCTIONS | ${expected[0]}`;
    expect(manager.queuedTexts(sessionId)).toEqual(
      point === "after-ack" ? expected.slice(1) : expected,
    );
    const ready = manager.recoverDispatches();
    expect(manager.recoverDispatches()).toEqual([]);
    if (answer) {
      expect(ready).toEqual([]);
      expect(received()).toEqual(point === "before-send" ? [] : delivered.slice(0, 1));
      const questions = () =>
        manager
          .pageItems(sessionId, { limit: 500 })
          .items.filter((item) => item.kind === "question");
      expect(questions()).toHaveLength(1);
      const question = questions()[0];
      if (!question) throw new Error("Missing dispatch decision");
      expect(question.status).toBe("pending");
      expect(question.text).toContain(expected[0] ?? "");
      // Reopening the manager must reuse the persisted question and dispatch, not resend.
      await manager.stopAll();
      manager = create();
      expect(manager.recoverDispatches()).toEqual([]);
      expect(questions()).toHaveLength(1);
      expect(manager.queuedTexts(sessionId)).toEqual(expected);
      expect(received()).toEqual(point === "before-send" ? [] : delivered.slice(0, 1));
      manager.answerQuestion(question.requestId, answer);
    } else {
      expect(ready.map((session) => session.id)).toEqual([sessionId]);
      manager.release(sessionId);
    }
    const deadline = Date.now() + 10_000;
    while (manager.isBusy(sessionId)) {
      if (Date.now() > deadline) throw new Error("Recovered dispatches did not complete");
      await Bun.sleep(10);
    }
    expect(received()).toEqual(
      answer === "Resend message"
        ? [...(point === "before-send" ? [] : [delivered[0]]), ...delivered]
        : delivered,
    );
    if (answer === "Resend message") expect(replays).toEqual([true, false]);
    expect(manager.queuedTexts(sessionId)).toEqual([]);
    expect(manager.recoverDispatches()).toEqual([]);
    expect(db.query("SELECT id FROM session_prompts").all()).toEqual([]);
    expect(await headOf(repo)).toBe(initial);
  }, 20_000);
}
