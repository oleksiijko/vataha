import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DAY, HOUR, MINUTE, seeder } from "../src/core/advisor/test-kit";
import { openDatabase } from "../src/core/db/db";
import { insertRow, roomMemberToRow, roomToRow } from "../src/core/db/rows";
import { configFromEnv, serveUntilSignal } from "../src/core/main";
import { makeRepo } from "../src/core/workspaces/test-repo";
import { agentColorSchema } from "../src/shared/contracts";
import { newId } from "../src/shared/ids";

// Only history and the load fixture are seeded. Browser actions use the real HTTP core.
let repo: string | null = null;
try {
  if (!process.env.VATAHA_DATA_DIR || process.env.VATAHA_FAKE_ENGINE !== "1")
    throw new Error("Floor fixtures require a temporary data folder and fake engines.");
  const config = configFromEnv();
  mkdirSync(config.dataDir, { recursive: true });
  repo = await makeRepo();
  process.on("exit", () => {
    if (repo) rmSync(repo, { recursive: true, force: true });
  });
  const db = openDatabase(config.dataDir);
  try {
    const seed = seeder(db);
    const now = Date.now();
    seed.project({
      name: "Floor test project",
      path: repo,
      checkCommand: null,
      createdAt: now - 3 * DAY,
    });
    const history = seed.project({
      name: "Floor history",
      path: mkdtempSync(join(config.dataDir, "history-")),
      checkCommand: null,
      createdAt: now - 2 * DAY,
    });
    const mira = seed.agent({
      name: "Mira",
      color: "teal",
      createdAt: now - 30 * DAY,
      updatedAt: now,
    });
    for (let n = 0; n < 12; n++) {
      const start = now - (n + 1) * HOUR;
      const task = seed.task(history, mira, { title: `Finished work ${n + 1}`, createdAt: start });
      seed.path(task, [
        ["working", start],
        ["review", start + 4 * MINUTE],
        ["done", start + 5 * MINUTE],
      ]);
      seed.permission(task, start + MINUTE, "allow");
      seed.turn(task, { startedAt: start, endedAt: start + 4 * MINUTE });
    }
    seed.task(history, mira, { title: "Next review", createdAt: now });
    const load = seed.project({
      name: "Floor performance",
      path: mkdtempSync(join(config.dataDir, "load-")),
      checkCommand: null,
      createdAt: now - DAY,
    });
    for (let roomIndex = 0; roomIndex < 10; roomIndex++) {
      const room = {
        id: newId(),
        name: `Room ${roomIndex + 1}`,
        revision: 1,
        paused: false,
        pauseReason: null,
        pauseKind: null,
        createdAt: now,
      };
      insertRow(db, "rooms", roomToRow(room));
      for (let n = 0; n < 5; n++) {
        const index = roomIndex * 5 + n;
        const agent = seed.agent({
          name: `Crew ${String(index + 1).padStart(2, "0")}`,
          color: agentColorSchema.options[index % agentColorSchema.options.length] ?? "teal",
        });
        const task = seed.task(load, agent, {
          title: `Check module ${index + 1}`,
          roomId: room.id,
          createdAt: now,
        });
        insertRow(
          db,
          "room_members",
          roomMemberToRow({
            roomId: room.id,
            taskId: task.id,
            handle: `crew-${index}`,
            joinedAt: now,
            lastReadMessageId: 0,
          }),
        );
      }
    }
  } finally {
    db.close();
  }
  await serveUntilSignal(config);
} catch (error) {
  console.error("Floor test core failed:", error);
  process.exitCode = 1;
}
