import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DAY, HOUR, MINUTE, seeder, usage } from "../src/core/advisor/test-kit";
import { createBus } from "../src/core/bus";
import { openDatabase } from "../src/core/db/db";
import { configFromEnv, serveUntilSignal } from "../src/core/main";
import { createNoteService } from "../src/core/notes/notes";

// Historical timestamps cannot be produced by waiting on a fake turn. Seed the same
// history rows as the services, then serve every interaction through the real core.
try {
  if (!process.env.VATAHA_DATA_DIR || process.env.VATAHA_FAKE_ENGINE !== "1") {
    throw new Error("Advisor fixtures require a throwaway data folder and fake engines.");
  }
  const config = configFromEnv();
  mkdirSync(config.dataDir, { recursive: true });
  const db = openDatabase(config.dataDir);
  try {
    const seed = seeder(db);
    const now = Date.now();
    const project = (name: string) => {
      const path = mkdtempSync(join(config.dataDir, "project-"));
      writeFileSync(join(path, "README.md"), "Project facts, version one.\n");
      return seed.project({ name, path, createdAt: now - 30 * DAY });
    };
    const good = project("Advisor history");
    project("New project");
    const quiet = project("Steady project");
    const agent = seed.agent({ name: "Mira", createdAt: now - 30 * DAY, updatedAt: now });
    const free = seed.agent({
      name: "Oleh",
      autonomy: "free",
      createdAt: now - 30 * DAY,
      updatedAt: now,
    });
    let sourceTaskId: string | null = null;
    for (const [scope, worker, count] of [
      [good, agent, 12],
      [quiet, free, 5],
    ] as const) {
      for (let n = 0; n < count; n++) {
        const started = now - (n + 1) * HOUR;
        const task = seed.task(scope, worker, {
          title: `Finished ${scope.name} ${n + 1}`,
          createdAt: started,
          worktreePath: scope.path,
        });
        seed.path(task, [
          ["working", started],
          ["needs_you", started + MINUTE, "permission"],
          ["working", started + 2 * MINUTE],
          ["review", started + 4 * MINUTE],
          ["done", started + 5 * MINUTE],
        ]);
        seed.permission(task, started + MINUTE, "allow");
        seed.check(task, started + 3 * MINUTE, true);
        seed.turn(task, {
          startedAt: started,
          endedAt: started + 4 * MINUTE,
          usage: usage(12_000),
        });
        if (scope.id === good.id) sourceTaskId = task.id;
      }
    }
    for (let n = 0; n < 4; n++) {
      const task = seed.task(good, agent, { title: `Review work ${n + 1}`, createdAt: now - DAY });
      seed.status(task, "review", now - 8 * HOUR);
    }
    const notes = createNoteService({ db, bus: createBus() });
    await notes.add(
      good.id,
      {
        kind: "fact",
        title: "Runtime contract",
        body: "The project uses Bun for task checks.",
        refs: [{ path: "README.md", line: 1 }],
      },
      { author: "agent", sourceTaskId, folder: good.path },
    );
    for (const [kind, title, body] of [
      ["decision", "Keep IDs stable", "Links use the public task identifier."],
      ["caution", "Migration order matters", "Apply migrations before starting the core."],
      ["module", "HTTP boundary", "The core exposes local routes with validated contracts."],
    ] as const) {
      await notes.add(
        good.id,
        { kind, title, body, refs: [] },
        { author: "agent", sourceTaskId, folder: good.path },
      );
    }
    writeFileSync(join(good.path, "README.md"), "Project facts, version two.\n");
  } finally {
    db.close();
  }
  await serveUntilSignal(config);
} catch (error) {
  console.error("Advisor test core failed:", error);
  process.exitCode = 1;
}
