import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
  Agent,
  GitHubAuth,
  GitRefresh,
  Project,
  PullRequestDraft,
  Task,
} from "@shared/contracts";
import { pullRequestSchema } from "@shared/contracts";
import { getTask } from "../db/rows";
import { createFakeSessions, type FakeSessions } from "../tasks/fake-sessions";
import { makeTempDir, startTestCore, type TestCore } from "../testing";
import { git, gitOk, resolveCommit } from "../workspaces/git";
import { commitAll, makeRepo, writeFiles } from "../workspaces/test-repo";
import { type FakeGitHub, startFakeGitHub } from "./fake-github";
import { COMMIT_INSTRUCTION, commitInstruction, createGitService } from "./service";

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
async function startedTask(
  prompt: string,
  projectId = project.id,
  extra: { baseRef?: string; agentId?: string } = {},
) {
  const created = (
    await call<Task>("POST", "/api/tasks", { projectId, agentId: agent.id, prompt, ...extra })
  ).body;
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
  test("reading unchanged git metadata preserves the task revision", async () => {
    const { task } = await startedTask("Read stable git metadata");
    const before = getTask(core.db, task.id);
    await core.services.git.refresh(task.id);
    expect(getTask(core.db, task.id)).toEqual(before);
  });

  test("the status follows the branch, and a push sends it to origin", async () => {
    const { task, worktree } = await startedTask("Add a health check");
    expect(task.git).toEqual({
      state: "no_changes",
      ahead: 0,
      untracked: 0,
      uncommitted: 0,
      unpushed: 0,
      behind: 0,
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
    await commitAll(worktree, `work on ${task.id}`);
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
    const { task, sessionId, worktree } = await startedTask("Commit me");
    await call("POST", `/api/tasks/${task.id}/send`, {
      text: "keep going",
      expectedRevision: getTask(core.db, task.id)?.revision,
    });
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
    writeFiles(worktree, { "queued-turn.ts": "new file\n" });
    sessions.finish(sessionId, "completed");
    await until(
      () => (getTask(core.db, task.id)?.git?.untracked === 1 ? true : null),
      "git refresh between queued turns",
    );
    expect(getTask(core.db, task.id)?.status).toBe("working");
    expect(sessions.running(sessionId)?.id).not.toBe(running?.id ?? "");
    expect(COMMIT_INSTRUCTION.toLowerCase()).not.toContain("vataha");
    expect(COMMIT_INSTRUCTION).toContain("never amend or rebase commits that were already pushed");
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
    // Neither the write-ahead log nor the database file keeps the forgotten token's bytes.
    for (const name of ["vataha.sqlite", "vataha.sqlite-wal"]) {
      const file = join(core.config.dataDir, name);
      const bytes = existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
      expect([name, bytes.includes(Buffer.from(fake.token))]).toEqual([name, false]);
    }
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
      title: "Add coupons",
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
    await commitAll(worktree, `work on ${task.id}`);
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
    await commitAll(worktree, `work on ${task.id}`);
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
    await service.dispose();
  });
});

test("disposing git waits for an in-flight workspace read before cleanup", async () => {
  const dir = await makeRepo();
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  await gitOk(dir, ["remote", "add", "origin", "git@waiting:acme/widgets.git"]);
  const project = (await call<Project>("POST", "/api/projects", { path: dir })).body;
  const { task } = await startedTask("Wait for the read", project.id);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<string | null>();
  const service = createGitService({
    db: core.db,
    bus: core.bus,
    tasks: core.services.tasks,
    githubApiUrl: fake.url,
    appOpen: () => false,
    sshHostname: async () => {
      entered.resolve();
      return release.promise;
    },
  });
  const reading = service.refresh(task.id);
  try {
    await entered.promise;
    let stopped = false;
    const stopping = service.dispose().then(() => {
      stopped = true;
    });
    await Bun.sleep(0);
    expect(stopped).toBe(false);
    release.resolve("github.com");
    await stopping;
    expect(stopped).toBe(true);
    await reading;
  } finally {
    release.resolve("github.com");
    await reading;
    await service.dispose();
  }
});

describe("push refusals", () => {
  test("history rewritten after a push: diverged, and push and pull request refuse", async () => {
    const { task, worktree } = await startedTask("Rewrite later");
    // Empty commits on sibling branches can have the same SHA within one second.
    writeFiles(worktree, { "rewrite.txt": task.id });
    await commitAll(worktree, "first");
    expect((await call("POST", `/api/tasks/${task.id}/push`)).status).toBe(200);
    const onOrigin = await resolveCommit(bare, `refs/heads/${task.branch}`);
    await gitOk(worktree, ["commit", "-q", "--amend", "--allow-empty", "-m", "amended"]);
    const refreshed = await call<GitRefresh>("POST", `/api/tasks/${task.id}/git/refresh`);
    expect(refreshed.body.git).toMatchObject({ state: "diverged", behind: 1, unpushed: 1 });

    const command = `git push --force-with-lease origin ${task.branch}`;
    const pushed = await call<{ error: string; command: string }>(
      "POST",
      `/api/tasks/${task.id}/push`,
    );
    expect(pushed.status).toBe(409);
    expect(pushed.body.error).toBe(
      `The branch on GitHub has commits this branch no longer has (its history was rewritten after a push). Vataha never force-pushes. Ask the agent to bring them back, or replace them yourself: \`${command}\`.`,
    );
    expect(pushed.body.command).toBe(command);
    await call("PUT", "/api/github/token", { token: fake.token });
    const pull = await call<{ command: string }>("POST", `/api/tasks/${task.id}/pull-request`, {});
    expect([pull.status, pull.body.command]).toEqual([409, command]);
    expect(await resolveCommit(bare, `refs/heads/${task.branch}`)).toBe(onOrigin);
  });

  test("an archived task refuses push, the draft and the pull request", async () => {
    const { task, worktree } = await startedTask("Archived before pushing");
    await commitAll(worktree, "work");
    await call("PUT", "/api/github/token", { token: fake.token });
    expect((await call("POST", `/api/tasks/${task.id}/archive`)).status).toBe(200);
    for (const [method, action] of [
      ["POST", "push"],
      ["GET", "pull-request/draft"],
      ["POST", "pull-request"],
    ] as const) {
      const body = method === "POST" ? {} : undefined;
      const res = await call<{ error: string }>(method, `/api/tasks/${task.id}/${action}`, body);
      expect([action, res.status, res.body.error]).toEqual([action, 409, "The task is archived."]);
    }
    expect(await resolveCommit(bare, `refs/heads/${task.branch}`)).toBeNull();
  });

  test("a merge or rebase in progress in the worktree refuses push and pull request", async () => {
    const { task, worktree } = await startedTask("Conflicted");
    writeFiles(worktree, { "README.md": "task side\n" });
    await commitAll(worktree, "task side");
    await gitOk(repo, ["switch", "-q", "-c", `side-${task.id}`, "main"]);
    writeFiles(repo, { "README.md": "other side\n" });
    await commitAll(repo, "other side");
    await gitOk(repo, ["switch", "-q", "main"]);
    expect((await git(worktree, ["merge", `side-${task.id}`])).exitCode).not.toBe(0);
    for (const action of ["push", "pull-request"]) {
      const res = await call<{ error: string }>("POST", `/api/tasks/${task.id}/${action}`, {});
      expect([action, res.status, res.body.error]).toEqual([
        action,
        409,
        "A merge is in progress in the worktree. Finish it or abort it, then try again.",
      ]);
    }
    await gitOk(worktree, ["merge", "--abort"]);
  });

  test("files copied in for setup are not counted, named to the agent, and never pushed", async () => {
    const { repo: copyRepo } = await githubRepo();
    writeFiles(copyRepo, { ".env.local": "SECRET=1\n" });
    const copying = (await call<Project>("POST", "/api/projects", { path: copyRepo })).body;
    expect(
      (
        await call("PUT", `/api/projects/${copying.id}/config`, {
          copyFiles: [".env.local"],
          expectedRevision: 0,
        })
      ).status,
    ).toBe(200);
    const { task, worktree, sessionId } = await startedTask("Uses secrets", copying.id);
    expect(readFileSync(join(worktree, ".env.local"), "utf8")).toBe("SECRET=1\n");
    expect(task.git).toMatchObject({ state: "no_changes", uncommitted: 0 });

    expect((await call("POST", `/api/tasks/${task.id}/commit`)).status).toBe(200);
    expect(sessions.prompts.at(-1)).toEqual({
      sessionId,
      input: { text: commitInstruction([".env.local"]), origin: "user" },
    });
    expect(commitInstruction([".env.local"])).toEndWith(
      "Never commit these files, copied in for setup: .env.local.",
    );

    // The agent commits it anyway.
    writeFiles(worktree, { "app.ts": "x\n" });
    await commitAll(worktree, "everything");
    const refused = await call<{ error: string }>("POST", `/api/tasks/${task.id}/push`);
    expect([refused.status, refused.body.error]).toEqual([
      409,
      "The commits include `.env.local`, a file copied in for setup. Remove it from the commits before pushing.",
    ]);
  });
});

describe("commit", () => {
  test("refused for an agent that cannot write: read access, or a command-line engine under Ask first", async () => {
    const { task } = await startedTask("Read only");
    core.db.query("UPDATE tasks SET access = 'read' WHERE id = ?1").run(task.id);
    const read = await call<{ error: string }>("POST", `/api/tasks/${task.id}/commit`);
    expect(read.status).toBe(409);
    expect(read.body.error).toContain("Commit yourself");
    core.db.query("UPDATE tasks SET access = 'write' WHERE id = ?1").run(task.id);

    const careful = (
      await call<Agent>("POST", "/api/agents", {
        name: "Careful",
        engineId: "fake",
        model: null,
        engineMode: null,
        autonomy: "ask",
        instructions: "",
      })
    ).body;
    const { task: asking } = await startedTask("Asks first", project.id, { agentId: careful.id });
    const commandLine = createGitService({
      db: core.db,
      bus: core.bus,
      tasks: core.services.tasks,
      githubApiUrl: fake.url,
      appOpen: () => false,
      followsRules: () => false,
    });
    cleanups.push(() => commandLine.dispose());
    const refused = await commandLine.commit(asking.id).catch((e: unknown) => e);
    expect((refused as Error).message).toBe(
      "This agent runs read-only under Ask first. Commit yourself, or switch it to Work freely.",
    );
    // The same agent on an engine that sends its requests to be decided can commit.
    expect((await call("POST", `/api/tasks/${asking.id}/commit`)).status).toBe(200);
  });
});

describe("pull request base", () => {
  test("the task's base branch when GitHub has it, else the default branch; never the head", async () => {
    await call("PUT", "/api/github/token", { token: fake.token });
    await gitOk(repo, ["branch", "develop", "main"]);
    await gitOk(repo, ["branch", "local-only", "main"]);
    const widgets = fake.repos.get("acme/widgets");
    if (!widgets) throw new Error("no fake repository");
    widgets.branches = ["develop", "release"];

    const { task: onDevelop, worktree } = await startedTask("On develop", project.id, {
      baseRef: "develop",
    });
    const draft = await call<PullRequestDraft>(
      "GET",
      `/api/tasks/${onDevelop.id}/pull-request/draft`,
    );
    expect(draft.body).toEqual({ title: "On develop", body: "On develop", base: "develop" });
    const { task: onLocal } = await startedTask("On a local branch", project.id, {
      baseRef: "local-only",
    });
    expect(
      (await call<PullRequestDraft>("GET", `/api/tasks/${onLocal.id}/pull-request/draft`)).body
        .base,
    ).toBe("main");
    const { task: onHead } = await startedTask("From HEAD");
    expect(
      (await call<PullRequestDraft>("GET", `/api/tasks/${onHead.id}/pull-request/draft`)).body.base,
    ).toBe("main");

    await commitAll(worktree, `work on ${onDevelop.id}`);
    const itself = await call<{ error: string }>(
      "POST",
      `/api/tasks/${onDevelop.id}/pull-request`,
      {
        base: onDevelop.branch,
      },
    );
    expect([itself.status, itself.body.error]).toEqual([
      409,
      `A pull request cannot merge ${onDevelop.branch} into itself. Choose another base.`,
    ]);
    const opened = await call<Task>("POST", `/api/tasks/${onDevelop.id}/pull-request`, {
      base: "release",
    });
    expect(opened.status).toBe(201);
    expect(opened.body.pullRequest?.base).toBe("release");
  });

  test("refused when GitHub's default branch is the task's branch", async () => {
    const { task, worktree } = await startedTask("Odd default");
    await commitAll(worktree, `work on ${task.id}`);
    await call("PUT", "/api/github/token", { token: fake.token });
    const widgets = fake.repos.get("acme/widgets");
    if (!widgets) throw new Error("no fake repository");
    widgets.defaultBranch = task.branch ?? "";
    try {
      const res = await call<{ error: string }>("POST", `/api/tasks/${task.id}/pull-request`, {});
      expect(res.status).toBe(409);
      expect(res.body.error).toContain("default branch");
    } finally {
      widgets.defaultBranch = "main";
    }
    expect(await resolveCommit(bare, `refs/heads/${task.branch}`)).toBeNull();
  });

  test("adoption takes this repository's pull request for the branch, never a fork's", async () => {
    const { task, worktree } = await startedTask("Forked name");
    await commitAll(worktree, `work on ${task.id}`);
    await call("PUT", "/api/github/token", { token: fake.token });
    const pulls = fake.repos.get("acme/widgets")?.pulls ?? [];
    const fromFork = {
      head: task.branch ?? "",
      headOwner: "someone",
      base: "main",
      body: "",
      state: "open" as const,
      version: 1,
    };
    pulls.push({ ...fromFork, number: pulls.length + 1, title: "From a fork" });
    pulls.push({
      ...fromFork,
      headOwner: "acme",
      number: pulls.length + 1,
      title: "Ours, by hand",
    });
    const adopted = await call<Task>("POST", `/api/tasks/${task.id}/pull-request`, {});
    expect(adopted.status).toBe(201);
    expect(adopted.body.pullRequest).toMatchObject({
      number: pulls.length,
      title: "Ours, by hand",
    });
  });
});

describe("refresh", () => {
  test("re-reads a linked pull request, closed ones too; polling reads only open ones", async () => {
    const { task, worktree } = await startedTask("Reopened later");
    await commitAll(worktree, `work on ${task.id}`);
    await call("PUT", "/api/github/token", { token: fake.token });
    const number =
      (await call<Task>("POST", `/api/tasks/${task.id}/pull-request`, {})).body.pullRequest
        ?.number ?? 0;
    fake.setState("acme/widgets", number, "closed");
    await core.services.git.poll();
    expect(getTask(core.db, task.id)?.pullRequest?.state).toBe("closed");

    // Closed: polling leaves it alone.
    fake.setState("acme/widgets", number, "open");
    fake.edit("acme/widgets", number, { title: "Renamed on GitHub", base: "develop" });
    const path = `/repos/acme/widgets/pulls/${number}`;
    const reads = () => fake.requests.filter((r) => r.path === path).length;
    const before = reads();
    await core.services.git.poll();
    expect(reads()).toBe(before);

    const refreshed = await call<GitRefresh>("POST", `/api/tasks/${task.id}/git/refresh`);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.github).toBeNull();
    expect(refreshed.body.pullRequest).toMatchObject({
      state: "open",
      title: "Renamed on GitHub",
      base: "develop",
    });
    expect(refreshed.body.git?.state).toBe("pr_open");
  });

  test("when only GitHub fails, the local state is saved and answered with the reason", async () => {
    const { task, worktree } = await startedTask("GitHub down");
    await commitAll(worktree, `work on ${task.id}`);
    await call("PUT", "/api/github/token", { token: fake.token });
    expect((await call("POST", `/api/tasks/${task.id}/pull-request`, {})).status).toBe(201);
    writeFiles(worktree, { "more.txt": "more\n" });

    fake.answerNext(500, { message: "boom" });
    const down = await call<GitRefresh>("POST", `/api/tasks/${task.id}/git/refresh`);
    expect(down.status).toBe(200);
    expect(down.body.github).toBe("GitHub answered 500. Try again in a moment.");
    expect(down.body.git).toMatchObject({ state: "uncommitted", uncommitted: 1 });

    await call("DELETE", "/api/github/token");
    const noToken = await call<GitRefresh>("POST", `/api/tasks/${task.id}/git/refresh`);
    expect(noToken.status).toBe(200);
    expect(noToken.body.github).toContain("No GitHub token");
    await call("PUT", "/api/github/token", { token: fake.token });
  });
});

