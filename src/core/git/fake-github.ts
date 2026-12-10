// A small stand-in for GitHub's REST API, for tests only: the core reaches it through
// VATAHA_GITHUB_API_URL (CoreConfig.githubApiUrl), so no test ever calls GitHub.

export interface FakePull {
  number: number;
  head: string;
  base: string;
  title: string;
  body: string;
  state: "open" | "closed" | "merged";
  /** Bumped on every change; part of the ETag. */
  version: number;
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
  /** "owner/name" → its default branch and pull requests. */
  repos: Map<string, { defaultBranch: string; pulls: FakePull[] }>;
  /** The next request (of any kind) gets this answer instead. */
  answerNext(status: number, body: unknown, headers?: Record<string, string>): void;
  setState(repo: string, number: number, state: FakePull["state"]): void;
  stop(): Promise<void>;
}

const respond = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

export function startFakeGitHub(token = "test-token-1234"): FakeGitHub {
  const repos = new Map<string, { defaultBranch: string; pulls: FakePull[] }>();
  const requests: FakeRequest[] = [];
  const queued: Response[] = [];

  const pullJson = (repo: string, pull: FakePull) => ({
    number: pull.number,
    html_url: `https://github.com/${repo}/pull/${pull.number}`,
    state: pull.state === "open" ? "open" : "closed",
    merged: pull.state === "merged",
    merged_at: pull.state === "merged" ? "2026-01-01T00:00:00Z" : null,
    base: { ref: pull.base },
    head: { ref: pull.head },
    title: pull.title,
    body: pull.body,
  });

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

    const match = /^\/repos\/([^/]+)\/([^/]+)(\/pulls(?:\/(\d+))?)?$/.exec(url.pathname);
    const name = match ? `${match[1]}/${match[2]}` : "";
    const repo = repos.get(name);
    if (!match || !repo) return respond(404, { message: "Not Found" });

    if (!match[3] && req.method === "GET")
      return respond(200, { default_branch: repo.defaultBranch });
    if (match[3] && !match[4] && req.method === "POST") {
      const input = (await req.json()) as Record<string, unknown>;
      const head = String(input.head);
      if (repo.pulls.some((p) => p.head === head && p.state === "open")) {
        return respond(422, {
          message: "Validation Failed",
          errors: [
            {
              resource: "PullRequest",
              code: "custom",
              message: `A pull request already exists for ${match[1]}:${head}.`,
            },
          ],
        });
      }
      const pull: FakePull = {
        number: repo.pulls.length + 1,
        head,
        base: String(input.base),
        title: String(input.title),
        body: String(input.body),
        state: "open",
        version: 1,
      };
      repo.pulls.push(pull);
      return respond(201, pullJson(name, pull));
    }
    if (match[3] && !match[4] && req.method === "GET") {
      const head = url.searchParams.get("head")?.split(":")[1];
      const open = repo.pulls.filter((p) => p.state === "open" && (!head || p.head === head));
      return respond(
        200,
        open.map((p) => pullJson(name, p)),
      );
    }
    if (match[4] && req.method === "GET") {
      const pull = repo.pulls.find((p) => p.number === Number(match[4]));
      if (!pull) return respond(404, { message: "Not Found" });
      const etag = `"${pull.number}-${pull.version}"`;
      if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304 });
      return respond(200, pullJson(name, pull), { etag });
    }
    return respond(404, { message: "Not Found" });
  }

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
      const pull = repos.get(repo)?.pulls.find((p) => p.number === number);
      if (!pull) throw new Error(`No pull request ${repo}#${number}`);
      pull.state = state;
      pull.version++;
    },
    stop: () => server.stop(true),
  };
}
