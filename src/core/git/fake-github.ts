// A small stand-in for GitHub's REST API, for tests only: the core reaches it through
// VATAHA_GITHUB_API_URL (CoreConfig.githubApiUrl), so no test ever calls GitHub.

export interface FakePull {
  number: number;
  head: string;
  /** Who owns the head branch: the repository's owner unless the pull request is from a fork. */
  headOwner?: string;
  base: string;
  title: string;
  body: string;
  state: "open" | "closed" | "merged";
  /** Bumped on every change; part of the ETag. */
  version: number;
}

export interface FakeRepo {
  defaultBranch: string;
  /** Branches besides the default one. */
  branches?: string[];
  pulls: FakePull[];
}

export interface FakeRequest {
  method: string;
  path: string;
  authorized: boolean;
  ifNoneMatch: string | null;
}

export interface FakeGitHub {
  url: string;
  /** The only token the fake accepts. */
  token: string;
  requests: FakeRequest[];
  /** "owner/name" → its default branch, other branches and pull requests. */
  repos: Map<string, FakeRepo>;
  /** The next request (of any kind) gets this answer instead. */
  answerNext(status: number, body: unknown, headers?: Record<string, string>): void;
  setState(repo: string, number: number, state: FakePull["state"]): void;
  /** Changes a pull request as someone on GitHub would (a new title, another base). */
  edit(repo: string, number: number, change: Partial<Pick<FakePull, "title" | "base">>): void;
  stop(): Promise<void>;
}

const respond = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

