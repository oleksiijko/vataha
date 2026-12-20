// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
// What `origin` points at (docs/ARCHITECTURE.md, section 21): its host, ssh aliases resolved
// the way ssh resolves them. Self-hosted GitLab is identified by its saved connection.

import type { GitProvider, GitRemote } from "@shared/contracts";
import { repositoryPathSchema } from "@shared/git-hosting";
import { resolveExecutable, runFor } from "../platform/process";

export interface ParsedRemote {
  transport: "https" | "ssh";
  /** Lowercase. */
  host: string;
  /** What follows the host, without a trailing ".git" or "/". */
  path: string;
}

const HTTPS = /^https?:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/i;
const SSH_URL = /^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/i;
// user@host:owner/name, as git reads it: no slash before the colon.
const SCP = /^(?:[^@/\s]+@)?([^/:\s]+):([^/].*?)(?:\.git)?\/?$/i;
const HOSTNAME = /^[a-z0-9.-]+$/;
/** github.com, and its ssh endpoint on port 443 (an ssh config may point an alias there). */
const GITHUB_SSH_HOSTS = new Set(["github.com", "ssh.github.com"]);
const GITHUB_HTTPS_HOSTS = new Set(["github.com", "www.github.com"]);
const SSH_RESOLVE_TIMEOUT_MS = 2_000;

/** The host and path of a remote URL; null for a local path or a URL without a host. */
export function parseRemote(url: string): ParsedRemote | null {
  const raw = url.trim();
  const https = HTTPS.exec(raw);
  const ssh = https ? null : (SSH_URL.exec(raw) ?? SCP.exec(raw));
  const match = https ?? ssh;
  const host = match?.[1]?.toLowerCase();
  const path = match?.[2];
  // A one-letter "host" is a Windows drive (C:/repo), which git reads as a path too.
  if (!host || !path || host.length === 1 || !HOSTNAME.test(host)) return null;
  return { transport: https ? "https" : "ssh", host, path };
}

/** The real host behind an ssh alias (`Host work` / `HostName github.com`), or null. */
export type SshHostname = (alias: string) => Promise<string | null>;

const SSH_RESOLVE_CACHE_MS = 5 * 60_000;
const resolved = new Map<string, { at: number; host: Promise<string | null> }>();

/**
 * `ssh -G` prints the configuration ssh would use for a host without connecting, Include
 * and Match blocks applied. Kept five minutes: status reads ask often, an ssh config
 * rarely changes.
 */
export const sshHostname: SshHostname = (alias) => {
  const known = resolved.get(alias);
  if (known && Date.now() - known.at < SSH_RESOLVE_CACHE_MS) return known.host;
  const lookup = (async () => {
    const ssh = resolveExecutable("ssh");
    if (!ssh || alias.startsWith("-")) return null;
    const run = await runFor([ssh, "-G", "--", alias], process.env, SSH_RESOLVE_TIMEOUT_MS);
    const name = run?.code === 0 ? /^hostname\s+(\S+)\s*$/m.exec(run.out)?.[1] : undefined;
    return name && HOSTNAME.test(name.toLowerCase()) ? name.toLowerCase() : null;
  })();
  resolved.set(alias, { at: Date.now(), host: lookup });
  return lookup;
};

export interface RemoteInfo extends GitRemote {
  /** Namespace and repository, including nested GitLab groups. */
  repo: { owner: string; name: string } | null;
}

/** What `origin`'s URL means for pull requests. */
export async function describeRemote(
  url: string,
  resolveAlias: SshHostname = sshHostname,
  configured: (host: string) => GitProvider | null = () => null,
): Promise<RemoteInfo> {
  const parsed = parseRemote(url);
  if (!parsed) return { host: null, provider: null, repo: null };
  let host = parsed.host;
  if (parsed.transport === "ssh" && !GITHUB_SSH_HOSTS.has(host)) {
    host = (await resolveAlias(host)) ?? host;
  }
  const github =
    parsed.transport === "https" ? GITHUB_HTTPS_HOSTS.has(host) : GITHUB_SSH_HOSTS.has(host);
  if (parsed.transport === "https") {
    if (!URL.canParse(url)) return { host, provider: null, repo: null };
    const address = new URL(url);
    if (address.protocol !== "https:" || address.username || address.password)
      return { host, provider: null, repo: null };
    host = address.host.toLowerCase();
  }
  const provider = github
    ? "github"
    : host === "gitlab.com"
      ? "gitlab"
      : ["bitbucket.org", "altssh.bitbucket.org"].includes(host)
        ? "bitbucket"
        : configured(host);
  if (github) host = "github.com";
  if (provider === "bitbucket") host = "bitbucket.org";
  const parts = parsed.path.split("/");
  if (
    !provider ||
    !repositoryPathSchema.safeParse(parsed.path).success ||
    (provider !== "gitlab" && parts.length !== 2)
  )
    return { host, provider: null, repo: null };
  const name = parts.pop() ?? "";
  return { host, provider, repo: { owner: parts.join("/"), name } };
}
