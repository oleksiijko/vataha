import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { realpathSync, rmSync } from "node:fs";
import type { Agent, GitHubAuth, Project, Task } from "@shared/contracts";
import { getTask } from "../db/rows";
import { createFakeSessions, type FakeSessions } from "../tasks/fake-sessions";
import { makeTempDir, startTestCore, type TestCore } from "../testing";
import { gitOk, resolveCommit } from "../workspaces/git";
import { commitAll, makeRepo, writeFiles } from "../workspaces/test-repo";
import { type FakeGitHub, startFakeGitHub } from "./fake-github";
import { COMMIT_INSTRUCTION, createGitService } from "./service";

let core: TestCore;
let sessions: FakeSessions;
let fake: FakeGitHub;
let repo: string;
let bare: string;
let project: Project;
let agent: Agent;
const cleanups: (() => unknown)[] = [];

/** A repository whose origin is acme/widgets on (fake) GitHub; pushes land in a local bare one. */
async function githubRepo(): Promise<{ repo: string; bare: string }> {
  const dir = realpathSync(await makeRepo());
  const origin = makeTempDir("vataha-origin-");
  await gitOk(origin, ["init", "--bare", "-q", "-b", "main"]);
  await gitOk(dir, ["remote", "add", "origin", "https://github.com/acme/widgets.git"]);
  await gitOk(dir, ["config", "remote.origin.pushurl", origin]);
  await gitOk(dir, ["push", "-q", "origin", "main"]);
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  cleanups.push(() => rmSync(origin, { recursive: true, force: true }));
  return { repo: dir, bare: origin };
}

beforeAll(async () => {
  fake = startFakeGitHub();
  fake.repos.set("acme/widgets", { defaultBranch: "main", pulls: [] });
  ({ repo, bare } = await githubRepo());
  core = await startTestCore(
    { githubApiUrl: fake.url },
    {
      sessions: ({ db, bus }) => {
        sessions = createFakeSessions(db, bus);
        return sessions;
      },
    },
  );
  project = (await call<Project>("POST", "/api/projects", { path: repo })).body;
  agent = (
    await call<Agent>("POST", "/api/agents", {
      name: "Builder",
      engineId: "fake",
      model: null,
      engineMode: null,
      autonomy: "free",
      instructions: "",
    })
  ).body;
});
afterAll(async () => {
  await core.dispose();
  await fake.stop();
  for (const cleanup of cleanups.reverse()) await cleanup();
});