describe("tokens", () => {
  test("gh's token is never read while VATAHA_GITHUB_API_URL points at a test API", async () => {
    let reads = 0;
    const spied = createGitService({
      db: core.db,
      bus: core.bus,
      tasks: core.services.tasks,
      githubApiUrl: fake.url,
      appOpen: () => false,
      ghToken: async () => {
        reads++;
        return "gh-token";
      },
    });
    cleanups.push(() => spied.dispose());
    const { task, worktree } = await startedTask("Spied");
    await commitAll(worktree, `work on ${task.id}`);
    await spied.saveToken(fake.token);
    expect((await spied.auth()).source).toBe("saved");
    await spied.openPullRequest(task.id, {});
    await spied.refresh(task.id);
    await spied.poll();
    expect(reads).toBe(0);
  });
});

test("a stored pull request has an https URL and an owner/name repository", () => {
  const pr = {
    provider: "github",
    number: 1,
    url: "https://github.com/acme/widgets/pull/1",
    repo: "acme/widgets",
    base: "main",
    title: "T",
    state: "open",
  };
  expect(pullRequestSchema.safeParse(pr).success).toBe(true);
  for (const bad of [
    { url: "http://github.com/acme/widgets/pull/1" },
    { url: "javascript:alert(1)" },
    { repo: "acme" },
    { repo: "acme/widgets/extra" },
    { repo: "../x" },
  ]) {
    expect([bad, pullRequestSchema.safeParse({ ...pr, ...bad }).success]).toEqual([bad, false]);
  }
});
