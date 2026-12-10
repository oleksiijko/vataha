// `copyFiles` (section 19): untracked files such as `.env` copied from the project folder
// into a task's new worktree. Only files inside the project are read, only files inside the
// worktree are written, nothing that exists is overwritten, and the total size is capped.

import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { COPY_FILES_MAX_BYTES, COPY_FILES_MAX_FILES } from "@shared/limits";

const within = (child: string, parent: string) =>
  child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/** The real path of `path`, or of its deepest ancestor that exists. */
function nearestExisting(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    if (parent === path) throw new Error(`No folder of ${path} exists`);
    return nearestExisting(parent);
  }
}

interface Planned {
  rel: string;
  source: string;
  /** The file found when planning: the copy reads this file or nothing. */
  dev: bigint;
  ino: bigint;
}

interface Skipped {
  path: string;
  reason: string;
}

export interface CopyPlan {
  from: string;
  planned: Planned[];
  skipped: Skipped[];
}

const tooLarge = () =>
  new Error(
    `copyFiles matches more than ${COPY_FILES_MAX_BYTES / 1024 / 1024} MB. Narrow the patterns.`,
  );

/** Why a file is not copied when the worktree has it already (tracked, or copied before). */
export const ALREADY_IN_WORKTREE = "the worktree already has it";

/**
 * Copies the files under `fromDir` that match `patterns` into the same place under `toDir`.
 * A symlink is followed only when it resolves to a file inside `fromDir`. Returns what was
 * copied and what was left out, with the reason. Throws, before copying anything, when the
 * matches exceed the file or size cap.
 */
export function copyMatchingFiles(
  fromDir: string,
  toDir: string,
  patterns: readonly string[],
): { copied: string[]; skipped: Skipped[] } {
  return copyPlanned(planCopies(fromDir, patterns), toDir);
}

/** The files to copy, checked against the caps. */
export function planCopies(fromDir: string, patterns: readonly string[]): CopyPlan {
  const from = realpathSync(fromDir);
  const skipped: Skipped[] = [];
  const planned = new Map<string, Planned>();
  let bytes = 0;

  for (const pattern of patterns) {
    const glob = new Bun.Glob(pattern);
    for (const found of glob.scanSync({
      cwd: from,
      dot: true,
      onlyFiles: false,
      followSymlinks: false,
    })) {
      const rel = found.split(sep).join("/");
      if (planned.has(rel) || rel.split("/").includes(".git")) continue;
      const path = join(from, ...rel.split("/"));
      let source: string;
      try {
        source = realpathSync(path);
      } catch {
        skipped.push({ path: rel, reason: "it is a broken link" });
        continue;
      }
      if (!within(source, from)) {
        skipped.push({ path: rel, reason: "it points outside the project" });
        continue;
      }
      const stat = statSync(source, { bigint: true });
      if (!stat.isFile()) continue;
      if (planned.size >= COPY_FILES_MAX_FILES) {
        throw new Error(
          `copyFiles matches more than ${COPY_FILES_MAX_FILES} files. Narrow the patterns.`,
        );
      }
      bytes += Number(stat.size);
      if (bytes > COPY_FILES_MAX_BYTES) throw tooLarge();
      planned.set(rel, { rel, source, dev: stat.dev, ino: stat.ino });
    }
  }
  const sorted = [...planned.values()].sort((a, b) => a.rel.localeCompare(b.rel));
  return { from, planned: sorted, skipped };
}

// Windows has no O_NOFOLLOW: there the path is checked again after opening.
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

/** Opens the planned file, or returns null when the path no longer leads to it. */
function openPlanned(plan: Planned, from: string): { fd: number; mode: number } | null {
  let fd: number;
  try {
    fd = openSync(plan.source, constants.O_RDONLY | NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (
      stat.isFile() &&
      stat.dev === plan.dev &&
      stat.ino === plan.ino &&
      (NOFOLLOW !== 0 || within(realpathSync(plan.source), from))
    ) {
      return { fd, mode: Number(stat.mode & 0o777n) };
    }
  } catch {
    // Treated as changed.
  }
  closeSync(fd);
  return null;
}

/**
 * Copies `fd` into the new file `target`, at most `budget` bytes. Over it, the partial copy
 * is removed and the cap error thrown. Returns the bytes copied.
 */
function copyCapped(fd: number, target: string, mode: number, budget: number): number {
  const out = openSync(target, "wx", mode);
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let total = 0;
  try {
    for (let n = readSync(fd, buffer); n > 0; n = readSync(fd, buffer)) {
      total += n;
      if (total > budget) throw tooLarge();
      writeSync(out, buffer, 0, n);
    }
  } catch (error) {
    closeSync(out);
    unlinkSync(target);
    throw error;
  }
  closeSync(out);
  return total;
}

/**
 * Copies a plan into `toDir`. A source that changed since planning (another file, a link, a
 * device) is left out; the size cap holds for the bytes actually read.
 */
export function copyPlanned(
  plan: CopyPlan,
  toDir: string,
  maxBytes = COPY_FILES_MAX_BYTES,
): { copied: string[]; skipped: Skipped[] } {
  const to = realpathSync(toDir);
  const skipped = [...plan.skipped];
  let budget = maxBytes;
  const copied: string[] = [];
  for (const source of plan.planned) {
    const { rel } = source;
    const target = join(to, ...rel.split("/"));
    try {
      lstatSync(target);
      skipped.push({ path: rel, reason: ALREADY_IN_WORKTREE });
      continue;
    } catch {
      // Missing: copied below.
    }
    // A tracked symlinked folder in the worktree must not carry the copy (or a new folder)
    // elsewhere: checked on the deepest folder that exists, before anything is created.
    const existing = nearestExisting(dirname(target));
    if (existing !== to && !within(existing, to)) {
      skipped.push({ path: rel, reason: "its folder in the worktree points elsewhere" });
      continue;
    }
    const opened = openPlanned(source, plan.from);
    if (!opened) {
      skipped.push({ path: rel, reason: "it changed while it was being copied" });
      continue;
    }
    try {
      mkdirSync(dirname(target), { recursive: true });
      const folder = realpathSync(dirname(target));
      budget -= copyCapped(opened.fd, join(folder, basename(target)), opened.mode, budget);
    } finally {
      closeSync(opened.fd);
    }
    copied.push(rel);
  }
  return { copied, skipped };
}
