// Git plumbing for landings (docs/ARCHITECTURE.md, section 22). Every call goes through
// `workspaces/git.ts`, so it names its repository with -C and ignores the variables that
// point git at another one. Output is read tolerating CRLF.

import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { isSafeBranchName } from "@shared/config";
import { git, gitOk } from "../workspaces/git";

/**
 * Settings for every merge and commit Vataha makes itself: no hooks (a folder that does not
 * exist), no signing, no recorded resolutions, and a fast-forward allowed whatever the
 * user's `merge.ff` says. Vataha's merges are mechanical; a hook or a signing prompt would
 * stall a landing.
 */
export function ownCommitConfig(noHooksDir: string): string[] {
  return [
    "-c",
    `core.hooksPath=${noHooksDir}`,
    "-c",
    "commit.gpgSign=false",
    "-c",
    "rerere.enabled=false",
    "-c",
    "core.quotePath=false",
  ];
}

const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line !== "");

const nulList = (text: string) => text.split("\0").filter((entry) => entry !== "");

/** A held lock or a busy file (Windows): worth one more try after a short wait. */
export function isTransient(message: string): boolean {
  return /index\.lock|\.lock': File exists|EBUSY|resource busy|Device or resource busy|Permission denied/i.test(
    message,
  );
}

/** Runs `step` again after a short wait while it fails with a transient error, at most `tries` times. */
export async function retryTransient<T>(
  step: () => Promise<T>,
  tries = 3,
  waitMs = 300,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await step();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (attempt >= tries || !isTransient(message)) throw error;
      await Bun.sleep(waitMs * attempt);
    }
  }
}

/** Whether `ancestor` is reachable from `descendant`. */
export async function isAncestor(repo: string, ancestor: string, descendant: string) {
  const result = await git(repo, ["merge-base", "--is-ancestor", ancestor, descendant]);
  if (result.exitCode === 0) return true;
  if (result.exitCode === 1) return false;
  throw new Error(`git merge-base failed: ${lines(result.stderr).pop() ?? result.exitCode}`);
}

