import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configFromEnv } from "../main";
import { makeTempDir } from "../testing";
import { gitOk, resolveCommit } from "../workspaces/git";
import { commitAll, makeRepo, writeFiles } from "../workspaces/test-repo";
import { gitStateOf, PushError, pushBranch, readBranch } from "./branch";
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

  test("only github.com offers pull requests; ssh aliases resolve first", async () => {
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
      ["https://gitlab.com/group/sub/project.git", "gitlab.com"],
      ["git@bitbucket.org:acme/widgets.git", "bitbucket.org"],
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

  test("only the last lines and characters are kept", () => {
    const raw = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
    expect(cleanOutput(raw, 20, 2_000).split("\n")).toHaveLength(20);
    expect(cleanOutput(raw, 20, 2_000).startsWith("line 10")).toBe(true);
    expect([...cleanOutput("😀".repeat(50), 20, 10)]).toHaveLength(10);
    expect(cleanLine("a\n  b\tc", 100)).toBe("a b c");
  });
});

test("the derived state puts a finished pull request first, then local work", () => {
  const clean = { uncommitted: 0, unpushed: 0, pushed: false };
  expect(gitStateOf(clean, null)).toBe("no_changes");
  expect(gitStateOf({ ...clean, pushed: true }, null)).toBe("pushed");
  expect(gitStateOf({ ...clean, uncommitted: 2, unpushed: 1 }, "open")).toBe("uncommitted");
  expect(gitStateOf({ ...clean, unpushed: 1, pushed: true }, "open")).toBe("committed");
  expect(gitStateOf({ ...clean, pushed: true }, "open")).toBe("pr_open");
  expect(gitStateOf({ ...clean, uncommitted: 1 }, "merged")).toBe("pr_merged");
  expect(gitStateOf(clean, "closed")).toBe("pr_closed");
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
      uncommitted: 0,
      unpushed: 0,
      pushed: false,
    });
    writeFiles(repo, { "a.txt": "a\n" });
    expect((await readBranch(repo, "vataha/feature", repo, base))?.uncommitted).toBe(1);
    await commitAll(repo, "add a");
    expect(await readBranch(repo, "vataha/feature", repo, base)).toEqual({
      uncommitted: 0,
      unpushed: 1,
      pushed: false,
    });
    expect(await pushBranch(repo, "vataha/feature")).toBe("pushed");
    expect(await resolveCommit(bare, "refs/heads/vataha/feature")).toBe(
      await resolveCommit(repo, "HEAD"),
    );
    expect(await readBranch(repo, "vataha/feature", repo, base)).toEqual({
      uncommitted: 0,
      unpushed: 0,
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
