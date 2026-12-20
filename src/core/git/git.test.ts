import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configFromEnv } from "../main";
import { makeTempDir } from "../testing";
import { git, gitOk, resolveCommit } from "../workspaces/git";
import { commitAll, makeRepo, writeFiles } from "../workspaces/test-repo";
import {
  gitStateOf,
  operationInProgress,
  PushError,
  pushBranch,
  readBranch,
  unpushedPaths,
} from "./branch";
import { cleanLine, cleanOutput } from "./clean";
import { type FakeGitHub, startFakeGitHub } from "./fake-github";
import { GitHubError, gitHub } from "./github";
import { describeRemote, parseRemote } from "./remote";

const cleanups: (() => unknown)[] = [];
afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

describe("remotes", () => {
  test("https, scp-like and ssh:// URLs; paths are not remotes", () => {
    expect(parseRemote("https://github.com/acme/widgets.git")).toEqual({
      transport: "https",
      host: "github.com",
      path: "acme/widgets",
    });
    expect(parseRemote("https://x-access-token:secret@GitHub.com/acme/widgets/")).toEqual({
      transport: "https",
      host: "github.com",
      path: "acme/widgets",
    });
    expect(parseRemote("git@github.com:acme/widgets.git")).toEqual({
      transport: "ssh",
      host: "github.com",
      path: "acme/widgets",
    });
    expect(parseRemote("ssh://git@ssh.github.com:443/acme/widgets.git")?.host).toBe(
      "ssh.github.com",
    );
    for (const path of [
      "/srv/widgets.git",
      "../widgets",
      "C:/repos/widgets",
      "C:\\repos\\w",
      "file:///srv/w",
    ]) {
      expect([path, parseRemote(path)]).toEqual([path, null]);
    }
  });

  test("known hosts offer pull requests; ssh aliases resolve first", async () => {
    const aliases: Record<string, string> = { work: "github.com", gh443: "ssh.github.com" };
    const resolve = async (alias: string) => aliases[alias] ?? null;
    const github = {
      host: "github.com",
      provider: "github" as const,
      repo: { owner: "acme", name: "widgets" },
    };
    expect(await describeRemote("https://github.com/acme/widgets.git", resolve)).toEqual(github);
    expect(await describeRemote("git@work:acme/widgets.git", resolve)).toEqual(github);
    expect(await describeRemote("git@gh443:acme/widgets.git", resolve)).toEqual(github);
    // GitHub Enterprise and every other host: no provider in v0.1.
    for (const [url, host] of [
      ["https://github.mycompany.com/acme/widgets.git", "github.mycompany.com"],
    ] as const) {
      expect(await describeRemote(url, resolve)).toEqual({ host, provider: null, repo: null });
    }
    expect((await describeRemote("https://github.com/../user", resolve)).provider).toBeNull();
    // An https URL is never treated as an ssh alias.
    expect((await describeRemote("https://work/acme/widgets.git", resolve)).provider).toBeNull();
    expect(await describeRemote("/srv/widgets.git", resolve)).toEqual({
      host: null,
      provider: null,
      repo: null,
    });
  });
});

describe("cleaning git's and GitHub's words", () => {
  test("credentials are masked and control sequences removed", () => {
    const raw =
      "\x1b[31merror:\x1b[0m unable to access 'https://x-access-token:ghp_secret@github.com/a/b/'\r\nfatal: done\u202e";
    const clean = cleanOutput(raw, 20, 2_000);
    expect(clean).toBe("error: unable to access 'https://***@github.com/a/b/'\nfatal: done");
    expect(clean).not.toContain("ghp_secret");
  });

  test("query strings and fragments in URLs are masked whole", () => {
    const raw =
      "fatal: unable to access 'http://127.0.0.1:9/acme/w.git?access_token=SECRET_D/': refused\n" +
      "see https://u:p@ss@example.invalid/a#token=SECRET_E and https://example.invalid/b?x=1";
    const clean = cleanOutput(raw, 20, 2_000);
    expect(clean).not.toMatch(/SECRET|p@ss|x=1/);
    expect(clean).toContain("'http://127.0.0.1:9/acme/w.git?***'");
    expect(clean).toContain("https://***@example.invalid/a#***");
  });

  test("only the last lines and characters are kept", () => {
    const raw = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
    expect(cleanOutput(raw, 20, 2_000).split("\n")).toHaveLength(20);
    expect(cleanOutput(raw, 20, 2_000).startsWith("line 10")).toBe(true);
    expect([...cleanOutput("😀".repeat(50), 20, 10)]).toHaveLength(10);
    expect(cleanLine("a\n  b\tc", 100)).toBe("a b c");
  });
});