/** The branch a worktree has checked out; null when HEAD is detached. */
export async function currentBranch(worktree: string): Promise<string | null> {
  const result = await git(worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return result.exitCode === 0 ? result.stdout.trim() : null;
}

/** Whether `name` is a local branch of the repository. */
export async function isLocalBranch(repo: string, name: string): Promise<boolean> {
  if (!isSafeBranchName(name)) return false;
  const result = await git(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${name}`]);
  return result.exitCode === 0;
}

const IN_PROGRESS: ReadonlyArray<[string, string]> = [
  ["MERGE_HEAD", "a merge"],
  ["rebase-merge", "a rebase"],
  ["rebase-apply", "a rebase"],
  ["CHERRY_PICK_HEAD", "a cherry-pick"],
  ["REVERT_HEAD", "a revert"],
  ["BISECT_LOG", "a bisect"],
  ["index.lock", "another git command (index.lock)"],
];

/** What git operation is in progress in the worktree, in words, or null for none. */
export async function operationInProgress(worktree: string): Promise<string | null> {
  const args = IN_PROGRESS.flatMap(([name]) => ["--git-path", name]);
  const paths = lines(await gitOk(worktree, ["rev-parse", ...args]));
  for (const [index, [, what]] of IN_PROGRESS.entries()) {
    const path = paths[index];
    if (path && existsSync(isAbsolute(path) ? path : join(worktree, path))) return what;
  }
  return null;
}

/**
 * Untracked paths that are not ignored, a whole new folder as one `dir/` entry. Read without
 * the index lock, so an agent's own git command never meets it.
 */
export async function untrackedEntries(worktree: string): Promise<string[]> {
  const out = await gitOk(
    worktree,
    ["ls-files", "--others", "--exclude-standard", "--directory", "-z"],
    { GIT_OPTIONAL_LOCKS: "0" },
  );
  return nulList(out).sort();
}

/** Whether `path` is one of `entries` or inside an entry that names a folder (`dir/`). */
export function coveredBy(path: string, entries: readonly string[]): boolean {
  return entries.some((entry) =>
    entry.endsWith("/") ? path === entry || path.startsWith(entry) : path === entry,
  );
}

/**
 * Leftover conflict markers the part's commits add since the verified tip
 * (`git diff --check <tip>...HEAD`); other whitespace problems are not this step's business.
 */
export async function leftoverMarkers(worktree: string, tip: string): Promise<string[]> {
  const result = await git(worktree, [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--check",
    `${tip}...HEAD`,
    "--",
  ]);
  if (result.exitCode !== 0 && result.exitCode !== 2) {
    throw new Error(`git diff --check failed: ${lines(result.stderr).pop() ?? result.exitCode}`);
  }
  return lines(result.stdout)
    .filter((line) => line.includes("leftover conflict marker"))
    .map((line) => line.replace(/: leftover conflict marker$/, ""));
}

/** Explicit merge drivers cannot be certified by the text conflict reader. */
async function mergeDriverRefusal(worktree: string, revisions: string[]): Promise<string | null> {
  const paths = new Set<string>();
  for (const revision of revisions) {
    for (const path of nulList(
      await gitOk(worktree, ["ls-tree", "-r", "--name-only", "-z", revision]),
    ))
      paths.add(path);
  }
  const files = [...paths];
  // Read both historical attributes and the effective worktree/info attributes. A later
  // attributes edit must not hide the driver used by an earlier resolution.
  for (const source of [null, ...revisions]) {
    for (let offset = 0; offset < files.length; offset += 100) {
      const attributes = (
        await gitOk(worktree, [
          "check-attr",
          "--all",
          "-z",
          ...(source ? [`--source=${source}`] : []),
          "--",
          ...files.slice(offset, offset + 100),
        ])
      ).split("\0");
      for (let index = 0; index < attributes.length; index += 3) {
        // Git for Windows can supply built-in merge rules through system attributes.
        // NUL fields preserve paths and avoid line-ending-dependent value parsing.
        if (
          attributes[index + 1] === "merge" &&
          !["text", "binary", "union", "set", "unset", "unspecified"].includes(
            attributes[index + 2] ?? "",
          )
        )
          return `The merge driver for ${attributes[index]} cannot be checked automatically. Merge manually and review the resolution before approving it.`;
      }
    }
  }
  return null;
}

export type MergeOutcome =
  | { outcome: "clean"; head: string }
  | { outcome: "conflict"; files: string[] }
  | { outcome: "refused"; reason: string };

/**
 * Merges `commit` into the worktree's HEAD (a fast-forward allowed) with Vataha's own
 * settings. A conflict is aborted before this returns, so the worktree is as it was.
 */
export async function mergeInto(
  worktree: string,
  commit: string,
  message: string,
  noHooksDir: string,
): Promise<MergeOutcome> {
  if (!(await isAncestor(worktree, commit, "HEAD"))) {
    const reason = await mergeDriverRefusal(worktree, ["HEAD", commit]);
    if (reason) return { outcome: "refused", reason };
  }
  const merge = () =>
    git(worktree, [
      ...ownCommitConfig(noHooksDir),
      "merge",
      "--ff",
      "--no-verify",
      "--no-gpg-sign",
      "--no-edit",
      "-m",
      message,
      commit,
    ]);
  let result = await merge();
  for (let attempt = 1; result.exitCode !== 0 && attempt < 3; attempt++) {
    if ((await operationInProgress(worktree)) === "a merge") break;
    if (!isTransient(result.stderr)) break;
    await Bun.sleep(300 * attempt);
    result = await merge();
  }
  if (result.exitCode === 0) {
    return { outcome: "clean", head: (await gitOk(worktree, ["rev-parse", "HEAD"])).trim() };
  }
  if ((await operationInProgress(worktree)) === "a merge") {
    const files = nulList(
      await gitOk(worktree, ["diff", "--name-only", "--diff-filter=U", "-z"]),
    ).sort();
    await abortMerge(worktree);
    return { outcome: "conflict", files };
  }
  const reason = lines(`${result.stderr}\n${result.stdout}`).find((line) =>
    /error|fatal|would be overwritten/i.test(line),
  );
  return { outcome: "refused", reason: reason ?? `git merge exited with ${result.exitCode}` };
}

export async function abortMerge(worktree: string): Promise<void> {
  await retryTransient(() =>
    gitOk(worktree, [...ownCommitConfig(join(worktree, ".git", "no-hooks")), "merge", "--abort"]),
  );
}

/** The merge in progress in the worktree: the commit being merged, or null. */
export async function mergingCommit(worktree: string): Promise<string | null> {
  const result = await git(worktree, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]);
  return result.exitCode === 0 ? result.stdout.trim() : null;
}

/** Checks out the submodules a merge may have moved. */
export async function updateSubmodules(worktree: string): Promise<void> {
  if (!existsSync(join(worktree, ".gitmodules"))) return;
  await retryTransient(() =>
    gitOk(worktree, [
      ...ownCommitConfig(join(worktree, ".git", "no-hooks")),
      "submodule",
      "update",
      "--init",
      "--recursive",
    ]),
  );
}

/** Commits on HEAD the verified tip lacks, including an agent's merge commits. */
export async function commitsAhead(worktree: string, tip: string): Promise<number> {
  const out = await gitOk(worktree, ["rev-list", "--count", `${tip}..HEAD`]);
  return Number(out.trim()) || 0;
}

/** Merge commits between `since` (exclusive) and HEAD, oldest first. */
export async function mergeCommitsSince(worktree: string, since: string): Promise<string[]> {
  return lines(await gitOk(worktree, ["rev-list", "--merges", "--reverse", `${since}..HEAD`]));
}

/** Paths that differ between two commits, both sides of a rename. */
export async function filesBetween(repo: string, from: string, to: string): Promise<string[]> {
  const out = await gitOk(repo, ["diff", "--name-only", "--no-renames", "-z", from, to, "--"]);
  return nulList(out).sort();
}

/**
 * The commit that lands: HEAD's tree with the verified tip as its first parent and the
 * part's HEAD as its second, unsigned and without hooks (commit-tree runs none).
 */
export async function landingCommit(
  repo: string,
  tree: string,
  parents: [string, string],
  message: string,
  noHooksDir: string,
): Promise<string> {
  const out = await gitOk(repo, [
    ...ownCommitConfig(noHooksDir),
    "commit-tree",
    "--no-gpg-sign",
    "-p",
    parents[0],
    "-p",
    parents[1],
    "-m",
    message,
    tree,
  ]);
  return out.trim();
}

/** Moves `branch` from `expected` to `next`; false when it no longer points at `expected`. */
export async function compareAndSwap(
  repo: string,
  branch: string,
  next: string,
  expected: string,
  noHooksDir = join(repo, ".git", "no-hooks"),
): Promise<boolean> {
  const result = await retryTransientResult(() =>
    git(repo, [
      ...ownCommitConfig(noHooksDir),
      "update-ref",
      `refs/heads/${branch}`,
      next,
      expected,
    ]),
  );
  return result.exitCode === 0;
}

async function retryTransientResult(step: () => ReturnType<typeof git>): ReturnType<typeof git> {
  let result = await step();
  for (
    let attempt = 1;
    result.exitCode !== 0 && isTransient(result.stderr) && attempt < 3;
    attempt++
  ) {
    await Bun.sleep(300 * attempt);
    result = await step();
  }
  return result;
}

/** Puts Vataha's integration worktree on a detached HEAD at `commit`, whatever it held. */
export async function detachAt(
  worktree: string,
  commit: string,
  noHooksDir = join(worktree, ".git", "no-hooks"),
): Promise<void> {
  await retryTransient(() =>
    gitOk(worktree, [
      ...ownCommitConfig(noHooksDir),
      "checkout",
      "--quiet",
      "--detach",
      commit,
      "--",
    ]),
  );
}

/** The tree of a commit. */
export async function treeOf(repo: string, commit: string): Promise<string> {
  return (await gitOk(repo, ["rev-parse", `${commit}^{tree}`])).trim();
}

let versionCache: [number, number] | null = null;

/** git's version as [major, minor]. */
export async function gitVersion(dir: string): Promise<[number, number]> {
  if (versionCache) return versionCache;
  const out = await gitOk(dir, ["version"]);
  const match = /(\d+)\.(\d+)/.exec(out);
  versionCache = match ? [Number(match[1]), Number(match[2])] : [0, 0];
  return versionCache;
}

/** `git show --remerge-diff` exists from git 2.36. */
export async function hasRemergeDiff(dir: string): Promise<boolean> {
  const [major, minor] = await gitVersion(dir);
  return major > 2 || (major === 2 && minor >= 36);
}

/** How a merge commit's conflicts were resolved, as `git show --remerge-diff` prints it. */
export async function remergeDiff(worktree: string, commit: string): Promise<string> {
  const revisions = (await gitOk(worktree, ["rev-list", "--parents", "-n", "1", commit]))
    .trim()
    .split(/\s+/);
  const reason = await mergeDriverRefusal(worktree, revisions);
  if (reason) throw new Error(reason);
  return gitOk(worktree, [
    "-c",
    "core.quotePath=false",
    "show",
    "--remerge-diff",
    "--format=",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--text",
    "--no-renames",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--output-indicator-old=-",
    "--output-indicator-new=+",
    "--output-indicator-context= ",
    commit,
  ]);
}

/** Attribute identical lines through the integration branch's first-parent landing history. */
export async function integrationLineOwners(
  repo: string,
  tip: string,
  path: string,
): Promise<Map<string, string | null>> {
  const owners = new Map<string, string | null>();
  const exists = await gitOk(repo, [
    "--literal-pathspecs",
    "ls-tree",
    "--name-only",
    tip,
    "--",
    path,
  ]);
  if (!exists.trim()) return owners;
  const output = await gitOk(repo, [
    "--literal-pathspecs",
    "blame",
    "--no-textconv",
    "--first-parent",
    "--line-porcelain",
    tip,
    "--",
    path,
  ]);
  let sha: string | null = null;
  for (const line of output.split("\n")) {
    const header = /^([0-9a-f]{40,64}) \d+ \d+/.exec(line);
    if (header?.[1]) sha = header[1];
    else if (line.startsWith("\t") && sha) {
      const content = line.slice(1).replace(/\r$/, "");
      // Equal text introduced by different landings cannot be attributed from text alone.
      owners.set(content, owners.has(content) && owners.get(content) !== sha ? null : sha);
    }
  }
  return owners;
}

/** Lines of the integration side a resolution removed, per file. */
export interface DroppedInFile {
  path: string;
  lines: string[];
}

/**
 * Reads `git show --remerge-diff` output, protecting the parent identified by ancestry:
 * the first parent's `ours` region or the second parent's `theirs` region.
 * Tolerates CRLF and the diff3 layout (`|||||||` section). Empty, incomplete or non-text
 * output is not a successful inspection, even when it contains no recognizable drops.
 */
export function inspectResolution(
  remerge: string,
  integratedParent: 1 | 2 = 2,
): {
  inspected: boolean;
  drops: DroppedInFile[];
} {
  const files: DroppedInFile[] = [];
  let path: string | null = null;
  let dropped: string[] = [];
  let region: "none" | "ours" | "base" | "theirs" = "none";
  let markerSize = 0;
  const protectedRegion = integratedParent === 1 ? "ours" : "theirs";
  let conflicts = 0;
  let completed = 0;
  let declared = false;
  let complete = true;
  let oldRemaining = 0;
  let newRemaining = 0;
  for (const char of remerge) {
    const code = char.charCodeAt(0);
    if (
      (code < 32 && code !== 9 && code !== 10 && code !== 13) ||
      code === 127 ||
      code === 0xfffd
    ) {
      complete = false;
      break;
    }
  }
  const flush = () => {
    // Each file's reported content conflict must have complete, readable markers.
    if (region !== "none" || (declared && completed === 0)) complete = false;
    if (path !== null && dropped.length > 0) files.push({ path, lines: dropped });
    dropped = [];
    region = "none";
    markerSize = 0;
    declared = false;
    completed = 0;
  };
  for (const raw of remerge.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (oldRemaining === 0 && newRemaining === 0) {
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (hunk) {
        oldRemaining = Number(hunk[1] ?? 1);
        newRemaining = Number(hunk[2] ?? 1);
        continue;
      }
      if (line.startsWith("diff --git ")) {
        flush();
        path = null;
        continue;
      }
      if (line.startsWith("remerge ")) {
        if (line.startsWith("remerge CONFLICT (content):")) declared = true;
        else complete = false;
        continue;
      }
      if (
        /^(?:Binary files |(?:old|new|deleted file|new file) mode 160000|index .* 160000)/.test(
          line,
        )
      ) {
        complete = false;
        continue;
      }
      if (line.startsWith("+++ ")) {
        const target = line.slice(4);
        if (target !== "/dev/null") path = unquote(target).replace(/^b\//, "");
        continue;
      }
      if (line.startsWith("--- ")) {
        if (path === null && line.slice(4) !== "/dev/null") {
          path = unquote(line.slice(4)).replace(/^a\//, "");
        }
        continue;
      }
      continue;
    }
    if (line.startsWith("\\ No newline at end of file")) continue;
    const indicator = line.charAt(0);
    if (indicator === "-" || indicator === " ") oldRemaining--;
    if (indicator === "+" || indicator === " ") newRemaining--;
    if (oldRemaining < 0 || newRemaining < 0 || !["-", "+", " "].includes(indicator)) {
      complete = false;
      break;
    }
    const sign = line.charAt(0);
    if (sign !== "-" && sign !== " ") continue;
    const content = line.slice(1);
    const start = /^(<+)( |$)/.exec(content);
    if (start?.[1]) {
      if (!path || region !== "none" || start[1].length < 7) complete = false;
      region = "ours";
      markerSize = start[1].length;
    } else if (region !== "none" && content.startsWith(`${"|".repeat(markerSize)} `))
      region = "base";
    else if (region !== "none" && content === "=".repeat(markerSize)) region = "theirs";
    else if (region !== "none" && content.startsWith(`${">".repeat(markerSize)} `)) {
      if (region !== "theirs") complete = false;
      region = "none";
      completed++;
      conflicts++;
    } else if (region === protectedRegion && sign === "-") dropped.push(content);
  }
  flush();
  return {
    inspected: complete && oldRemaining === 0 && newRemaining === 0 && conflicts > 0,
    drops: files,
  };
}

/** A path git quoted C-style ("a/f\303\251.txt"), or the text as it is. */
function unquote(text: string): string {
  if (!text.startsWith('"') || !text.endsWith('"')) return text;
  const bytes: number[] = [];
  const body = text.slice(1, -1);
  const escapes: Record<string, number> = {
    n: 10,
    t: 9,
    '"': 34,
    "\\": 92,
    a: 7,
    b: 8,
    f: 12,
    r: 13,
    v: 11,
  };
  for (let i = 0; i < body.length; i++) {
    const char = body.charAt(i);
    if (char !== "\\") {
      bytes.push(...new TextEncoder().encode(char));
      continue;
    }
    const next = body.charAt(i + 1);
    if (/[0-7]/.test(next)) {
      bytes.push(Number.parseInt(body.slice(i + 1, i + 4), 8));
      i += 3;
    } else {
      bytes.push(escapes[next] ?? next.charCodeAt(0));
      i += 1;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** Manifests and lockfiles: a change to one means the setup command runs again. */
const MANIFESTS = new Set([
  "package.json",
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "deno.json",
  "deno.lock",
  "Cargo.toml",
  "Cargo.lock",
  "go.mod",
  "go.sum",
  "pyproject.toml",
  "poetry.lock",
  "uv.lock",
  "Pipfile",
  "Pipfile.lock",
  "requirements.txt",
  "Gemfile",
  "Gemfile.lock",
  "composer.json",
  "composer.lock",
  "mix.exs",
  "mix.lock",
  "pubspec.yaml",
  "pubspec.lock",
  "Package.swift",
  "Package.resolved",
  "build.gradle",
  "build.gradle.kts",
  "pom.xml",
  ".gitmodules",
]);

export function touchesManifest(paths: readonly string[]): boolean {
  return paths.some((path) => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    return (
      MANIFESTS.has(name) || /^requirements.*\.txt$/.test(name) || /\.(cs|fs|vb)proj$/.test(name)
    );
  });
}
