import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { seeder } from "../src/core/advisor/test-kit";
import { openDatabase, transaction } from "../src/core/db/db";
import { insertRow, itemToRow, sessionToRow } from "../src/core/db/rows";
import { failureSummary } from "../src/core/engines/engine-session";
import { configFromEnv, serveUntilSignal } from "../src/core/main";
import { gitOk } from "../src/core/workspaces/git";
import { commitAll } from "../src/core/workspaces/test-repo";
import type { Item, Session } from "../src/shared/contracts";
import { newId } from "../src/shared/ids";

// Seed historical items; every search, read receipt and restore uses the real core.
try {
  if (!process.env.VATAHA_DATA_DIR || process.env.VATAHA_FAKE_ENGINE !== "1") {
    throw new Error("History fixtures require a throwaway data folder and fake engines.");
  }
  const config = configFromEnv();
  const folder = join(config.dataDir, "project");
  mkdirSync(folder, { recursive: true });
  await gitOk(folder, ["init", "-q", "-b", "main"]);
  for (const [key, value] of [
    ["user.name", "History test"],
    ["user.email", "history@example.invalid"],
    ["commit.gpgsign", "false"],
    ["core.hooksPath", join(folder, ".git", "no-hooks")],
  ] as const) {
    await gitOk(folder, ["config", key, value]);
  }
  writeFileSync(join(folder, "README.md"), "History fixture\n");
  await commitAll(folder, "Initial");
  const db = openDatabase(config.dataDir);
  try {
    const seed = seeder(db);
    const project = seed.project({ name: "History project", path: folder, checkCommand: null });
    const agent = seed.agent({ name: "Mira", autonomy: "free" });
    const task = seed.task(project, agent, {
      title: "Trace the pagination decision",
      status: "review",
      createdAt: Date.now() - 3600000,
    });
    const session: Session = {
      id: newId(),
      kind: "task",
      taskId: task.id,
      engineId: "fake",
      engineSessionId: null,
      cwd: folder,
      createdAt: task.createdAt,
    };
    insertRow(db, "sessions", sessionToRow(session, newId()));
    transaction(db, () => {
      for (let seq = 1; seq <= 2000; seq++) {
        const base = {
          id: newId(),
          sessionId: session.id,
          turnId: null,
          seq,
          createdAt: task.createdAt + seq,
          updatedAt: task.createdAt + seq,
        };
        const item: Item =
          seq === 35
            ? {
                ...base,
                kind: "tool_call",
                toolCallId: "old-read",
                toolKind: "read",
                title: "Read the design notes",
                status: "completed",
                locations: [],
                content: [
                  {
                    type: "content",
                    content: {
                      type: "text",
                      text: "Historical needle: preserve cursor ordering across pages.",
                    },
                  },
                ],
              }
            : {
                ...base,
                kind: "agent_message",
                text:
                  seq === 45
                    ? "Historical needle: use a stable cursor and include the final row."
                    : seq === 900
                      ? "Historical needle: keep the previous page available while loading."
                      : `Review note ${seq}: the audit log uses stable identifiers and cursor pagination.`,
              };
        insertRow(db, "items", itemToRow(item));
      }
      db.query(
        "UPDATE tasks SET last_output_seq = 2000, last_output_item_seq = 2000, read_revision = 1 WHERE id = ?1",
      ).run(task.id);
    });
    for (const title of ["Retired audit experiment", "Previous cursor design"]) {
      seed.task(project, agent, { title, status: "done", archivedAt: Date.now() - 86400000 });
    }
    seed.task(project, agent, {
      title: "Recover a missing branch",
      status: "review",
      archivedAt: Date.now(),
      isolation: "worktree",
      worktreePath: join(config.dataDir, "worktrees", "missing"),
      branch: "vataha/missing",
    });
    seed.task(project, agent, {
      title: "Retry the rate-limited review",
      status: "needs_you",
      attention: { kind: "failed", detail: failureSummary("429 rate limit") },
    });
  } finally {
    db.close();
  }
  await serveUntilSignal(config);
} catch (error) {
  console.error("History test core failed:", error);
  process.exitCode = 1;
}
