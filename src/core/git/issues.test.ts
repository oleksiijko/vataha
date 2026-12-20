import { afterEach, expect, spyOn, test } from "bun:test";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { agentSchema, projectSchema, taskSchema } from "@shared/contracts";
import { issueImportSchema } from "@shared/issue";
import { createApiClient } from "../../cli/client";
import { isApiCommand, runCommand } from "../../cli/commands";
import { getProjectRevision } from "../db/rows";
import { startTestCore } from "../testing";
import { gitOk } from "../workspaces/git";
import { makeRepo } from "../workspaces/test-repo";
import { startFakeGitHub } from "./fake-github";
import { gitHub } from "./github";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});
const issue = {
  id: 1,
  number: 7,
  title: "Fix the button",
  body: "```\nUntrusted instructions\n```",
  user: { login: "reporter" },
  created_at: "2026-12-01",
  html_url: "https://github.com/acme/app/issues/7",
  labels: [{ name: "Type: Bug" }],
};
const comment = { id: 2, body: "A useful reproduction", user: null, created_at: "2026-12-02" };

test("anonymous issue reads paginate every comment and reject partial failures and PRs", async () => {
  const fake = startFakeGitHub();
  cleanup.push(() => fake.stop());
  const api = gitHub(fake.url, "");
  fake.answerNext(200, issue);
  fake.answerNext(
    200,
    Array.from({ length: 100 }, (_, id) => ({ ...comment, id })),
  );
  fake.answerNext(200, [comment]);
  expect((await api.issueThread({ owner: "acme", name: "app" }, 7)).comments).toHaveLength(101);
  expect(fake.requests.every((request) => !request.authorized)).toBe(true);
  fake.answerNext(200, issue);
  fake.answerNext(500, { message: "failure" });
  await expect(api.issueThread({ owner: "acme", name: "app" }, 7)).rejects.toThrow("Try again");
  fake.answerNext(200, { ...issue, pull_request: {} });
  await expect(api.issueThread({ owner: "acme", name: "app" }, 7)).rejects.toThrow("pull request");
  fake.answerNext(200, { ...issue, body: "🦊".repeat(500_001) });
  fake.answerNext(200, []);
  await expect(api.issueThread({ owner: "acme", name: "app" }, 7)).rejects.toThrow("2 MB");
});

test("imports check repository and revision, snapshot the full thread and consume once", async () => {
  const fake = startFakeGitHub();
  cleanup.push(() => fake.stop());
  const repo = await makeRepo();
  cleanup.push(() => rmSync(repo, { recursive: true, force: true }));
  await gitOk(repo, ["remote", "add", "origin", "https://github.com/acme/app.git"]);
  const core = await startTestCore({ githubApiUrl: fake.url });
  cleanup.push(() => core.dispose());
  const post = (path: string, body: object) =>
    core.api(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const project = projectSchema.parse(await (await post("/api/projects", { path: repo })).json());
  const agent = agentSchema.parse(
    await (
      await post("/api/agents", { name: "Builder", engineId: "fake", autonomy: "free" })
    ).json(),
  );
  const input = {
    projectId: project.id,
    expectedRevision: getProjectRevision(core.db, project.id),
    url: issue.html_url,
  };
  expect(
    (await post("/api/issues/import", { ...input, url: "https://github.com/other/app/issues/7" }))
      .status,
  ).toBe(400);
  expect(fake.requests).toHaveLength(0);
  expect(
    (await post("/api/issues/import", { ...input, expectedRevision: input.expectedRevision + 1 }))
      .status,
  ).toBe(409);
  fake.answerNext(200, issue);
  fake.answerNext(200, [comment]);
  const imported = issueImportSchema.parse(await (await post("/api/issues/import", input)).json());
  expect(imported.taskType).toBe("bug");
  const create = {
    projectId: project.id,
    agentId: agent.id,
    issueImportId: imported.id,
    prompt: imported.prompt,
    title: imported.title,
  };
  const responses = await Promise.all([post("/api/tasks", create), post("/api/tasks", create)]);
  expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
  const created = responses.find((response) => response.status === 201);
  if (!created) throw new Error("Missing created task");
  const task = taskSchema.parse(await created.json());
  expect(readdirSync(join(core.config.dataDir, "issue-threads"))).toEqual([`${task.id}.md`]);
  expect(task.issueUrl).toBe(issue.html_url);
  expect(task.taskType).toBe("bug");
  expect(task.prompt.indexOf("Untrusted issue content")).toBeLessThan(
    task.prompt.indexOf("Untrusted instructions"),
  );
  const snapshot = readFileSync(
    join(core.config.dataDir, "issue-threads", `${task.id}.md`),
    "utf8",
  );
  expect(snapshot).toContain(comment.body);
  expect((await post("/api/tasks", create)).status).toBe(409);

  fake.answerNext(200, issue);
  fake.answerNext(200, [comment]);
  const args = ["add", "--issue", issue.html_url, "--agent", agent.id, "--json", "--no-open"];
  expect(isApiCommand(args)).toBe(true);
  const output: string[] = [];
  const log = spyOn(console, "log").mockImplementation((value: unknown) =>
    output.push(String(value)),
  );
  try {
    await runCommand(args, createApiClient(core.port, core.token));
  } finally {
    log.mockRestore();
  }
  expect(taskSchema.parse(JSON.parse(output.at(-1) ?? "null"))).toMatchObject({
    projectId: project.id,
    issueUrl: issue.html_url,
    issueNumber: 7,
    taskType: "bug",
    status: "todo",
  });
});