test("the derived state puts a finished pull request first, then local work", () => {
  const clean = { uncommitted: 0, unpushed: 0, behind: 0, pushed: false };
  expect(gitStateOf(clean, null)).toBe("no_changes");
  expect(gitStateOf({ ...clean, pushed: true }, null)).toBe("pushed");
  expect(gitStateOf({ ...clean, uncommitted: 2, unpushed: 1 }, "open")).toBe("uncommitted");
  expect(gitStateOf({ ...clean, unpushed: 1, pushed: true }, "open")).toBe("committed");
  expect(gitStateOf({ ...clean, pushed: true }, "open")).toBe("pr_open");
  expect(gitStateOf({ ...clean, uncommitted: 1 }, "merged")).toBe("pr_merged");
  expect(gitStateOf(clean, "closed")).toBe("pr_closed");
  expect(gitStateOf({ ...clean, uncommitted: 1, unpushed: 1, behind: 1 }, "open")).toBe("diverged");
});

test("tests read no git configuration but each repository's own", async () => {
  const lonely = await makeRepo();
  // A system file like a CI runner's and a home like a developer's, planted so the test means
  // the same on every machine. (`config --system --list` would read the system file anyway:
  // naming the scope asks for the file itself, whatever GIT_CONFIG_NOSYSTEM says.)
  const home = makeTempDir("vataha-home-");
  cleanups.push(() => rmSync(lonely, { recursive: true, force: true }));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  writeFiles(home, {
    "system-gitconfig": '[safe]\n\tdirectory = *\n[filter "lfs"]\n\trequired = true\n',
    ".gitconfig": "[push]\n\tfollowTags = true\n",
    ".config/git/config": "[commit]\n\tgpgsign = true\n",
  });
  const listed = await git(lonely, ["config", "--list", "--show-scope"], {
    GIT_CONFIG_SYSTEM: join(home, "system-gitconfig"),
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
  });
  expect(listed.exitCode).toBe(0);
  const scopes = new Set(
    listed.stdout
      .trim()
      .split("\n")
      .map((line) => line.split("\t")[0]),
  );
  expect([...scopes]).toEqual(["local"]);
});

