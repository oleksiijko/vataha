// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
// GitHub's REST API for pull requests (docs/ARCHITECTURE.md, section 21), and where its
// token comes from. Tokens are passed in, sent only to the API's own origin and never logged.

import type { PullRequestState } from "@shared/contracts";
import * as L from "@shared/limits";
import { z } from "zod";
import { resolveExecutable, runFor } from "../platform/process";
import { cleanLine } from "./clean";

export const GITHUB_API_URL = "https://api.github.com";
const GH_TIMEOUT_MS = 5_000;
const MESSAGE_MAX = 300;
/** When a rate-limited answer says nothing of when to come back. */
const RATE_LIMIT_DEFAULT_WAIT_MS = 60_000;

export interface GitHubRepo {
  owner: string;
  name: string;
}

export interface GitHubPull {
  number: number;
  url: string;
  base: string;
  title: string;
  state: PullRequestState;
}

/**
 * A GitHub call that failed. `status` is GitHub's answer (null without one); `retryAt` is
 * set when GitHub asked to wait (rate limits).
 */
export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    readonly retryAt: number | null = null,
  ) {
    super(message);
  }
}

const pullSchema = z.object({
  number: z.number().int().positive(),
  html_url: z.url({ protocol: /^https$/ }),
  state: z.enum(["open", "closed"]),
  merged_at: z.string().nullable().optional(),
  merged: z.boolean().optional(),
  base: z.object({ ref: z.string() }),
  title: z.string(),
});
const repoSchema = z.object({ default_branch: z.string().min(1) });
const errorSchema = z.object({
  message: z.string().optional(),
  errors: z.array(z.object({ message: z.string().optional() }).loose()).optional(),
});

function toPull(raw: unknown): GitHubPull {
  const parsed = pullSchema.safeParse(raw);
  if (!parsed.success)
    throw new GitHubError("GitHub answered with a pull request Vataha cannot read.");
  const pull = parsed.data;
  const merged = pull.merged === true || (pull.merged_at ?? null) !== null;
  return {
    number: pull.number,
    url: pull.html_url,
    base: pull.base.ref,
    title: pull.title,
    state: pull.state === "open" ? "open" : merged ? "merged" : "closed",
  };
}

/** GitHub's own explanation in an error answer, one cleaned line. */
function reasonOf(body: unknown): string | null {
  const parsed = errorSchema.safeParse(body);
  if (!parsed.success) return null;
  const details = (parsed.data.errors ?? []).flatMap((e) => (e.message ? [e.message] : []));
  const text = details.length > 0 ? details.join("; ") : (parsed.data.message ?? "");
  return text ? cleanLine(text, MESSAGE_MAX) : null;
}

function retryAtOf(res: Response, now: number): number | null {
  const after = Number(res.headers.get("retry-after"));
  if (res.headers.get("retry-after") !== null && Number.isFinite(after)) return now + after * 1000;
  if (res.headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    return Number.isFinite(reset) && reset > 0 ? reset * 1000 : now + RATE_LIMIT_DEFAULT_WAIT_MS;
  }
  return null;
}

function failure(res: Response, body: unknown, repo: GitHubRepo): GitHubError {
  const name = `${repo.owner}/${repo.name}`;
  const reason = reasonOf(body);
  const now = Date.now();
  const retryAt = res.status === 403 || res.status === 429 ? retryAtOf(res, now) : null;
  const limited = retryAt !== null || /rate limit/i.test(reason ?? "");
  if (limited) {
    const at = retryAt ?? now + RATE_LIMIT_DEFAULT_WAIT_MS;
    const minutes = Math.max(1, Math.ceil((at - now) / 60_000));
    return new GitHubError(
      `GitHub's rate limit was reached. Try again in about ${minutes} min.`,
      res.status,
      at,
    );
  }
  switch (res.status) {
    case 401:
      return new GitHubError(
        "GitHub did not accept the token. Sign in again with `gh auth login`, or save a new token in Settings.",
        401,
      );
    case 403:
      return new GitHubError(
        `GitHub refused the request${reason ? `: ${reason}` : ""}. The token needs write access to pull requests in ${name}.`,
        403,
      );
    case 404:
      return new GitHubError(
        `GitHub found no repository ${name}, or the token cannot see it. A private repository needs a token with access to it.`,
        404,
      );
    case 422:
      return new GitHubError(`GitHub refused: ${reason ?? "the request was not valid"}.`, 422);
    default:
      return new GitHubError(
        res.status >= 500
          ? `GitHub answered ${res.status}. Try again in a moment.`
          : `GitHub answered ${res.status}${reason ? `: ${reason}` : ""}.`,
        res.status,
      );
  }
}

interface Answer {
  res: Response;
  body: unknown;
}

