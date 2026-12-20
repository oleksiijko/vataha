import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { hostingSaveSchema } from "@shared/git-hosting";
import { issueAddress } from "@shared/issue";
import { openDatabase } from "../db/db";
import { makeTempDir } from "../testing";
import { cloneAuth } from "./clone-auth";
import { hostingConnections } from "./connections";
import { startFakeGitHub } from "./fake-github";
import { gitHub } from "./github";
import { hostingApi } from "./providers";
import { describeRemote } from "./remote";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const repo = { owner: "team/sub", name: "app" };
const source = { owner: "person", name: "app" };
const credential = {
  host: "git.example",
  provider: "gitlab" as const,
  revision: 1,
  username: "",
  token: "test-only-secret",
};
function responses(values: { body: unknown; status?: number; headers?: Record<string, string> }[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  return {
    calls,
    request: async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const value = values.shift();
      if (!value) throw new Error("Unexpected request");
      return Response.json(value.body, { status: value.status ?? 200, headers: value.headers });
    },
  };
}
const labProject = { id: 4, path_with_namespace: "team/sub/app", default_branch: "main" };
const labPull = {
  iid: 7,
  web_url: "https://git.example/team/sub/app/-/merge_requests/7",
  title: "Fix",
  target_branch: "main",
  state: "opened",
};
const bbPull = {
  id: 7,
  links: { html: { href: "https://bitbucket.org/team/app/pull-requests/7" } },
  title: "Fix",
  destination: { branch: { name: "main" } },
  state: "OPEN",
};

test("remote provider follows SSH aliases and configured hosts, with nested namespaces", async () => {
  const alias = async (host: string) =>
    ({ work: "git.example", cloud: "altssh.bitbucket.org" })[host as "work" | "cloud"] ?? null;
  const configured = (host: string) => (host === "git.example" ? ("gitlab" as const) : null);
  expect(await describeRemote("git@work:team/sub/app.git", alias, configured)).toEqual({
    host: "git.example",
    provider: "gitlab",
    repo,
  });
  expect((await describeRemote("git@cloud:team/app.git", alias)).provider).toBe("bitbucket");
  expect((await describeRemote("https://gitlab.com/team/sub/app.git", alias)).provider).toBe(
    "gitlab",
  );
  expect((await describeRemote("https://git.example/team/app.git", alias)).provider).toBeNull();
  for (const url of [
    "http://gitlab.com/team/app.git",
    "https://secret@gitlab.com/team/app.git",
    "https://gitlab.com/team/../app.git",
  ])
    expect((await describeRemote(url, alias)).provider).toBeNull();
  expect(issueAddress("https://git.example/team/sub/app/-/issues/3#note")).toEqual({
    host: "git.example",
    ...repo,
    number: 3,
    url: "https://git.example/team/sub/app/-/issues/3",
  });
});

