import { afterAll, beforeAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { savedMessagesSchema } from "@shared/composer";
import type { Agent, Project, Task } from "@shared/contracts";
import { createBus } from "../bus";
import { getTask } from "../db/rows";
import { makeTempDir, startTestCore, type TestCore } from "../testing";
import { createFakeSessions, type FakeSessions } from "./fake-sessions";
import { createSavedMessages } from "./saved-messages";

let core: TestCore;
let sessions: FakeSessions;
let task: Task;
const folder = makeTempDir("vataha-saved-project-");
beforeAll(async () => {
  core = await startTestCore(
    {},
    { sessions: ({ db, bus }) => (sessions = createFakeSessions(db, bus)) },
  );
  const project = (await (
    await core.api("/api/projects", { method: "POST", body: JSON.stringify({ path: folder }) })
  ).json()) as Project;
  const agent = (await (
    await core.api("/api/agents", {
      method: "POST",
      body: JSON.stringify({ name: "Saved messages", engineId: "fake", autonomy: "free" }),
    })
  ).json()) as Agent;
  task = (await (
    await core.api("/api/tasks", {
      method: "POST",
      body: JSON.stringify({
        projectId: project.id,
        agentId: agent.id,
        prompt: "hello",
        isolation: "none",
      }),
    })
  ).json()) as Task;
});
afterAll(async () => {
  await core.dispose();
  rmSync(folder, { recursive: true, force: true });
});

test("save, edit, delete and reorder require the displayed revision; archived tasks are read-only", async () => {
  const path = `/api/tasks/${task.id}/saved-messages`;
  async function write(body: unknown) {
    return core.api(path, { method: "POST", body: JSON.stringify(body) });
  }
  expect((await write({ action: "add", text: "missing revision" })).status).toBe(400);
  const first = savedMessagesSchema.parse(
    await (await write({ action: "add", text: "one @file", expectedRevision: 0 })).json(),
  );
  expect(first.revision).toBe(1);
  const id = first.messages[0]?.id;
  expect((await write({ action: "add", text: "stale", expectedRevision: 0 })).status).toBe(409);
  const second = savedMessagesSchema.parse(
    await (await write({ action: "add", text: "two", expectedRevision: 1 })).json(),
  );
  const other = second.messages[1]?.id;
  for (const action of [
    { action: "edit", id, text: "stale" },
    { action: "delete", id },
    { action: "reorder", order: [other, id] },
    { action: "send", id },
  ])
    expect((await write({ ...action, expectedRevision: 1 })).status).toBe(409);
  expect((await write({ action: "reorder", order: [id, id], expectedRevision: 2 })).status).toBe(
    400,
  );
  const reordered = savedMessagesSchema.parse(
    await (await write({ action: "reorder", order: [other, id], expectedRevision: 2 })).json(),
  );
  expect(reordered.messages.map((message) => message.text)).toEqual(["two", "one @file"]);
  const edited = savedMessagesSchema.parse(
    await (await write({ action: "edit", id, text: "edited @file", expectedRevision: 3 })).json(),
  );
  expect(edited.messages[1]?.text).toBe("edited @file");
  expect((await write({ action: "send", id, expectedRevision: 4 })).status).toBe(409);
  expect(savedMessagesSchema.parse(await (await core.api(path)).json()).revision).toBe(4);
  expect((await write({ action: "delete", id: other, expectedRevision: 4 })).status).toBe(200);
  expect((await core.api(`/api/tasks/${task.id}/archive`, { method: "POST" })).status).toBe(200);
  expect((await write({ action: "delete", id, expectedRevision: 5 })).status).toBe(409);
  expect(savedMessagesSchema.parse(await (await core.api(path)).json()).messages[0]?.text).toBe(
    "edited @file",
  );
});

test("one accepted send consumes exactly its revision; failures and concurrent writes retain messages", async () => {
  const current = getTask(core.db, task.id);
  expect(current).not.toBeNull();
  await core.api(`/api/tasks/${task.id}/restore`, {
    method: "POST",
    body: JSON.stringify({ expectedRevision: current?.revision }),
  });
  let finish: (() => void) | undefined;
  const sent: string[] = [];
  const service = createSavedMessages(core.db, createBus(), async (_taskId, text) => {
    sent.push(text);
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
  });
  const before = service.read(task.id);
  const id = before.messages[0]?.id ?? "";
  const pending = service.write(task.id, { action: "send", id, expectedRevision: before.revision });
  await expect(
    service.write(task.id, {
      action: "edit",
      id,
      text: "changed",
      expectedRevision: before.revision,
    }),
  ).rejects.toThrow("being sent");
  finish?.();
  const after = await pending;
  expect(sent).toEqual(["edited @file"]);
  expect(after.messages).toEqual([]);
  await expect(
    service.write(task.id, { action: "send", id, expectedRevision: before.revision }),
  ).rejects.toThrow("changed since");
  const added = await service.write(task.id, {
    action: "add",
    text: "retain",
    expectedRevision: after.revision,
  });
  const failing = createSavedMessages(core.db, createBus(), async () => {
    throw new Error("offline");
  });
  await expect(
    failing.write(task.id, {
      action: "send",
      id: added.messages[0]?.id ?? "",
      expectedRevision: added.revision,
    }),
  ).rejects.toThrow("offline");
  expect(failing.read(task.id)).toEqual(added);
  expect(sessions.prompts).toEqual([]);
});