/** One API call. Redirects are followed only to the API's own origin, for reads. */
async function call(
  apiUrl: string,
  token: string,
  method: "GET" | "POST",
  path: string,
  options: { body?: object; etag?: string | null } = {},
): Promise<Answer> {
  const origin = new URL(apiUrl).origin;
  let url = `${apiUrl.replace(/\/+$/, "")}${path}`;
  for (let hop = 0; hop < 3; hop++) {
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        redirect: "manual",
        signal: AbortSignal.timeout(L.GITHUB_REQUEST_TIMEOUT_MS),
        headers: {
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "vataha",
          authorization: `Bearer ${token}`,
          ...(options.body ? { "content-type": "application/json" } : {}),
          ...(options.etag ? { "if-none-match": options.etag } : {}),
        },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      });
    } catch (error) {
      const timedOut = error instanceof DOMException && error.name === "TimeoutError";
      throw new GitHubError(
        timedOut
          ? "GitHub did not answer in time. Try again in a moment."
          : `GitHub could not be reached: ${cleanLine(error instanceof Error ? error.message : String(error), MESSAGE_MAX)}. Check the network connection.`,
      );
    }
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && res.status !== 304) {
      const next = location && URL.canParse(location, url) ? new URL(location, url) : null;
      if (method !== "GET" || next === null || next.origin !== origin) {
        throw new GitHubError(
          "GitHub says the repository moved. Point origin at its new address, then try again.",
        );
      }
      url = next.href;
      continue;
    }
    const text = res.status === 304 ? "" : await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { res, body };
  }
  throw new GitHubError("GitHub redirected too many times.");
}

/** GitHub's REST API for one token. */
export function gitHub(apiUrl: string, token: string) {
  const repoPath = (repo: GitHubRepo) =>
    `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;

  return {
    async defaultBranch(repo: GitHubRepo): Promise<string> {
      const { res, body } = await call(apiUrl, token, "GET", repoPath(repo));
      if (!res.ok) throw failure(res, body, repo);
      const parsed = repoSchema.safeParse(body);
      if (!parsed.success)
        throw new GitHubError("GitHub answered with a repository Vataha cannot read.");
      return parsed.data.default_branch;
    },

    /** Whether the repository on GitHub has `branch`; false on GitHub's 404. */
    async branchExists(repo: GitHubRepo, branch: string): Promise<boolean> {
      const ref = branch.split("/").map(encodeURIComponent).join("/");
      const { res, body } = await call(
        apiUrl,
        token,
        "GET",
        `${repoPath(repo)}/git/ref/heads/${ref}`,
      );
      if (res.status === 404) return false;
      if (!res.ok) throw failure(res, body, repo);
      return true;
    },

    async createPull(
      repo: GitHubRepo,
      input: { title: string; body: string; head: string; base: string },
    ): Promise<GitHubPull> {
      const { res, body } = await call(apiUrl, token, "POST", `${repoPath(repo)}/pulls`, {
        body: { ...input, draft: false },
      });
      if (!res.ok) throw failure(res, body, repo);
      return toPull(body);
    },

    /** The open pull request from `head` (a branch of the same repository), or null. */
    async openPullFrom(repo: GitHubRepo, head: string): Promise<GitHubPull | null> {
      const query = new URLSearchParams({ head: `${repo.owner}:${head}`, state: "open" });
      const { res, body } = await call(apiUrl, token, "GET", `${repoPath(repo)}/pulls?${query}`);
      if (!res.ok) throw failure(res, body, repo);
      if (!Array.isArray(body))
        throw new GitHubError("GitHub answered with a list Vataha cannot read.");
      return body.length > 0 ? toPull(body[0]) : null;
    },

    /** The pull request now, or null when it did not change since `etag` (costs no rate limit). */
    async getPull(
      repo: GitHubRepo,
      number: number,
      etag: string | null,
    ): Promise<{ pull: GitHubPull; etag: string | null } | null> {
      const { res, body } = await call(apiUrl, token, "GET", `${repoPath(repo)}/pulls/${number}`, {
        etag,
      });
      if (res.status === 304) return null;
      if (!res.ok) throw failure(res, body, repo);
      return { pull: toPull(body), etag: res.headers.get("etag") };
    },
  };
}

export type GitHub = ReturnType<typeof gitHub>;

/**
 * The GitHub CLI's token for github.com, read when needed and never kept: null when gh is
 * not installed, not signed in, or does not answer in time.
 */
export async function ghToken(): Promise<string | null> {
  const gh = resolveExecutable("gh");
  if (!gh) return null;
  const run = await runFor(
    [gh, "auth", "token", "--hostname", "github.com"],
    { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" },
    GH_TIMEOUT_MS,
  );
  const token = run?.code === 0 ? run.out.trim() : "";
  return /^[\x21-\x7e]+$/.test(token) ? token : null;
}