test("credentials are write-only, revision guarded after deletion, and clones use process-only HTTPS credentials", () => {
  const dir = makeTempDir();
  const db = openDatabase(dir);
  cleanups.push(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const connections = hostingConnections(db);
  const { revision: _, ...fields } = credential;
  const input = hostingSaveSchema.parse({ ...fields, expectedRevision: 0 });
  const saved = connections.save(input);
  expect(JSON.stringify(saved)).not.toContain(credential.token);
  expect(() => connections.save(input)).toThrow("changed since");
  const env = cloneAuth(db, "https://git.example/team/app.git");
  expect(env.GIT_CONFIG_KEY_0).toBe("http.https://git.example/.extraHeader");
  expect(env.GIT_CONFIG_VALUE_1).toBe("false");
  expect(env.GIT_CONFIG_VALUE_3).toBe("true");
  expect(cloneAuth(db, "http://git.example/team/app.git")).toEqual({});
  expect(cloneAuth(db, "https://other.example/team/app.git")).toEqual({});
  expect(cloneAuth(db, "git@git.example:team/app.git")).toEqual({});
  connections.forget("git.example", 1);
  expect(() => connections.save(input)).toThrow("changed since");
  expect(connections.secret("git.example")?.token).toBeNull();
  expect(hostingSaveSchema.safeParse({ ...input, host: "http://git.example" }).success).toBe(false);
  expect(hostingSaveSchema.safeParse({ ...input, host: "bitbucket.org" }).success).toBe(false);
});

test("GitLab fork MR is created at the source with the upstream target ID and status read there", async () => {
  const transport = responses([
    { body: { ...labProject, forked_from_project: { path_with_namespace: "team/sub/app" } } },
    { body: labProject },
    { body: labPull },
    { body: { ...labPull, state: "merged" } },
  ]);
  const api = hostingApi("gitlab", "git.example", credential, transport.request);
  expect(await api.target(source)).toEqual(repo);
  expect(
    (
      await api.createPull(
        repo,
        { title: "Fix", body: "Text", head: "topic", base: "main" },
        source,
      )
    ).state,
  ).toBe("open");
  expect(transport.calls[2]?.url).toBe(
    "https://git.example/api/v4/projects/person%2Fapp/merge_requests",
  );
  expect(JSON.parse(String(transport.calls[2]?.init.body))).toMatchObject({
    source_branch: "topic",
    target_project_id: 4,
  });
  expect((await api.getPull(repo, 7, null))?.pull.state).toBe("merged");
  expect(transport.calls[3]?.url).toContain("projects/team%2Fsub%2Fapp/merge_requests/7");
  expect(
    transport.calls.every(
      (call) => call.init.redirect === "manual" && call.url.startsWith("https://git.example/"),
    ),
  ).toBe(true);
});

test("Bitbucket uses email Basic auth and upstream destination with explicit fork source", async () => {
  const transport = responses([
    {
      body: {
        full_name: "person/app",
        mainbranch: { name: "main" },
        parent: { full_name: "team/app" },
      },
    },
    { body: bbPull },
    { body: { ...bbPull, state: "DECLINED" } },
  ]);
  const api = hostingApi(
    "bitbucket",
    "bitbucket.org",
    { ...credential, provider: "bitbucket", host: "bitbucket.org", username: "person@example.com" },
    transport.request,
  );
  const target = await api.target(source);
  expect(target).toEqual({ owner: "team", name: "app" });
  await api.createPull(target, { title: "Fix", body: "Text", head: "topic", base: "main" }, source);
  expect(JSON.parse(String(transport.calls[1]?.init.body))).toMatchObject({
    source: { repository: { full_name: "person/app" } },
    destination: { repository: { full_name: "team/app" } },
  });
  expect(new Headers(transport.calls[1]?.init.headers).get("authorization")).toBe(
    `Basic ${Buffer.from(`person@example.com:${credential.token}`).toString("base64")}`,
  );
  expect((await api.getPull(target, 7, null))?.pull.state).toBe("closed");
});

test("GitLab imports the complete issue thread and refuses a partial snapshot", async () => {
  const issue = {
    id: 9,
    iid: 3,
    title: "Issue",
    description: "Text",
    web_url: "https://git.example/team/sub/app/-/issues/3",
    labels: ["bug"],
    author: { username: "someone" },
    created_at: "2026-12-01",
  };
  const note = { id: 10, body: "Reply", author: null, created_at: "2026-12-02" };
  const transport = responses([
    { body: issue },
    { body: [note], headers: { "x-next-page": "2" } },
    { body: [{ ...note, id: 11 }] },
    { body: issue },
    { body: {}, status: 403 },
  ]);
  const api = hostingApi("gitlab", "git.example", credential, transport.request);
  expect((await api.issueThread(repo, 3)).comments).toHaveLength(2);
  await expect(api.issueThread(repo, 3)).rejects.toThrow("git.example refused access (403)");
});

test("retired Bitbucket issue URLs are refused without a network request", async () => {
  const transport = responses([]);
  const api = hostingApi("bitbucket", "bitbucket.org", null, transport.request);
  await expect(api.issueThread(source, 3)).rejects.toThrow("removed its native issue tracker");
  expect(transport.calls).toHaveLength(0);
});

test("redirects and permission refusals identify the host without echoing response secrets", async () => {
  for (const status of [301, 401, 403, 404, 500]) {
    const transport = responses([
      { body: { message: credential.token }, status, headers: { location: "http://evil.example" } },
    ]);
    const api = hostingApi("gitlab", "git.example", credential, transport.request);
    try {
      await api.defaultBranch(repo);
      throw new Error("Expected refusal");
    } catch (error) {
      expect(String(error)).toContain("git.example");
      expect(String(error)).not.toContain(credential.token);
    }
    expect(transport.calls).toHaveLength(1);
  }
});

test("GitHub fork targets qualify the source owner and read status in the upstream repository", async () => {
  const fake = startFakeGitHub();
  cleanups.push(() => fake.stop());
  fake.repos.set("team/app", { defaultBranch: "main", pulls: [] });
  fake.answerNext(200, { default_branch: "main", fork: true, parent: { full_name: "team/app" } });
  const api = gitHub(fake.url, fake.token);
  const target = await api.target(source);
  expect(target).toEqual({ owner: "team", name: "app" });
  const pull = await api.createPull(
    target,
    { title: "Fix", body: "Text", head: "topic", base: "main" },
    source,
  );
  expect(fake.repos.get("team/app")?.pulls[0]?.headOwner).toBe("person");
  expect((await api.openPullFrom(target, "topic", source))?.number).toBe(pull.number);
  fake.setState("team/app", pull.number, "merged");
  expect((await api.getPull(target, pull.number, null))?.pull.state).toBe("merged");
});
