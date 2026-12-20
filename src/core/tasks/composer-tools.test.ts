import { afterAll, beforeAll, expect, test } from "bun:test";
import { rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  commandsSchema,
  MAX_ATTACHMENT_BYTES,
  savedPromptSchema,
  sentHistorySchema,
  uploadedFileSchema,
} from "@shared/composer-tools";
import { agentSchema, projectSchema, taskSchema, taskSearchPageSchema } from "@shared/contracts";
import { composeLaunchPrompt } from "@shared/launch-prompt";
import { getTask, listItems, listTaskSessionIds } from "../db/rows";
import { makeTempDir, startTestCore, type TestCore } from "../testing";
import { imageMime, taskFile, taskFileBytes } from "../workspaces/task-files";

const folder = makeTempDir("vataha-composer-");
const outside = makeTempDir("vataha-outside-");
let core: TestCore;
let taskId: string;
beforeAll(async () => {
  core = await startTestCore();
  const project = projectSchema.parse(
    await (
      await core.api("/api/projects", { method: "POST", body: JSON.stringify({ path: folder }) })
    ).json(),
  );
  const agent = agentSchema.parse(
    await (
      await core.api("/api/agents", {
        method: "POST",
        body: JSON.stringify({ name: "Composer", engineId: "fake", autonomy: "free" }),
      })
    ).json(),
  );
  const task = taskSchema.parse(
    await (
      await core.api("/api/tasks", {
        method: "POST",
        body: JSON.stringify({
          projectId: project.id,
          agentId: agent.id,
          isolation: "none",
          prompt:
            "commands: review; plugin:check\ncompact: Keep the verified facts.\nsubagent: Child response\nreply: Ready",
        }),
      })
    ).json(),
  );
  taskId = task.id;
});
afterAll(async () => {
  await core.dispose();
  rmSync(folder, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

async function write(path: string, body: unknown, method = "POST") {
  return core.api(path, { method, body: JSON.stringify(body) });
}

test("saved prompts reject stale edits and deletes without losing the winner", async () => {
  const prompt = savedPromptSchema.parse(
    await (await write("/api/prompts", { title: "Review", text: "Review the changes" })).json(),
  );
  const path = `/api/prompts/${prompt.id}`;
  expect(
    (await write(path, { title: "Updated", text: "New text", expectedRevision: 0 }, "PATCH"))
      .status,
  ).toBe(200);
  expect(
    (await write(path, { title: "Stale", text: "Lost text", expectedRevision: 0 }, "PATCH")).status,
  ).toBe(409);
  expect((await write(path, { expectedRevision: 0 }, "DELETE")).status).toBe(409);
  expect(await (await core.api("/api/prompts")).json()).toEqual([
    { ...prompt, title: "Updated", text: "New text", revision: 1 },
  ]);
  expect((await write(path, { expectedRevision: 1 }, "DELETE")).status).toBe(204);
});

test("files stay inside task roots, and active content is sandboxed as a download", async () => {
  writeFileSync(join(folder, "preview.svg"), '<svg onload="alert(1)"/>');
  writeFileSync(join(outside, "secret.txt"), "outside");
  symlinkSync(join(outside, "secret.txt"), join(folder, "escape.txt"));
  expect(() => taskFile([folder], "escape.txt")).toThrow("outside");
  expect(() => taskFile([folder], join(outside, "secret.txt"))).toThrow("outside");
  expect(() => taskFile([folder], "../secret.txt")).toThrow("outside");
  expect(taskFile([folder], "preview.svg")).toBe(join(folder, "preview.svg"));
  expect(imageMime(Buffer.from("<svg/>"))).toBeNull();
  writeFileSync(join(folder, "large.bin"), "");
  truncateSync(join(folder, "large.bin"), MAX_ATTACHMENT_BYTES + 1);
  expect(() => taskFileBytes([folder], "large.bin")).toThrow("too large");
  const response = await core.api(`/api/tasks/${taskId}/file?path=preview.svg`);
  expect(response.headers.get("content-security-policy")).toContain("sandbox");
  expect(response.headers.get("content-type")).toBe("application/octet-stream");
  expect(response.headers.get("content-disposition")).toStartWith("attachment;");
  expect((await core.api(`/api/tasks/${taskId}/file?path=escape.txt`)).status).toBe(404);
});

test("upload is create-only, revision guarded, and never follows an outside attachment folder", async () => {
  const revision = getTask(core.db, taskId)?.revision;
  const path = `/api/tasks/${taskId}/attachments`;
  expect((await write(path, { name: "x.txt", data: "aGk=", expectedRevision: 999 })).status).toBe(
    409,
  );
  expect(
    (await write(path, { name: "../x.txt", data: "aGk=", expectedRevision: revision })).status,
  ).toBe(400);
  symlinkSync(outside, join(folder, ".vataha-attachments"), "dir");
  expect(
    (await write(path, { name: "x.txt", data: "aGk=", expectedRevision: revision })).status,
  ).toBe(400);
  rmSync(join(folder, ".vataha-attachments"));
  const first = uploadedFileSchema.parse(
    await (await write(path, { name: "x.txt", data: "aGk=", expectedRevision: revision })).json(),
  );
  const second = uploadedFileSchema.parse(
    await (await write(path, { name: "x.txt", data: "aGk=", expectedRevision: revision })).json(),
  );
  expect(first.path).not.toBe(second.path);
  expect(
    await (
      await core.api(`/api/tasks/${taskId}/file?${new URLSearchParams({ path: first.path })}`)
    ).text(),
  ).toBe("hi");
});

test("fake ACP reports commands and compaction, and receives uploaded images natively", async () => {
  const { done } = core.services.tasks.begin(taskId);
  await done;
  const readyDeadline = Date.now() + 5000;
  while (getTask(core.db, taskId)?.status === "working") {
    if (Date.now() > readyDeadline) throw new Error("Fake engine did not finish");
    await Bun.sleep(20);
  }
  const commands = commandsSchema.parse(
    await (await core.api(`/api/tasks/${taskId}/commands`)).json(),
  );
  expect(commands.map((command) => command.name)).toEqual(["review", "plugin:check"]);
  const sessionId = listTaskSessionIds(core.db, taskId).at(-1);
  if (!sessionId) throw new Error("No session");
  const notice = listItems(core.db, sessionId, { limit: 100 }).items.find(
    (item) => item.kind === "notice" && item.compaction,
  );
  expect(notice).toMatchObject({
    text: "Context compacted",
    compaction: { status: "completed", summary: "Keep the verified facts." },
  });
  const found = taskSearchPageSchema.parse(
    await (await core.api(`/api/tasks/${taskId}/search?query=verified%20facts`)).json(),
  );
  expect(found.matches.some((match) => match.itemId === notice?.id)).toBe(true);
  const revision = getTask(core.db, taskId)?.revision;
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=",
    "base64",
  );
  const uploaded = uploadedFileSchema.parse(
    await (
      await write(`/api/tasks/${taskId}/attachments`, {
        name: "image.png",
        data: png.toString("base64"),
        expectedRevision: revision,
      })
    ).json(),
  );
  await core.services.tasks.send(taskId, `images: count\n@${uploaded.path}`);
  const deadline = Date.now() + 5000;
  while (
    !listItems(core.db, sessionId, { limit: 100 }).items.some(
      (item) => item.kind === "agent_message" && item.text === "images: 1",
    )
  ) {
    if (Date.now() > deadline) throw new Error("Image was not delivered");
    await Bun.sleep(20);
  }
  const history = sentHistorySchema.parse(
    await (await core.api(`/api/tasks/${taskId}/sent-history?limit=1`)).json(),
  );
  expect(history.messages).toHaveLength(1);
  expect(history.before).not.toBeNull();
  expect(history.messages[0]?.text).toContain(`@${uploaded.path}`);
  const allHistory = sentHistorySchema.parse(
    await (await core.api(`/api/tasks/${taskId}/sent-history`)).json(),
  );
  expect(allHistory.messages).toHaveLength(2);
  expect(allHistory.messages.some((message) => message.text === "Inspect the repository")).toBe(
    false,
  );
  const compactions = listItems(core.db, sessionId, { limit: 100 }).items.filter(
    (item) => item.kind === "notice" && item.compaction,
  );
  expect(compactions).toHaveLength(2);
  expect(compactions.find((item) => !item.nativeSessionId)).toMatchObject({
    compaction: { summary: "Keep the verified facts.", status: "completed" },
  });
  expect(compactions.find((item) => item.nativeSessionId)).toMatchObject({
    compaction: { summary: "Child summary", status: "completed" },
  });
});

test("history strips launch instructions and omits internal turns", async () => {
  const sessionId = listTaskSessionIds(core.db, taskId).at(-1);
  if (!sessionId) throw new Error("No session");
  const item = listItems(core.db, sessionId, { limit: 100 }).items.find(
    (item) => item.kind === "user_message",
  );
  if (!item) throw new Error("No user message");
  core.db.query("UPDATE items SET data=?2 WHERE id=?1").run(
    item.id,
    JSON.stringify({
      text: composeLaunchPrompt(
        { instructions: "Private role", skills: ["review"] },
        "Only the task",
      ),
      queued: false,
    }),
  );
  const result = sentHistorySchema.parse(
    await (await core.api(`/api/tasks/${taskId}/sent-history`)).json(),
  );
  expect(result.messages.find((message) => message.id === item.id)?.text).toBe("Only the task");
  core.db
    .query("UPDATE items SET data=?2 WHERE id=?1")
    .run(item.id, JSON.stringify({ text: "Internal preamble", queued: false, origin: "wake" }));
  expect(
    sentHistorySchema
      .parse(await (await core.api(`/api/tasks/${taskId}/sent-history`)).json())
      .messages.some((message) => message.id === item.id),
  ).toBe(false);
});
