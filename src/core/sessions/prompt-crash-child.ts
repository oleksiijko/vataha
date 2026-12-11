// Fault fixture run in its own process by dispatch-recovery.test.ts.
import { spyOn } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { createBus } from "../bus";
import { openDatabase } from "../db/db";
import { AcpSession } from "../engines/acp-session";
import { createEngineRegistry, fakeEngine } from "../engines/registry";
import { createSessionManager } from "./session-manager";

const [dataDir, repo, point] = z
  .tuple([
    z.string().min(1),
    z.string().min(1),
    z.enum([
      "before-launch",
      "frozen-launch",
      "after-spawn",
      "after-send",
      "after-ack",
      "before-send",
      "before-ack",
    ]),
  ])
  .parse(process.argv.slice(2));
const db = openDatabase(dataDir);
const bus = createBus();
const engines = createEngineRegistry({ db, bus, builtins: [fakeEngine()] });
const gate = Promise.withResolvers<void>();
function crash(): never {
  writeFileSync(
    join(dataDir, "checkpoint.json"),
    JSON.stringify({
      point,
      queue: db.query("SELECT input FROM session_prompts ORDER BY id").all(),
      turns: db.query("SELECT status FROM turns").all(),
    }),
  );
  // A process exit leaves SQLite to recover its actual transaction/WAL state.
  process.exit(77);
}
const prompt = AcpSession.prototype.prompt;
spyOn(AcpSession.prototype, "prompt").mockImplementation(async function (this: AcpSession, texts) {
  if (point === "before-send") crash();
  const result = await prompt.call(this, texts);
  if (point === "before-ack") crash();
  return result;
});
const manager = createSessionManager({
  db,
  bus,
  engines,
  dataDir,
  beforeTurn: async () => {
    await gate.promise;
    if (point === "before-launch") crash();
    return "ORIGINAL_CONTEXT";
  },
  launchExtras: () => {
    return { args: [], env: { VATAHA_FAKE_PROMPT_LOG: join(dataDir, "received.jsonl") } };
  },
  // Extras are now frozen at creation; crash when the prepared dispatch opens that launch.
  mcpServersFor: () => {
    if (point === "frozen-launch") crash();
    return [];
  },
  preambleContext: async () => {
    if (point === "after-spawn") crash();
    return null;
  },
});
bus.on("item.upsert", ({ item }) => {
  if (point === "after-send" && item.kind === "agent_message") crash();
});
bus.on("turn.updated", ({ turn }) => {
  if (point === "after-ack" && turn.status === "completed") crash();
});
const session = manager.create({
  kind: "task",
  taskId: null,
  engineId: "fake",
  cwd: repo,
  model: null,
  engineMode: null,
  autonomy: "free",
  role: "crew",
  preamble: "PERSISTED_INSTRUCTIONS",
});
writeFileSync(join(dataDir, "session-id"), session.id);
await manager.prompt(session.id, {
  text: "echo-prompt\nFIRST_HELD_INPUT",
  shown: null,
  origin: "user",
});
await manager.prompt(session.id, {
  text: "echo-prompt\nSECOND_HELD_INPUT",
  shown: null,
  origin: "user",
});
gate.resolve();
setTimeout(() => {
  throw new Error(`The ${point} checkpoint was not reached`);
}, 15_000);
