// The fake GitHub of the core tests (src/core/git/fake-github.ts), served for the e2e "git"
// core on a fixed port (VATAHA_GITHUB_API_URL points there). `/__control/*` lets a spec set
// up repositories and change a pull request as someone on GitHub would; everything else is
// the fake itself. Started by playwright.config.ts; run with bun.

import { startFakeGitHub } from "../src/core/git/fake-github";

const port = Number(process.env.FAKE_GITHUB_PORT);
if (!Number.isInteger(port) || port <= 0) throw new Error("FAKE_GITHUB_PORT is not set");

const fake = startFakeGitHub();
const json = (body: unknown, status = 200) => Response.json(body, { status });

async function control(req: Request, path: string): Promise<Response> {
  if (path === "health") return json({ ok: true });
  if (path === "repos" && req.method === "POST") {
    const { name, defaultBranch, branches } = (await req.json()) as {
      name: string;
      defaultBranch: string;
      branches?: string[];
    };
    fake.repos.set(name, { defaultBranch, branches, pulls: [] });
    return json({ ok: true });
  }
  if (path === "pulls" && req.method === "GET") {
    const repo = new URL(req.url).searchParams.get("repo") ?? "";
    return json(fake.repos.get(repo)?.pulls ?? []);
  }
  if (path === "state" && req.method === "POST") {
    const { repo, number, state } = (await req.json()) as {
      repo: string;
      number: number;
      state: "open" | "closed" | "merged";
    };
    fake.setState(repo, number, state);
    return json({ ok: true });
  }
  return json({ message: "Not Found" }, 404);
}

Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/__control/")) {
      return control(req, url.pathname.slice("/__control/".length));
    }
    // Everything else goes to the fake as it came.
    return fetch(`${fake.url}${url.pathname}${url.search}`, {
      method: req.method,
      headers: req.headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer(),
    });
  },
});

const stop = () => {
  void fake.stop().then(() => process.exit(0));
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