describe("a branch against a local bare origin", () => {
  let repo: string;
  let bare: string;
  let base: string;
  beforeAll(async () => {
    repo = await makeRepo();
    bare = makeTempDir("vataha-origin-");
    await gitOk(bare, ["init", "--bare", "-q", "-b", "main"]);
    await gitOk(repo, ["remote", "add", "origin", bare]);
    await gitOk(repo, ["push", "-q", "origin", "main"]);
    base = (await resolveCommit(repo, "main")) ?? "";
    await gitOk(repo, ["switch", "-q", "-c", "vataha/feature"]);
    cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
    cleanups.push(() => rmSync(bare, { recursive: true, force: true }));
  });

  test("status, push, up to date", async () => {
    expect(await readBranch(repo, "vataha/feature", repo, base)).toEqual({
      untracked: 0,
      ahead: 0,
      uncommitted: 0,
      unpushed: 0,
      behind: 0,
      pushed: false,
    });
    writeFiles(repo, { "a.txt": "a\n" });
    expect((await readBranch(repo, "vataha/feature", repo, base))?.uncommitted).toBe(1);
    await commitAll(repo, "add a");
    expect(await readBranch(repo, "vataha/feature", repo, base)).toEqual({
      untracked: 0,
      ahead: 1,
      uncommitted: 0,
      unpushed: 1,
      behind: 0,
      pushed: false,
    });
    expect(await pushBranch(repo, "vataha/feature")).toBe("pushed");
    expect(await resolveCommit(bare, "refs/heads/vataha/feature")).toBe(
      await resolveCommit(repo, "HEAD"),
    );
    expect(await readBranch(repo, "vataha/feature", repo, base)).toEqual({
      untracked: 0,
      ahead: 0,
      uncommitted: 0,
      unpushed: 0,
      behind: 0,
      pushed: true,
    });
    expect(await pushBranch(repo, "vataha/feature")).toBe("up_to_date");
    // The upstream is set, as `git push -u` does.
    expect((await gitOk(repo, ["rev-parse", "--abbrev-ref", "@{upstream}"])).trim()).toBe(
      "origin/vataha/feature",
    );
    expect(await readBranch(repo, "gone", repo, base)).toBeNull();
  });

  test("a rejected push shows git's reason and a next step, and never forces", async () => {
    const other = makeTempDir("vataha-clone-");
    cleanups.push(() => rmSync(other, { recursive: true, force: true }));
    await gitOk(other, ["clone", "-q", "-b", "vataha/feature", bare, "."]);
    await gitOk(other, ["config", "user.name", "Other"]);
    await gitOk(other, ["config", "user.email", "other@example.invalid"]);
    writeFiles(other, { "b.txt": "b\n" });
    await commitAll(other, "from elsewhere");
    await gitOk(other, ["push", "-q", "origin", "vataha/feature"]);
    const theirs = await resolveCommit(bare, "refs/heads/vataha/feature");

    writeFiles(repo, { "c.txt": "c\n" });
    await commitAll(repo, "here");
    const failure = await pushBranch(repo, "vataha/feature").catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(PushError);
    const message = (failure as PushError).message;
    expect(message).toStartWith("git push failed:");
    expect(message).toContain("[rejected]");
    expect(message).toContain("never force-pushes");
    expect(await resolveCommit(bare, "refs/heads/vataha/feature")).toBe(theirs);
  });

  test("no origin is a refusal from git, not a hang", async () => {
    const lonely = await makeRepo();
    cleanups.push(() => rmSync(lonely, { recursive: true, force: true }));
    await expect(pushBranch(lonely, "main")).rejects.toBeInstanceOf(PushError);
  });
});

/** A repository on `vataha/t` with origin a local bare repository holding `main`. */
async function withOrigin(): Promise<{ repo: string; bare: string; base: string }> {
  const repo = await makeRepo();
  const bare = makeTempDir("vataha-origin-");
  cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
  cleanups.push(() => rmSync(bare, { recursive: true, force: true }));
  await gitOk(bare, ["init", "--bare", "-q", "-b", "main"]);
  await gitOk(repo, ["remote", "add", "origin", bare]);
  await gitOk(repo, ["push", "-q", "origin", "main"]);
  const base = (await resolveCommit(repo, "main")) ?? "";
  await gitOk(repo, ["switch", "-q", "-c", "vataha/t"]);
  return { repo, bare, base };
}

const refsOf = async (bare: string) =>
  (await gitOk(bare, ["for-each-ref", "--format=%(refname)"])).trim().split("\n");

