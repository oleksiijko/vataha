import type { GitProvider } from "@shared/contracts";
import {
  bitbucketPageSchema,
  bitbucketPullSchema,
  bitbucketRepoSchema,
  gitlabIssueSchema,
  gitlabNoteSchema,
  gitlabProjectSchema,
  gitlabPullSchema,
  type hostingSecretSchema,
} from "@shared/git-hosting";
import { type IssueThread, issueUrlSchema } from "@shared/issue";
import { z } from "zod";
import { GitHubError, type GitHubPull, type GitHubRepo } from "./github";

export interface HostingApi {
  target(repo: GitHubRepo): Promise<GitHubRepo>;
  defaultBranch(repo: GitHubRepo): Promise<string>;
  branchExists(repo: GitHubRepo, branch: string): Promise<boolean>;
  createPull(
    repo: GitHubRepo,
    input: { title: string; body: string; head: string; base: string },
    source?: GitHubRepo,
  ): Promise<GitHubPull>;
  openPullFrom(repo: GitHubRepo, head: string, source?: GitHubRepo): Promise<GitHubPull | null>;
  getPull(
    repo: GitHubRepo,
    number: number,
    etag: string | null,
  ): Promise<{ pull: GitHubPull; etag: string | null } | null>;
  issueThread(repo: GitHubRepo, number: number): Promise<IssueThread>;
}
const fullName = (repo: GitHubRepo) => `${repo.owner}/${repo.name}`;
function repository(path: string): GitHubRepo {
  const parts = path.split("/");
  return { name: parts.pop() ?? "", owner: parts.join("/") };
}