async function call<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  const res = await core.api(path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

async function until<T>(read: () => T | null | undefined, what: string): Promise<T> {
  for (let i = 0; i < 300; i++) {
    const value = read();
    if (value !== null && value !== undefined) return value;
    await Bun.sleep(10);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** A started task whose first turn ended: it has its worktree and branch. */
async function startedTask(prompt: string, projectId = project.id) {
  const created = (await call<Task>("POST", "/api/tasks", { projectId, agentId: agent.id, prompt }))
    .body;
  await call("POST", `/api/tasks/${created.id}/start`);
  const sessionId = await until(
    () => sessions.prompts.find((p) => p.input.text === prompt)?.sessionId,
    "the first prompt",
  );
  sessions.finish(sessionId, "completed");
  const task = await until(() => {
    const t = getTask(core.db, created.id);
    return t?.worktreePath && t.git ? t : null;
  }, "the git status");
  return { task, sessionId, worktree: task.worktreePath ?? "" };
}

describe("git status and push", () => {
  test("the status follows the branch, and a push sends it to origin", async () => {
    const { task, worktree } = await startedTask("Add a health check");
    expect(task.git).toEqual({
      state: "no_changes",
      uncommitted: 0,
      unpushed: 0,
      pushed: false,
      remote: { host: "github.com", provider: "github" },
    });
    const refresh = () => call<Task>("POST", `/api/tasks/${task.id}/git/refresh`);

    writeFiles(worktree, { "health.ts": "export const ok = true;\n" });
    expect((await refresh()).body.git).toMatchObject({ state: "uncommitted", uncommitted: 1 });
    await commitAll(worktree, "Add health check");
    expect((await refresh()).body.git).toMatchObject({ state: "committed", unpushed: 1 });

    const pushed = await call<Task>("POST", `/api/tasks/${task.id}/push`);
    expect(pushed.status).toBe(200);
    expect(pushed.body.git).toMatchObject({ state: "pushed", unpushed: 0, pushed: true });
    expect(await resolveCommit(bare, `refs/heads/${task.branch}`)).toBe(
      await resolveCommit(worktree, "HEAD"),
    );
    const again = await call<{ error: string }>("POST", `/api/tasks/${task.id}/push`);
    expect(again.status).toBe(409);
    expect(again.body.error).toContain("Nothing to push");
  });

  test("push refuses a branch without commits, a default branch and a repository without origin", async () => {
    const { task } = await startedTask("Nothing yet");
    const empty = await call<{ error: string }>("POST", `/api/tasks/${task.id}/push`);
    expect([empty.status, empty.body.error]).toEqual([
      409,
      `Nothing to push: ${task.branch} has no commits yet. Commit first.`,
    ]);

    core.db.query("UPDATE tasks SET branch = 'main' WHERE id = ?1").run(task.id);
    const main = await call<{ error: string }>("POST", `/api/tasks/${task.id}/push`);
    expect(main.status).toBe(409);
    expect(main.body.error).toContain("default branch");

    const lonely = realpathSync(await makeRepo());
    cleanups.push(() => rmSync(lonely, { recursive: true, force: true }));
    const other = (await call<Project>("POST", "/api/projects", { path: lonely })).body;
    const { task: local, worktree } = await startedTask("No origin here", other.id);
    expect(local.git?.remote).toBeNull();
    await commitAll(worktree, "work");
    const refused = await call<{ error: string }>("POST", `/api/tasks/${local.id}/push`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("no remote named origin");
  });

  test("a push git rejects answers git's reason and a next step", async () => {
    const { task, worktree } = await startedTask("Diverge");
    await commitAll(worktree, "first");
    expect((await call("POST", `/api/tasks/${task.id}/push`)).status).toBe(200);
    // Someone else pushes to the same branch.
    const other = makeTempDir("vataha-clone-");
    cleanups.push(() => rmSync(other, { recursive: true, force: true }));
    await gitOk(other, ["clone", "-q", "-b", task.branch ?? "", bare, "."]);
    await gitOk(other, ["config", "user.name", "Other"]);
    await gitOk(other, ["config", "user.email", "other@example.invalid"]);
    await commitAll(other, "elsewhere");
    await gitOk(other, ["push", "-q", "origin", task.branch ?? ""]);

    await commitAll(worktree, "second");
    const rejected = await call<{ error: string }>("POST", `/api/tasks/${task.id}/push`);
    expect(rejected.status).toBe(502);
    expect(rejected.body.error).toStartWith("git push failed:");
    expect(rejected.body.error).toContain("never force-pushes");
  });

  test("a task without a branch of its own has nothing to push", async () => {
    const plain = makeTempDir("vataha-plain-");
    cleanups.push(() => rmSync(plain, { recursive: true, force: true }));
    const folder = (await call<Project>("POST", "/api/projects", { path: plain })).body;
    const task = (
      await call<Task>("POST", "/api/tasks", {
        projectId: folder.id,
        agentId: agent.id,
        prompt: "x",
      })
    ).body;
    for (const action of ["push", "commit", "pull-request"]) {
      const res = await call<{ error: string }>("POST", `/api/tasks/${task.id}/${action}`, {});
      expect([action, res.status]).toEqual([action, 409]);
      expect(res.body.error).toContain("not on a branch of its own");
    }
  });
});

describe("commit", () => {
  test("sends the fixed instruction through the send path, queued while a turn runs", async () => {
    const { task, sessionId } = await startedTask("Commit me");
    await call("POST", `/api/tasks/${task.id}/send`, { text: "keep going" });
    const running = sessions.running(sessionId);
    expect(running).not.toBeNull();
    const res = await call<Task>("POST", `/api/tasks/${task.id}/commit`);
    expect(res.status).toBe(200);
    expect(sessions.prompts.at(-1)).toEqual({
      sessionId,
      input: { text: COMMIT_INSTRUCTION, origin: "user" },
    });
    // The running turn goes on; the instruction waits for it.
    expect(sessions.running(sessionId)?.id).toBe(running?.id ?? "");
    sessions.finish(sessionId, "completed");
    expect(sessions.running(sessionId)?.id).not.toBe(running?.id ?? "");
    expect(COMMIT_INSTRUCTION.toLowerCase()).not.toContain("vataha");
  });
});

describe("pull requests on GitHub", () => {
  test("the token is write-only", async () => {
    const before = await call<GitHubAuth>("GET", "/api/github");
    expect(before.body).toMatchObject({ source: null, saved: false });
    const saved = await call<GitHubAuth>("PUT", "/api/github/token", { token: fake.token });
    expect(saved.body).toMatchObject({ source: "saved", saved: true });
    expect(JSON.stringify(saved.body)).not.toContain(fake.token);
    expect(JSON.stringify((await call("GET", "/api/github")).body)).not.toContain(fake.token);
    expect(JSON.stringify((await call("GET", "/api/settings")).body)).not.toContain(fake.token);
    expect((await call("PUT", "/api/settings/github.token", { value: "x" })).status).toBe(404);
    expect((await call("PUT", "/api/github/token", { token: "has space" })).status).toBe(400);
    expect((await call("DELETE", "/api/github/token")).status).toBe(204);
    expect((await call<GitHubAuth>("GET", "/api/github")).body.saved).toBe(false);
  });

  test("opening one pushes first, stores it, and its state follows GitHub", async () => {
    const { task, worktree } = await startedTask("Add coupons\n\nCoupons apply at checkout.");
    await commitAll(worktree, "coupons");

    const noToken = await call<{ error: string }>("POST", `/api/tasks/${task.id}/pull-request`, {});
    expect(noToken.status).toBe(409);
    expect(noToken.body.error).toContain("No GitHub token");
    await call("PUT", "/api/github/token", { token: fake.token });

    const opened = await call<Task>("POST", `/api/tasks/${task.id}/pull-request`, {});
    expect(opened.status).toBe(201);
    expect(opened.body.pullRequest).toEqual({
      provider: "github",
      number: expect.any(Number),
      url: expect.stringMatching(/^https:\/\/github\.com\/acme\/widgets\/pull\/\d+$/),
      repo: "acme/widgets",
      base: "main",
      state: "open",
    });
    expect(opened.body.git).toMatchObject({ state: "pr_open", unpushed: 0, pushed: true });
    expect(await resolveCommit(bare, `refs/heads/${task.branch}`)).toBe(
      await resolveCommit(worktree, "HEAD"),
    );
    const number = opened.body.pullRequest?.number ?? 0;
    const pull = fake.repos.get("acme/widgets")?.pulls.find((p) => p.number === number);
    expect(pull).toMatchObject({
      head: task.branch,
      base: "main",
      title: "Add coupons",
      body: "Add coupons\n\nCoupons apply at checkout.",
    });
    expect(fake.requests.every((r) => r.authorized)).toBe(true);

    const twice = await call<{ error: string }>("POST", `/api/tasks/${task.id}/pull-request`, {});
    expect(twice.status).toBe(409);

    // A poll that finds nothing new costs a conditional request only.
    await core.services.git.poll();
    await core.services.git.poll();
    expect(fake.requests.at(-1)?.ifNoneMatch).not.toBeNull();

    fake.setState("acme/widgets", number, "merged");
    await core.services.git.poll();
    const merged = getTask(core.db, task.id);
    expect(merged?.pullRequest?.state).toBe("merged");
    expect(merged?.git?.state).toBe("pr_merged");
    // A merged pull request offers Mark done; the card stays where it is.
    expect(merged?.status).toBe("review");
  });

  test("edited title and body are used; an existing pull request for the branch is adopted", async () => {
    const { task, worktree } = await startedTask("Fix login");
    await commitAll(worktree, "login");
    await call("PUT", "/api/github/token", { token: fake.token });
    const edited = await call<Task>("POST", `/api/tasks/${task.id}/pull-request`, {
      title: "Fix the login form",
      body: "",
    });
    const number = edited.body.pullRequest?.number ?? 0;
    expect(fake.repos.get("acme/widgets")?.pulls.find((p) => p.number === number)).toMatchObject({
      title: "Fix the login form",
      body: "",
    });
    expect((await call("POST", `/api/tasks/${task.id}/pull-request`, { title: "x‮" })).status).toBe(
      400,
    );

    // The agent opened one itself: the task takes it over instead of failing.
    const { task: second, worktree: secondTree } = await startedTask("Fix logout");
    await commitAll(secondTree, "logout");
    const pulls = fake.repos.get("acme/widgets")?.pulls ?? [];
    pulls.push({
      number: pulls.length + 1,
      head: second.branch ?? "",
      base: "main",
      title: "By hand",
      body: "",
      state: "open",
      version: 1,
    });
    const adopted = await call<Task>("POST", `/api/tasks/${second.id}/pull-request`, {});
    expect(adopted.status).toBe(201);
    expect(adopted.body.pullRequest?.number).toBe(pulls.length);
  });

  test("a rate limit pauses polling until GitHub's reset", async () => {
    const { task, worktree } = await startedTask("Rate limited");
    await commitAll(worktree, "work");
    await call("PUT", "/api/github/token", { token: fake.token });
    expect((await call("POST", `/api/tasks/${task.id}/pull-request`, {})).status).toBe(201);
    fake.answerNext(
      403,
      { message: "API rate limit exceeded" },
      {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3_600),
      },
    );
    await core.services.git.poll();
    const seen = fake.requests.length;
    await core.services.git.poll();
    expect(fake.requests.length).toBe(seen);
    // A new token lifts the pause.
    await call("PUT", "/api/github/token", { token: fake.token });
    await core.services.git.poll();
    expect(fake.requests.length).toBeGreaterThan(seen);
  });

  test("other hosts: pull requests come later", async () => {
    const elsewhere = realpathSync(await makeRepo());
    cleanups.push(() => rmSync(elsewhere, { recursive: true, force: true }));
    await gitOk(elsewhere, ["remote", "add", "origin", "https://gitlab.com/acme/widgets.git"]);
    const other = (await call<Project>("POST", "/api/projects", { path: elsewhere })).body;
    const { task, worktree } = await startedTask("On GitLab", other.id);
    expect(task.git?.remote).toEqual({ host: "gitlab.com", provider: null });
    await commitAll(worktree, "work");
    const refused = await call<{ error: string }>("POST", `/api/tasks/${task.id}/pull-request`, {});
    expect([refused.status, refused.body.error]).toEqual([
      409,
      "Pull requests for gitlab.com come later.",
    ]);
  });

  test("pull requests are polled only while a window of the app is open", async () => {
    let open = false;
    const before = fake.requests.length;
    const service = createGitService({
      db: core.db,
      bus: core.bus,
      tasks: core.services.tasks,
      githubApiUrl: fake.url,
      appOpen: () => open,
      pollIntervalMs: 20,
    });
    cleanups.push(() => service.dispose());
    await Bun.sleep(120);
    expect(fake.requests.length).toBe(before);
    open = true;
    await until(() => (fake.requests.length > before ? true : null), "a poll");
    service.dispose();
  });
});