describe("what a push sends", () => {
  test("the branch alone: no tags, even with push.followTags", async () => {
    const { repo, bare } = await withOrigin();
    await commitAll(repo, "work");
    await gitOk(repo, ["tag", "-a", "v9.9.9", "-m", "by the agent"]);
    await gitOk(repo, ["config", "push.followTags", "true"]);
    expect(await pushBranch(repo, "vataha/t")).toBe("pushed");
    expect(await refsOf(bare)).toEqual(["refs/heads/main", "refs/heads/vataha/t"]);
    expect(await pushBranch(repo, "vataha/t")).toBe("up_to_date");
  });

  test("a configured force refspec is ignored: nothing else goes, nothing is forced", async () => {
    const { repo, bare } = await withOrigin();
    await commitAll(repo, "first");
    expect(await pushBranch(repo, "vataha/t")).toBe("pushed");
    const pushed = await resolveCommit(bare, "refs/heads/vataha/t");
    await gitOk(repo, ["branch", "other"]);
    await gitOk(repo, ["config", "remote.origin.push", "+refs/heads/*:refs/heads/*"]);
    await gitOk(repo, ["commit", "-q", "--amend", "--allow-empty", "-m", "rewritten"]);
    await expect(pushBranch(repo, "vataha/t")).rejects.toBeInstanceOf(PushError);
    expect(await resolveCommit(bare, "refs/heads/vataha/t")).toBe(pushed);
    expect(await refsOf(bare)).toEqual(["refs/heads/main", "refs/heads/vataha/t"]);
  });

  test("submodules are never pushed, whatever push.recurseSubmodules says", async () => {
    const sub = makeTempDir("vataha-sub-origin-");
    cleanups.push(() => rmSync(sub, { recursive: true, force: true }));
    await gitOk(sub, ["init", "--bare", "-q", "-b", "main"]);
    const seed = await makeRepo();
    cleanups.push(() => rmSync(seed, { recursive: true, force: true }));
    await gitOk(seed, ["push", "-q", sub, "main"]);
    const { repo, bare } = await withOrigin();
    const file = ["-c", "protocol.file.allow=always"];
    await gitOk(repo, [...file, "submodule", "add", "-q", sub, "sub"]);
    await commitAll(repo, "add sub");
    const inner = join(repo, "sub");
    for (const [key, value] of [
      ["user.name", "T"],
      ["user.email", "t@example.invalid"],
    ] as const) {
      await gitOk(inner, ["config", key, value]);
    }
    await gitOk(inner, ["checkout", "-q", "main"]);
    writeFiles(inner, { "s.txt": "agent change\n" });
    await commitAll(inner, "on the submodule's main");
    await commitAll(repo, "bump sub");
    const before = await resolveCommit(sub, "refs/heads/main");
    await gitOk(repo, ["config", "push.recurseSubmodules", "on-demand"]);
    await gitOk(repo, ["config", "protocol.file.allow", "always"]);
    expect(await pushBranch(repo, "vataha/t")).toBe("pushed");
    expect(await resolveCommit(sub, "refs/heads/main")).toBe(before);
    expect(await resolveCommit(bare, "refs/heads/vataha/t")).toBe(
      await resolveCommit(repo, "HEAD"),
    );
  });

  test("a single-branch clone learns origin has the branch, push after push", async () => {
    const { bare, base } = await withOrigin();
    const clone = makeTempDir("vataha-single-");
    cleanups.push(() => rmSync(clone, { recursive: true, force: true }));
    await gitOk(clone, ["clone", "-q", "--single-branch", "-b", "main", bare, "."]);
    await gitOk(clone, ["config", "user.name", "T"]);
    await gitOk(clone, ["config", "user.email", "t@example.invalid"]);
    await gitOk(clone, ["switch", "-q", "-c", "vataha/t"]);
    for (const message of ["one", "two"]) {
      await commitAll(clone, message);
      expect(await pushBranch(clone, "vataha/t")).toBe("pushed");
      expect(await readBranch(clone, "vataha/t", clone, base)).toEqual({
        untracked: 0,
        ahead: 0,
        uncommitted: 0,
        unpushed: 0,
        behind: 0,
        pushed: true,
      });
    }
    expect(await pushBranch(clone, "vataha/t")).toBe("up_to_date");
  });

  test("unpushed counts only the task's commits after a rebase onto a newer main", async () => {
    const { repo, base } = await withOrigin();
    await gitOk(repo, ["switch", "-q", "main"]);
    for (let i = 0; i < 3; i++) await commitAll(repo, `main ${i}`);
    await gitOk(repo, ["push", "-q", "origin", "main"]);
    await gitOk(repo, ["switch", "-q", "vataha/t"]);
    writeFiles(repo, { "t.txt": "t\n" });
    await commitAll(repo, "the task's one commit");
    await gitOk(repo, ["rebase", "-q", "main"]);
    expect((await readBranch(repo, "vataha/t", repo, base))?.unpushed).toBe(1);
    expect(await unpushedPaths(repo, "vataha/t", base)).toEqual(["t.txt"]);
  });

  test("history rewritten after a push reads as diverged", async () => {
    const { repo, base } = await withOrigin();
    await commitAll(repo, "first");
    await pushBranch(repo, "vataha/t");
    await gitOk(repo, ["commit", "-q", "--amend", "--allow-empty", "-m", "amended"]);
    const status = await readBranch(repo, "vataha/t", repo, base);
    expect(status).toEqual({
      untracked: 0,
      ahead: 1,
      uncommitted: 0,
      unpushed: 1,
      behind: 1,
      pushed: true,
    });
    expect(status && gitStateOf(status, "open")).toBe("diverged");
  });

  test("files copied in for setup are not uncommitted; committed ones are found", async () => {
    const { repo, base } = await withOrigin();
    writeFiles(repo, { ".env.local": "SECRET=1\n", "app.ts": "x\n" });
    const copied = new Set([".env.local"]);
    expect((await readBranch(repo, "vataha/t", repo, base, copied))?.uncommitted).toBe(1);
    await commitAll(repo, "everything");
    await gitOk(repo, ["rm", "-q", ".env.local"]);
    await commitAll(repo, "oops, removed again");
    // Still in the history being pushed.
    expect(await unpushedPaths(repo, "vataha/t", base)).toEqual([".env.local", "app.ts"]);
  });

  test("an operation in progress is named", async () => {
    const { repo } = await withOrigin();
    expect(await operationInProgress(repo)).toBeNull();
    writeFiles(repo, { "README.md": "branch\n" });
    await commitAll(repo, "branch side");
    await gitOk(repo, ["switch", "-q", "main"]);
    writeFiles(repo, { "README.md": "main\n" });
    await commitAll(repo, "main side");
    await gitOk(repo, ["switch", "-q", "vataha/t"]);
    expect((await git(repo, ["rebase", "main"])).exitCode).not.toBe(0);
    expect(await operationInProgress(repo)).toBe("rebase");
    await gitOk(repo, ["rebase", "--abort"]);
    expect((await git(repo, ["merge", "main"])).exitCode).not.toBe(0);
    expect(await operationInProgress(repo)).toBe("merge");
  });

  test("a push that hangs is stopped and says it timed out", async () => {
    const { repo } = await withOrigin();
    await commitAll(repo, "work");
    // A transport that never answers: ssh is this command, which sleeps.
    await gitOk(repo, ["remote", "set-url", "origin", "ssh://example.invalid/acme/w.git"]);
    await gitOk(repo, [
      "config",
      "core.sshCommand",
      `"${process.execPath}" -e "Bun.sleepSync(60000)"`,
    ]);
    const started = Date.now();
    const failure = await pushBranch(repo, "vataha/t", 1_000).catch((e: unknown) => e);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(failure).toBeInstanceOf(PushError);
    expect((failure as Error).message).toStartWith("git push did not finish within 1 s");
  });
});

