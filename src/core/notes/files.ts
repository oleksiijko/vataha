// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
//
// The files behind project notes (docs/ARCHITECTURE.md, section 20): checking the files a
// note refers to, the revision it was checked against, and whether those files changed since.

import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { NoteFreshness, NoteRef } from "@shared/contracts";
import { HttpError } from "../http/server";
import { git, repoOf, workingCopyTree } from "../workspaces/git";

/** A working copy's tree is reused this long; notes are read in bursts (a list, a prompt). */
const TREE_TTL_MS = 1_500;
/** Two trees always differ the same way, so diffs are kept until this many pile up. */
const DIFF_CACHE_MAX = 500;
const OBJECT_ID = /^[0-9a-f]{40,64}$/;

const refused = (reason: string) => new HttpError(400, reason);

/** How a note shows a file: `src/a.ts`, or `src/a.ts:12` with a line. */
export const refLabel = (ref: NoteRef) => (ref.line ? `${ref.path}:${ref.line}` : ref.path);

async function lineCount(file: string): Promise<number> {
  let lines = 0;
  let last = 10;
  for await (const chunk of Bun.file(file).stream()) {
    for (let i = chunk.indexOf(10); i !== -1; i = chunk.indexOf(10, i + 1)) lines++;
    if (chunk.length > 0) last = chunk[chunk.length - 1] ?? last;
  }
  // A last line without a line break still counts.
  return last === 10 ? lines : lines + 1;
}

/**
 * Checks each ref inside `folder` (the calling task's workspace, or the project folder for
 * the user's notes) and returns them as stored: relative to the folder, with `/`, in the
 * file system's own spelling, without duplicates. A path that leaves the folder is refused
 * before anything outside is looked at; a symlink that leads out is refused too.
 */
export async function checkRefs(folder: string, refs: readonly NoteRef[]): Promise<NoteRef[]> {
  let root: string;
  try {
    root = realpathSync.native(folder);
  } catch {
    throw refused("The workspace folder is missing, so the files cannot be checked.");
  }
  const inside = (path: string) => {
    const rel = relative(root, path);
    return rel !== "" && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
  };
  const checked: NoteRef[] = [];
  for (const ref of refs) {
    const resolved = resolve(root, ref.path);
    if (!inside(resolved)) {
      throw refused(
        `${ref.path} is outside the project. Give paths relative to the project folder.`,
      );
    }
    let real: string;
    let isFile: boolean;
    try {
      real = realpathSync.native(resolved);
      isFile = statSync(real).isFile();
    } catch {
      throw refused(`There is no file ${ref.path} in the project.`);
    }
    if (!inside(real)) throw refused(`${ref.path} leads outside the project.`);
    const path = relative(root, real).split(sep).join("/");
    if (path.split("/")[0]?.toLowerCase() === ".git") {
      throw refused(`${ref.path} is inside .git; refer to the project's own files.`);
    }
    if (!isFile) throw refused(`${ref.path} is a folder; refer to a file.`);
    if (ref.line !== undefined) {
      let lines: number;
      try {
        lines = await lineCount(real);
      } catch (error) {
        throw refused(
          `${ref.path} could not be read: ${error instanceof Error ? error.message : error}`,
        );
      }
      if (ref.line > lines) {
        throw refused(
          `${ref.path} has ${lines} line${lines === 1 ? "" : "s"}, so line ${ref.line} does not exist.`,
        );
      }
    }
    const stored: NoteRef = ref.line === undefined ? { path } : { path, line: ref.line };
    if (!checked.some((c) => c.path === stored.path && c.line === stored.line)) {
      checked.push(stored);
    }
  }
  return checked;
}

// ─── Revisions and freshness ─────────────────────────────────────────────────────────────

const trees = new Map<string, { at: number; tree: Promise<string> }>();
const diffs = new Map<string, Set<string>>();
const ignoreCase = new Map<string, Promise<boolean>>();

/**
 * The tree of the working copy at `root`, reused while younger than `maxAgeMs`. A note's
 * revision is always read anew (0): an older tree could miss the edit the note is about.
 */