export function startFakeGitHub(token = "test-token-1234"): FakeGitHub {
  const repos = new Map<string, FakeRepo>();
  const requests: FakeRequest[] = [];
  const queued: Response[] = [];
  const replies = new Map<string, string[]>();

  const pullJson = (repo: string, pull: FakePull) => ({
    number: pull.number,
    html_url: `https://github.com/${repo}/pull/${pull.number}`,
    state: pull.state === "open" ? "open" : "closed",
    merged: pull.state === "merged",
    merged_at: pull.state === "merged" ? "2026-01-01T00:00:00Z" : null,
    base: { ref: pull.base },
    head: { ref: pull.head, sha: "a".repeat(40) },
    title: pull.title,
    body: pull.body,
  });

  /** "owner:branch" or "branch" (the repository's owner). */
  const headOf = (raw: string, owner: string) => {
    const at = raw.indexOf(":");
    return at < 0 ? { owner, branch: raw } : { owner: raw.slice(0, at), branch: raw.slice(at + 1) };
  };
  const sameHead = (pull: FakePull, owner: string, head: { owner: string; branch: string }) =>
    pull.head === head.branch && (pull.headOwner ?? owner) === head.owner;

  async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const authorized = req.headers.get("authorization") === `Bearer ${token}`;
    requests.push({
      method: req.method,
      path: url.pathname + url.search,
      authorized,
      ifNoneMatch: req.headers.get("if-none-match"),
    });
    const next = queued.shift();
    if (next) return next;
    if (!authorized) return respond(401, { message: "Bad credentials" });

    const match = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(url.pathname);
    const owner = match?.[1] ?? "";
    const name = match ? `${owner}/${match[2]}` : "";
    const repo = repos.get(name);
    if (!match || !repo) return respond(404, { message: "Not Found" });
    const rest = match[3] ?? "";
    const pullNumber = /^\/pulls\/(\d+)$/.exec(rest)?.[1];

    if (rest === "" && req.method === "GET")
      return respond(200, { default_branch: repo.defaultBranch });
    if (rest.startsWith("/git/ref/heads/") && req.method === "GET") {
      const branch = decodeURIComponent(rest.slice("/git/ref/heads/".length));
      const known = branch === repo.defaultBranch || (repo.branches ?? []).includes(branch);
      return known
        ? respond(200, { ref: `refs/heads/${branch}`, object: { sha: "0".repeat(40) } })
        : respond(404, { message: "Not Found" });
    }
    if (rest === "/pulls" && req.method === "POST") {
      const input = (await req.json()) as Record<string, unknown>;
      const head = headOf(String(input.head), owner);
      if (repo.pulls.some((p) => p.state === "open" && sameHead(p, owner, head))) {
        return respond(422, {
          message: "Validation Failed",
          errors: [
            {
              resource: "PullRequest",
              code: "custom",
              message: `A pull request already exists for ${head.owner}:${head.branch}.`,
            },
          ],
        });
      }
      const pull: FakePull = {
        number: repo.pulls.length + 1,
        head: head.branch,
        headOwner: head.owner,
        base: String(input.base),
        title: String(input.title),
        body: String(input.body),
        state: "open",
        version: 1,
      };
      repo.pulls.push(pull);
      return respond(201, pullJson(name, pull));
    }
    if (rest === "/pulls" && req.method === "GET") {
      // GitHub filters only by "owner:branch"; a bare branch name filters nothing.
      const raw = url.searchParams.get("head");
      const head = raw?.includes(":") ? headOf(raw, owner) : null;
      const open = repo.pulls.filter(
        (p) => p.state === "open" && (head === null || sameHead(p, owner, head)),
      );
      return respond(
        200,
        open.map((p) => pullJson(name, p)),
      );
    }
    const reply = /^\/pulls\/(\d+)\/comments\/33\/replies$/.exec(rest);
    if (req.method === "POST" && reply && repo.pulls.some((p) => p.number === Number(reply[1]))) {
      const input = (await req.json()) as { body: string };
      const key = `${name}#${reply[1]}`;
      const thread = replies.get(key) ?? [];
      thread.push(input.body);
      replies.set(key, thread);
      return respond(201, { id: 33 + thread.length, in_reply_to_id: 33 });
    }
    if (req.method === "GET") {
      const user = { login: "maya" };
      const at = "2026-04-10T10:45:00Z";
      if (rest === `/commits/${"a".repeat(40)}/check-runs`)
        return respond(200, {
          check_runs: [
            {
              id: 21,
              name: "API integration tests",
              status: "completed",
              conclusion: "failure",
              output: { text: "private-run-metadata" },
            },
            { id: 22, name: "TypeScript", status: "completed", conclusion: "success" },
          ],
        });
      if (rest === `/commits/${"a".repeat(40)}/status`)
        return respond(200, {
          statuses: [
            {
              id: 23,
              context: "Preview deployment",
              state: "pending",
              description: "Waiting for a runner",
            },
          ],
        });
      const thread = /^\/(pulls|issues)\/(\d+)\/(comments|reviews)$/.exec(rest);
      if (thread && repo.pulls.some((p) => p.number === Number(thread[2]))) {
        if (thread[1] === "issues")
          return respond(200, [
            {
              id: 31,
              user: { login: "noah" },
              created_at: at,
              body: "Please leave the release notes for me.",
            },
          ]);
        if (thread[3] === "reviews")
          return respond(200, [
            {
              id: 32,
              user,
              state: "CHANGES_REQUESTED",
              submitted_at: at,
              body: "Please cover empty pages before we merge.",
            },
          ]);
        return respond(200, [
          {
            id: 33,
            user,
            created_at: at,
            body: "Return an empty list when the cursor is past the last page.",
            path: "pages.ts",
            line: 14,
            side: "RIGHT",
          },
          ...(replies.get(`${name}#${thread[2]}`) ?? []).map((body, index) => ({
            id: 34 + index,
            in_reply_to_id: 33,
            user: { login: "alex" },
            created_at: new Date(Date.now() + index).toISOString(),
            body,
            path: "pages.ts",
            line: 14,
            side: "RIGHT",
          })),
        ]);
      }
    }
    if (pullNumber && req.method === "GET") {
      const pull = repo.pulls.find((p) => p.number === Number(pullNumber));
      if (!pull) return respond(404, { message: "Not Found" });
      const etag = `"${pull.number}-${pull.version}"`;
      if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304 });
      return respond(200, pullJson(name, pull), { etag });
    }
    return respond(404, { message: "Not Found" });
  }

  const find = (repo: string, number: number) => {
    const pull = repos.get(repo)?.pulls.find((p) => p.number === number);
    if (!pull) throw new Error(`No pull request ${repo}#${number}`);
    return pull;
  };

  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handle });
  return {
    url: `http://127.0.0.1:${server.port}`,
    token,
    requests,
    repos,
    answerNext(status, body, headers) {
      queued.push(respond(status, body, headers));
    },
    setState(repo, number, state) {
      const pull = find(repo, number);
      pull.state = state;
      pull.version++;
    },
    edit(repo, number, change) {
      Object.assign(find(repo, number), change).version++;
    },
    stop: () => server.stop(true),
  };
}
