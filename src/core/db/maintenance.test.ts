import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { agentSchema, projectSchema, settingsViewSchema, taskSchema } from "@shared/contracts";
import { newId } from "@shared/ids";
import { createFakeSessions } from "../tasks/fake-sessions";
import { makeTempDir, startTestCore, type TestCore } from "../testing";
import { databaseStats, trimArchivedHistory } from "./maintenance";
import { getItem, insertRow, itemToRow } from "./rows";

let core: TestCore | undefined;
let folder: string | undefined;
afterEach(async () => {
  await core?.dispose();
  if (folder) rmSync(folder, { recursive: true, force: true });
});

test("settings and compaction refuse stale revisions; retention only trims old archived output", async () => {
  core = await startTestCore({}, { sessions: ({ db, bus }) => createFakeSessions(db, bus) });
  folder = makeTempDir();
  const api = core.api;
  const write = (path: string, body: unknown, method = "POST") =>
    api(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const settings = settingsViewSchema.parse(await (await api("/api/settings")).json());
  expect(settings.revision).toBe(0);
  expect(
    (
      await write(
        "/api/settings/archivedHistoryRetentionDays",
        { value: 1, expectedRevision: 0 },
        "PUT",
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await write(
        "/api/settings/archivedHistoryRetentionDays",
        { value: "off", expectedRevision: 0 },
        "PUT",
      )
    ).status,
  ).toBe(409);
  expect(
    (
      await write(
        "/api/settings/archivedHistoryRetentionDays",
        { value: "invalid", expectedRevision: 1 },
        "PUT",
      )
    ).status,
  ).toBe(400);
  expect((await write("/api/db/compact", { expectedRevision: 0 })).status).toBe(409);
  const project = projectSchema.parse(
    await (await write("/api/projects", { path: folder })).json(),
  );
  const agent = agentSchema.parse(
    await (await write("/api/agents", { name: "Retention", engineId: "fake" })).json(),
  );
  const task = taskSchema.parse(
    await (
      await write("/api/tasks", { projectId: project.id, agentId: agent.id, prompt: "History" })
    ).json(),
  );
  const sessionId = newId();
  core.db
    .query(
      "INSERT INTO sessions (id, kind, task_id, engine_id, cwd, mcp_key, created_at) VALUES (?, 'task', ?, 'fake', ?, ?, ?)",
    )
    .run(sessionId, task.id, folder, newId(), Date.now());
  const id = newId();
  insertRow(
    core.db,
    "items",
    itemToRow({
      id,
      sessionId,
      turnId: null,
      seq: 1,
      kind: "tool_call",
      createdAt: 1,
      updatedAt: 1,
      toolCallId: "tool",
      title: "Read",
      toolKind: "read",
      status: "completed",
      input: { path: "kept.txt" },
      content: [{ type: "content", content: { type: "text", text: "x".repeat(20_000) } }],
      locations: [],
    }),
  );
  expect(await trimArchivedHistory(core.db)).toBe(0);
  core.db
    .query("UPDATE tasks SET archived_at = ? WHERE id = ?")
    .run(Date.now() - 2 * 86_400_000, task.id);
  expect(await trimArchivedHistory(core.db)).toBe(1);
  expect(await trimArchivedHistory(core.db)).toBe(0);
  const item = getItem(core.db, id);
  expect(item?.kind === "tool_call" && item.input).toEqual({ path: "kept.txt" });
  expect(JSON.stringify(item)).toContain("trimmed by archived-history retention");
  expect((await write("/api/db/compact", { expectedRevision: 1 })).status).toBe(200);
  expect(databaseStats(core.db).revision).toBe(2);
  core.db.query("UPDATE tasks SET status = 'working' WHERE id = ?").run(task.id);
  expect((await write("/api/db/compact", { expectedRevision: 2 })).status).toBe(409);
});