function currentTree(root: string, maxAgeMs = TREE_TTL_MS): Promise<string> {
  const cached = trees.get(root);
  if (cached && Date.now() - cached.at < maxAgeMs) return cached.tree;
  const tree = workingCopyTree(root);
  trees.set(root, { at: Date.now(), tree });
  tree.catch(() => {
    if (trees.get(root)?.tree === tree) trees.delete(root);
  });
  return tree;
}

/** Whether git treats paths in this repository case-insensitively (it probes at init). */
function repoIgnoresCase(root: string): Promise<boolean> {
  let cached = ignoreCase.get(root);
  if (!cached) {
    cached = git(root, ["config", "--get", "--bool", "core.ignorecase"]).then(
      (r) => r.exitCode === 0 && r.stdout.trim() === "true",
    );
    ignoreCase.set(root, cached);
    cached.catch(() => ignoreCase.delete(root));
  }
  return cached;
}

/**
 * Whether paths in `folder` compare case-insensitively: git's own setting inside a
 * repository, otherwise what Windows and macOS do by default.
 */
export async function ignoresCase(folder: string): Promise<boolean> {
  try {
    const repo = await repoOf(folder);
    if (repo) return await repoIgnoresCase(repo.root);
  } catch (error) {
    console.error("[notes] could not ask git how paths compare:", error);
  }
  return process.platform === "win32" || process.platform === "darwin";
}

/**
 * What a note made now in `folder` is checked against: the tree of the folder's whole
 * working copy, uncommitted and untracked files included. Null outside git.
 */
export async function revisionOf(folder: string): Promise<string | null> {
  const repo = await repoOf(folder);
  return repo ? currentTree(repo.root, 0) : null;
}

/**
 * Repository paths that differ between two trees; null when git cannot compare them (a tree
 * is gone). Only answers are kept: a failure is asked again next time.
 */
async function changedBetween(root: string, from: string, to: string): Promise<Set<string> | null> {
  if (from === to) return new Set();
  const key = `${from}:${to}`;
  const cached = diffs.get(key);
  if (cached !== undefined) return cached;
  const result = await git(root, ["diff", "--name-only", "--no-renames", "-z", from, to, "--"]);
  if (result.exitCode !== 0) return null;
  const changed = new Set(result.stdout.split("\0").filter((p) => p !== ""));
  if (diffs.size >= DIFF_CACHE_MAX) diffs.delete(diffs.keys().next().value ?? "");
  diffs.set(key, changed);
  return changed;
}

/**
 * Each note's freshness against the project folder's working copy now: `stale` when a file
 * it refers to differs from its revision, `unchecked` outside git or when the revision is
 * gone, `fresh` otherwise. One diff per distinct revision.
 */
export async function freshnessOf(
  projectPath: string,
  notes: readonly { id: string; revision: string | null; refs: readonly NoteRef[] }[],
): Promise<Map<string, NoteFreshness>> {
  const result = new Map<string, NoteFreshness>(notes.map((n) => [n.id, "unchecked"]));
  if (notes.every((n) => n.revision === null)) return result;
  try {
    await compareRevisions(projectPath, notes, result);
  } catch (error) {
    // Notes stay readable when git fails; they are only shown as unchecked.
    console.error("[notes] could not check notes against the project's files:", error);
    return new Map(notes.map((n) => [n.id, "unchecked"]));
  }
  return result;
}

async function compareRevisions(
  projectPath: string,
  notes: readonly { id: string; revision: string | null; refs: readonly NoteRef[] }[],
  result: Map<string, NoteFreshness>,
): Promise<void> {
  const repo = await repoOf(projectPath);
  if (!repo) return;
  const tree = await currentTree(repo.root);
  const fold = (await repoIgnoresCase(repo.root))
    ? (p: string) => p.toLowerCase()
    : (p: string) => p;
  const byRevision = new Map<string, Set<string> | null>();
  for (const note of notes) {
    const revision = note.revision;
    if (revision === null || !OBJECT_ID.test(revision)) continue;
    if (!byRevision.has(revision)) {
      const changed = await changedBetween(repo.root, revision, tree);
      byRevision.set(revision, changed && new Set([...changed].map(fold)));
    }
    const changed = byRevision.get(revision);
    if (!changed) continue;
    const stale = note.refs.some((ref) => changed.has(fold(repo.prefix + ref.path)));
    result.set(note.id, stale ? "stale" : "fresh");
  }
}