/** Credentials never leave this HTTPS origin, including on redirects and pagination. */
export function hostingApi(
  provider: Exclude<GitProvider, "github">,
  host: string,
  credential: z.infer<typeof hostingSecretSchema> | null,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
): HostingApi {
  const lab = provider === "gitlab";
  const base = lab ? `https://${host}/api/v4` : "https://api.bitbucket.org/2.0";
  const permission = (operation: "read" | "pull" | "pullRead" | "issue") =>
    lab
      ? operation === "pull"
        ? "api scope and permission to create merge requests"
        : "read_api (or api) scope and repository access"
      : operation === "pull"
        ? "read:repository:bitbucket, read:pullrequest:bitbucket and write:pullrequest:bitbucket"
        : operation === "pullRead"
          ? "read:pullrequest:bitbucket"
          : "read:repository:bitbucket";
  async function call(
    path: string,
    operation: "read" | "pull" | "pullRead" | "issue",
    body?: object,
  ): Promise<{ res: Response; data: unknown }> {
    const url = new URL(path.startsWith("https:") ? path : `${base}${path}`);
    if (
      url.protocol !== "https:" ||
      url.origin !== new URL(base).origin ||
      !url.pathname.startsWith(`${new URL(base).pathname}/`) ||
      url.username ||
      url.password
    )
      throw new GitHubError(
        `${host} returned an unsafe API address. Update the repository address and try again.`,
      );
    const token = credential?.token;
    const headers: Record<string, string> = { accept: "application/json" };
    if (token) {
      if (lab) headers["private-token"] = token;
      else
        headers.authorization = `Basic ${Buffer.from(`${credential.username}:${token}`).toString("base64")}`;
    }
    if (body) headers["content-type"] = "application/json";
    let res: Response;
    let data: unknown;
    try {
      res = await request(url.href, {
        method: body ? "POST" : "GET",
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new GitHubError(
        `${host} could not be read. Check the network and HTTPS certificate, then try again.`,
      );
    }
    if (!res.ok) {
      const retry = res.status === 429 ? Date.now() + 60_000 : null;
      throw new GitHubError(
        res.status === 401 || res.status === 403 || res.status === 404
          ? `${host} refused access (${res.status}). Check Settings → Git hosting: this operation requires ${permission(operation)}.`
          : `${host} answered ${res.status}. ${res.status >= 300 && res.status < 400 ? "Redirects are refused; update the host in Settings." : "Check the request and try again."}`,
        res.status,
        retry,
      );
    }
    try {
      data = await res.json();
    } catch {
      throw new GitHubError(
        `${host} returned an unreadable response. Check the host and try again.`,
      );
    }
    return { res, data };
  }
  function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
    const result = schema.safeParse(raw);
    if (!result.success)
      throw new GitHubError(
        `${host} returned data that could not be read. Check the host and try again.`,
      );
    return result.data;
  }
  const path = (repo: GitHubRepo) =>
    lab
      ? `/projects/${encodeURIComponent(fullName(repo))}`
      : `/repositories/${repo.owner.split("/").map(encodeURIComponent).join("/")}/${encodeURIComponent(repo.name)}`;
  const pulls = (repo: GitHubRepo) => `${path(repo)}/${lab ? "merge_requests" : "pullrequests"}`;
  function pull(data: unknown): GitHubPull {
    if (lab) {
      const value = parse(gitlabPullSchema, data);
      if (new URL(value.web_url).host !== host)
        throw new GitHubError(`${host} returned a merge request on another host.`);
      return {
        number: value.iid,
        url: value.web_url,
        title: value.title,
        base: value.target_branch,
        state: value.state === "merged" ? "merged" : value.state === "closed" ? "closed" : "open",
      };
    }
    const value = parse(bitbucketPullSchema, data);
    if (new URL(value.links.html.href).host !== host)
      throw new GitHubError(`${host} returned a pull request on another host.`);
    return {
      number: value.id,
      url: value.links.html.href,
      title: value.title,
      base: value.destination.branch.name,
      state: value.state === "MERGED" ? "merged" : value.state === "OPEN" ? "open" : "closed",
    };
  }
  return {
    async target(repo) {
      const { data } = await call(path(repo), "read");
      const parent = lab
        ? parse(gitlabProjectSchema, data).forked_from_project?.path_with_namespace
        : parse(bitbucketRepoSchema, data).parent?.full_name;
      return parent ? repository(parent) : repo;
    },
    async defaultBranch(repo) {
      const { data } = await call(path(repo), "read");
      const branch = lab
        ? parse(gitlabProjectSchema, data).default_branch
        : parse(bitbucketRepoSchema, data).mainbranch?.name;
      if (!branch)
        throw new GitHubError(
          `${host}: the repository has no default branch. Push an initial commit first.`,
        );
      return branch;
    },
    async branchExists(repo, branch) {
      try {
        await call(
          `${path(repo)}/${lab ? "repository/branches" : "refs/branches"}/${encodeURIComponent(branch)}`,
          "read",
        );
        return true;
      } catch (error) {
        if (error instanceof GitHubError && error.status === 404) return false;
        throw error;
      }
    },
    async createPull(repo, input, source = repo) {
      if (lab) {
        const target = parse(gitlabProjectSchema, (await call(path(repo), "read")).data);
        return pull(
          (
            await call(pulls(source), "pull", {
              title: input.title,
              description: input.body,
              source_branch: input.head,
              target_branch: input.base,
              target_project_id: target.id,
            })
          ).data,
        );
      }
      return pull(
        (
          await call(pulls(repo), "pull", {
            title: input.title,
            description: input.body,
            source: { branch: { name: input.head }, repository: { full_name: fullName(source) } },
            destination: {
              branch: { name: input.base },
              repository: { full_name: fullName(repo) },
            },
            close_source_branch: false,
          })
        ).data,
      );
    },
    async openPullFrom(repo, head, source = repo) {
      const query = lab
        ? new URLSearchParams({ state: "opened", source_branch: head, per_page: "100" })
        : new URLSearchParams({
            state: "OPEN",
            q: `source.branch.name=${JSON.stringify(head)} AND source.repository.full_name=${JSON.stringify(fullName(source))}`,
            pagelen: "100",
          });
      const { data } = await call(`${pulls(repo)}?${query}`, "pullRead");
      if (!lab) {
        const values = parse(bitbucketPageSchema, data).values;
        return values[0] ? pull(values[0]) : null;
      }
      const sourceId = parse(gitlabProjectSchema, (await call(path(source), "read")).data).id;
      const found = parse(z.array(gitlabPullSchema), data).find(
        (value) => value.source_project_id === sourceId,
      );
      return found ? pull(found) : null;
    },
    async getPull(repo, number) {
      return { pull: pull((await call(`${pulls(repo)}/${number}`, "pullRead")).data), etag: null };
    },
    async issueThread(repo, number) {
      if (!lab)
        throw new GitHubError(
          "bitbucket.org removed its native issue tracker and API on 20 August 2026. Create a task manually, or import a GitHub or GitLab issue.",
        );
      const issuePath = `${path(repo)}/issues/${number}`;
      const value = parse(gitlabIssueSchema, (await call(issuePath, "issue")).data);
      const issue: IssueThread["issue"] = {
        id: value.id,
        number: value.iid,
        title: value.title,
        body: value.description,
        html_url: issueUrlSchema.parse(value.web_url),
        user: value.author ? { login: value.author.username } : null,
        labels: value.labels,
        created_at: value.created_at,
      };
      const comments: IssueThread["comments"] = [];
      for (let page = 1; page <= 100; page++) {
        const answer = await call(`${issuePath}/notes?per_page=100&sort=asc&page=${page}`, "issue");
        const notes = parse(z.array(gitlabNoteSchema), answer.data);
        comments.push(
          ...notes
            .filter((note) => !note.system)
            .map((note) => ({
              id: note.id,
              body: note.body,
              user: note.author ? { login: note.author.username } : null,
              created_at: note.created_at,
            })),
        );
        if (Buffer.byteLength(JSON.stringify({ issue, comments })) > 2_000_000)
          throw new GitHubError(`${host}: this issue thread exceeds the 2 MB import limit.`);
        const more = answer.res.headers.get("x-next-page");
        if (more === "" || (more === null && notes.length < 100)) return { issue, comments };
      }
      throw new GitHubError(`${host}: this issue has too many comments to import completely.`);
    },
  };
}