describe("GitHub's API", () => {
  let fake: FakeGitHub;
  const repo = { owner: "acme", name: "widgets" };
  beforeAll(() => {
    fake = startFakeGitHub();
    fake.repos.set("acme/widgets", { defaultBranch: "trunk", pulls: [] });
    cleanups.push(() => fake.stop());
  });

  test("reads, creates, and reads again with an ETag", async () => {
    const api = gitHub(fake.url, fake.token);
    expect(await api.defaultBranch(repo)).toBe("trunk");
    const pull = await api.createPull(repo, {
      title: "T",
      body: "B",
      head: "vataha/x",
      base: "trunk",
    });
    expect(pull).toEqual({
      number: 1,
      url: "https://github.com/acme/widgets/pull/1",
      base: "trunk",
      title: "T",
      state: "open",
    });
    const first = await api.getPull(repo, 1, null);
    expect(first?.pull.state).toBe("open");
    expect(await api.getPull(repo, 1, first?.etag ?? null)).toBeNull();
    fake.setState("acme/widgets", 1, "merged");
    expect((await api.getPull(repo, 1, first?.etag ?? null))?.pull.state).toBe("merged");
    expect(await api.openPullFrom(repo, "vataha/x")).toBeNull();

    const again = await api
      .createPull(repo, { title: "T", body: "B", head: "vataha/y", base: "trunk" })
      .then(() => api.createPull(repo, { title: "T", body: "B", head: "vataha/y", base: "trunk" }))
      .catch((e: unknown) => e);
    expect(again).toBeInstanceOf(GitHubError);
    expect((again as GitHubError).status).toBe(422);
    expect((again as GitHubError).message).toContain("already exists");
    expect((await api.openPullFrom(repo, "vataha/y"))?.number).toBe(2);
  });

  test("feedback pages stay on the API host and distinguish unavailable checks from empty results", async () => {
    const paths: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        paths.push(url.pathname);
        if (url.pathname.endsWith("/pulls/1"))
          return Response.json({ number: 1, head: { sha: "a".repeat(40) } });
        if (url.pathname.endsWith("/check-runs"))
          return Response.json({ message: "unreadable token detail" }, { status: 403 });
        if (url.pathname.endsWith("/status")) return Response.json({ statuses: [] });
        if (url.pathname.endsWith("/reviews"))
          return Response.json([{ id: 5, state: "PENDING", user: null, body: "private draft" }]);
        if (url.pathname.endsWith("/pulls/1/comments"))
          return Response.json([
            {
              id: 4,
              user: null,
              body: "outdated",
              created_at: "2026-01-01",
              path: "old.ts",
              original_line: 17,
              line: null,
            },
          ]);
        if (url.pathname.endsWith("/issues/1/comments")) {
          const page = Number(url.searchParams.get("page"));
          return Response.json(
            Array.from({ length: page }, (_, i) => ({
              id: i + 1,
              user: null,
              body: `Page ${i + 1}`,
              created_at: "2026-01-01",
            })),
            {
              headers: page === 1 ? { link: '<https://example.invalid/private>; rel="next"' } : {},
            },
          );
        }
        return new Response(null, { status: 404 });
      },
    });
    try {
      const feedback = await gitHub(server.url.href, fake.token).feedback(
        repo,
        1,
        new AbortController().signal,
      );
      expect(paths.filter((path) => path.endsWith("/issues/1/comments"))).toHaveLength(2);
      expect(feedback.entries.map((entry) => entry.body)).toEqual(["outdated", "Page 1", "Page 2"]);
      expect(feedback.entries[0]?.location).toBe("old.ts:17 (original)");
      expect(feedback.warnings).toHaveLength(1);
      expect(feedback.warnings[0]).toContain("Checks unavailable");
      expect(JSON.stringify(feedback)).not.toContain("unreadable token detail");
    } finally {
      await server.stop(true);
    }
  });

  test("review replies require a confirmed creation on the selected thread and never auto-retry", async () => {
    const api = gitHub(fake.url, fake.token);
    const before = fake.requests.length;
    fake.answerNext(403, { message: "private GitHub details" });
    await expect(api.reply(repo, 1, 33, "hello")).rejects.toThrow(
      "Check pull request write access",
    );
    fake.answerNext(201, { id: 42, in_reply_to_id: 34 });
    await expect(api.reply(repo, 1, 33, "hello")).rejects.toThrow("Check the thread");
    fake.answerNext(500, { message: "private GitHub details" });
    await expect(api.reply(repo, 1, 33, "hello")).rejects.toThrow("Check the thread");
    expect(fake.requests.slice(before).map((r) => r.method)).toEqual(["POST", "POST", "POST"]);
  });

  test("truncated inline lists expose no hash for posting to the incomplete thread", async () => {
    fake.answerNext(200, { number: 1, head: { sha: "a".repeat(40) } });
    const entry = {
      id: 33,
      user: null,
      body: "Please fix",
      created_at: "2026-04-10T10:45:00Z",
      path: "x.ts",
      line: 3,
    };
    fake.answerNext(200, [entry], { link: '<https://example.invalid/page>; rel="next"' });
    fake.answerNext(403, { message: "private GitHub details" });
    const partial = await gitHub(fake.url, fake.token).feedback(
      repo,
      1,
      new AbortController().signal,
      "inline",
    );
    expect(partial.entries).toHaveLength(1);
    expect(partial.entries[0]?.threadHash).toBeUndefined();
    expect(partial.warnings).toHaveLength(1);
  });

  test("errors say what happened; rate limits say when to come back", async () => {
    const fail = (status: number) => (e: unknown) => {
      expect(e).toBeInstanceOf(GitHubError);
      expect((e as GitHubError).status).toBe(status);
      return (e as GitHubError).message;
    };
    expect(await gitHub(fake.url, "wrong").defaultBranch(repo).catch(fail(401))).toContain(
      "gh auth login",
    );
    const api = gitHub(fake.url, fake.token);
    expect(await api.defaultBranch({ owner: "acme", name: "nope" }).catch(fail(404))).toContain(
      "private repository",
    );
    const reset = Math.floor(Date.now() / 1000) + 600;
    fake.answerNext(
      403,
      { message: "API rate limit exceeded" },
      {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(reset),
      },
    );
    const limited = await api.defaultBranch(repo).catch((e: unknown) => e);
    expect((limited as GitHubError).retryAt).toBe(reset * 1000);
    expect((limited as GitHubError).message).toContain("rate limit");
    fake.answerNext(500, { message: "boom" });
    expect(await api.defaultBranch(repo).catch(fail(500))).toContain("Try again");
  });

  test("the token never follows a redirect to another host; a page link must be https", async () => {
    const api = gitHub(fake.url, fake.token);
    fake.answerNext(301, null, { location: "https://elsewhere.invalid/repos/acme/widgets" });
    expect(await api.defaultBranch(repo).catch((e: unknown) => (e as Error).message)).toContain(
      "moved",
    );
    fake.answerNext(200, {
      number: 9,
      html_url: "javascript:alert(1)",
      state: "open",
      base: { ref: "trunk" },
    });
    await expect(api.getPull(repo, 9, null)).rejects.toBeInstanceOf(GitHubError);
  });
});

test("VATAHA_GITHUB_API_URL is for tests: it points only at this computer", () => {
  const read = (url: string) =>
    // The data folder is only named, never created.
    configFromEnv({ VATAHA_DATA_DIR: join(tmpdir(), "vataha-unused"), VATAHA_GITHUB_API_URL: url })
      .githubApiUrl;
  for (const url of [
    "http://127.0.0.1:4831",
    "https://127.0.0.1:4831/api/v3",
    "http://localhost:4831",
    "http://[::1]:4831",
  ]) {
    expect(read(url)).toBe(url);
  }
  expect(read("")).toBeNull();
  for (const bad of [
    "https://attacker.example",
    "https://ghe.example/api/v3",
    "http://example.com",
    "http://127.0.0.1.attacker.example",
    "https://user:pass@127.0.0.1",
    "ftp://127.0.0.1",
    "not a url",
  ]) {
    expect(() => read(bad)).toThrow("VATAHA_GITHUB_API_URL");
  }
});
