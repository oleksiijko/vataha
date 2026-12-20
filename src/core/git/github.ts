// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
// GitHub's REST API for pull requests (docs/ARCHITECTURE.md, section 21), and where its
// token comes from. Tokens are passed in, sent only to the API's own origin and never logged.

import { createHash } from "node:crypto";
import type { PullRequestState } from "@shared/contracts";
import { githubRepositorySchema } from "@shared/git-hosting";
import { githubIssueSchema, type IssueThread, issueCommentSchema } from "@shared/issue";
import * as L from "@shared/limits";
import {
  type FeedbackEntry,
  githubChecks,
  githubConversation,
  githubInline,
  githubPullHeadSchema,
  githubReplySchema,
  githubReviews,
  githubStatuses,
  type PostedReply,
  type PullFeedback,
} from "@shared/pull-feedback";
import { z } from "zod";
import { resolveExecutable, runFor } from "../platform/process";
import { cleanLine } from "./clean";

export const GITHUB_API_URL = "https://api.github.com";
const GH_TIMEOUT_MS = 5_000;
const MESSAGE_MAX = 300;
const PAGE_SIZE = 100;
const FEEDBACK_MAX_PAGES = 3;
const FEEDBACK_MAX_BYTES = 2_000_000;
const ISSUE_MAX_PAGES = 100;
const ISSUE_THREAD_MAX_BYTES = 2_000_000;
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
const repoSchema = githubRepositorySchema;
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
  const limited = res.status === 429 || retryAt !== null || /rate limit/i.test(reason ?? "");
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
  options: { body?: object; etag?: string | null; signal?: AbortSignal } = {},
): Promise<Answer> {
  const timeout = AbortSignal.timeout(L.GITHUB_REQUEST_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const origin = new URL(apiUrl).origin;
  let url = `${apiUrl.replace(/\/+$/, "")}${path}`;
  for (let hop = 0; hop < 3; hop++) {
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        redirect: "manual",
        signal,
        headers: {
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "vataha",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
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
    async target(repo: GitHubRepo): Promise<GitHubRepo> {
      const { res, body } = await call(apiUrl, token, "GET", repoPath(repo));
      if (!res.ok) throw failure(res, body, repo);
      const parsed = repoSchema.safeParse(body);
      if (!parsed.success) throw new GitHubError("GitHub returned an unreadable repository.");
      if (!parsed.data.fork || !parsed.data.parent) return repo;
      const [owner = "", name = ""] = parsed.data.parent.full_name.split("/");
      return { owner, name };
    },
    async issueThread(repo: GitHubRepo, number: number): Promise<IssueThread> {
      const path = `${repoPath(repo)}/issues/${number}`;
      const { res, body } = await call(apiUrl, token, "GET", path);
      if (!res.ok) throw failure(res, body, repo);
      const issue = githubIssueSchema.parse(body);
      if (issue.pull_request !== undefined)
        throw new GitHubError("This URL is a pull request. Choose an issue.");
      const comments: IssueThread["comments"] = [];
      // Refuse an incomplete snapshot instead of silently dropping part of the thread.
      for (let page = 1; page <= ISSUE_MAX_PAGES; page++) {
        const answer = await call(
          apiUrl,
          token,
          "GET",
          `${path}/comments?per_page=${PAGE_SIZE}&page=${page}`,
        );
        if (!answer.res.ok) throw failure(answer.res, answer.body, repo);
        const batch = z.array(issueCommentSchema).parse(answer.body);
        comments.push(...batch);
        if (Buffer.byteLength(JSON.stringify({ issue, comments }), "utf8") > ISSUE_THREAD_MAX_BYTES)
          throw new GitHubError("This issue thread is too large to import (2 MB limit).");
        if (batch.length < PAGE_SIZE) return { issue, comments };
      }
      throw new GitHubError("This issue has too many comments to import completely.");
    },

    async feedback(
      repo: GitHubRepo,
      number: number,
      signal: AbortSignal,
      scope: "all" | "inline" = "all",
    ): Promise<PullFeedback> {
      const base = repoPath(repo);
      const pull = `${base}/pulls/${number}`;
      const read = async (path: string) => {
        const { res, body } = await call(apiUrl, token, "GET", path, { signal });
        if (res.ok) return { res, body };
        const problem = failure(res, body, repo);
        if (problem.retryAt !== null || res.status === 401 || res.status === 404) throw problem;
        throw new GitHubError(
          res.status === 403
            ? "GitHub denied read access. Check the token permissions in Git hosting."
            : `GitHub answered ${res.status} while loading feedback. Refresh or open the pull request on GitHub.`,
          res.status,
        );
      };
      const head = githubPullHeadSchema.safeParse((await read(pull)).body);
      if (!head.success || head.data.number !== number) {
        throw new GitHubError("GitHub returned an invalid PR head. Refresh the pull request.");
      }
      const headSha = head.data.head.sha;
      const commit = `${base}/commits/${headSha}`;
      // Check permissions differ from pull request permissions. A missing scope must
      // never look like a green build or hide the discussions the user can read.
      async function section(label: string, path: string, schema: z.ZodType<FeedbackEntry[]>) {
        const entries: FeedbackEntry[] = [];
        const seen = new Set<number>();
        let size = 0;
        try {
          for (let page = 1; page <= FEEDBACK_MAX_PAGES; page++) {
            const { res, body } = await read(`${path}?per_page=${PAGE_SIZE}&page=${page}`);
            const parsed = schema.safeParse(body);
            if (!parsed.success)
              return { entries, warning: `${label} could not be read. Refresh or open GitHub.` };
            size += Buffer.byteLength(JSON.stringify(parsed.data));
            if (size > FEEDBACK_MAX_BYTES) break;
            // Active discussions can shift across page boundaries while we read.
            for (const entry of parsed.data) {
              if (!seen.has(entry.id)) entries.push(entry);
              seen.add(entry.id);
            }
            // Only use the presence of a next link. Never forward a credential to a page URL from a response.
            if (!res.headers.get("link")?.includes('rel="next"')) return { entries, warning: null };
          }
          return {
            entries,
            warning: `${label} exceed the preview limit. Open GitHub for the full list.`,
          };
        } catch (error) {
          if (
            !(error instanceof GitHubError) ||
            signal.aborted ||
            error.status === 401 ||
            error.retryAt !== null
          )
            throw error;
          return { entries, warning: `${label} unavailable. Check read access or refresh.` };
        }
      }
      const inline = section("Inline comments", `${pull}/comments`, githubInline);
      const sections = await Promise.all(
        scope === "inline"
          ? [inline]
          : [
              section("Checks", `${commit}/check-runs`, githubChecks),
              section("Commit statuses", `${commit}/status`, githubStatuses),
              section("Reviews", `${pull}/reviews`, githubReviews),
              inline,
              section("Discussion", `${base}/issues/${number}/comments`, githubConversation),
            ],
      );
      // A partial read cannot prove which replies were present when the user reviewed the thread.
      const comments = await inline;
      if (!comments.warning) {
        for (const [rootId, thread] of Map.groupBy(
          comments.entries,
          (entry) => entry.replyTo ?? entry.id,
        )) {
          const root = thread.find((entry) => entry.id === rootId && !entry.replyTo);
          if (root) {
            root.threadHash = createHash("sha256").update(JSON.stringify(thread)).digest("hex");
          }
        }
      }
      return {
        repo: `${repo.owner}/${repo.name}`,
        number,
        headSha,
        entries: sections.flatMap((s) => s.entries),
        warnings: sections.flatMap((s) => (s.warning ? [s.warning] : [])),
      };
    },

    async reply(
      repo: GitHubRepo,
      number: number,
      commentId: number,
      body: string,
    ): Promise<PostedReply> {
      const path = `${repoPath(repo)}/pulls/${number}/comments/${commentId}/replies`;
      const uncertain =
        "GitHub did not confirm the reply. Check the thread on GitHub before posting again.";
      let answer: Answer;
      try {
        answer = await call(apiUrl, token, "POST", path, { body: { body } });
      } catch {
        // A timeout may follow a successful write. Never automatically retry a publication.
        throw new GitHubError(uncertain);
      }
      if (!answer.res.ok) {
        const problem = failure(answer.res, answer.body, repo);
        if (problem.retryAt !== null || problem.status === 401) throw problem;
        if (problem.status === 403)
          throw new GitHubError(
            "GitHub denied the reply. Check pull request write access in Git hosting.",
            403,
          );
        if (problem.status === 404 || problem.status === 422)
          throw new GitHubError(
            "GitHub refused the reply. Refresh the thread and check the comment and your access.",
            problem.status,
          );
        throw new GitHubError(uncertain, answer.res.status);
      }
      const posted = githubReplySchema.safeParse(answer.body);
      if (
        answer.res.status !== 201 ||
        !posted.success ||
        posted.data.in_reply_to_id !== commentId
      ) {
        throw new GitHubError(uncertain);
      }
      return { id: posted.data.id };
    },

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
      source: GitHubRepo = repo,
    ): Promise<GitHubPull> {
      const { res, body } = await call(apiUrl, token, "POST", `${repoPath(repo)}/pulls`, {
        body: {
          ...input,
          head:
            source.owner === repo.owner && source.name === repo.name
              ? input.head
              : `${source.owner}:${input.head}`,
          head_repo: source.name,
          draft: false,
        },
      });
      if (!res.ok) throw failure(res, body, repo);
      return toPull(body);
    },

    /** The open pull request from `head` (a branch of the same repository), or null. */
    async openPullFrom(
      repo: GitHubRepo,
      head: string,
      source: GitHubRepo = repo,
    ): Promise<GitHubPull | null> {
      const query = new URLSearchParams({ head: `${source.owner}:${head}`, state: "open" });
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
