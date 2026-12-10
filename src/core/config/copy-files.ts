// `copyFiles` (section 19): untracked files such as `.env` copied from the project folder
// into a task's new worktree. Only files inside the project are read, only files inside the
// worktree are written, nothing that exists is overwritten, and the total size is capped.

import { constants, copyFileSync, lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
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
}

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
): { copied: string[]; skipped: { path: string; reason: string }[] } {
  const from = realpathSync(fromDir);
  const to = realpathSync(toDir);
  const skipped: { path: string; reason: string }[] = [];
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
      const stat = statSync(source);
      if (!stat.isFile()) continue;
      if (planned.size >= COPY_FILES_MAX_FILES) {
        throw new Error(
          `copyFiles matches more than ${COPY_FILES_MAX_FILES} files. Narrow the patterns.`,
        );
      }
      bytes += stat.size;
      if (bytes > COPY_FILES_MAX_BYTES) {
        throw new Error(
          `copyFiles matches more than ${COPY_FILES_MAX_BYTES / 1024 / 1024} MB. Narrow the patterns.`,
        );
      }
      planned.set(rel, { rel, source });
    }
  }

  const copied: string[] = [];
  for (const { rel, source } of [...planned.values()].sort((a, b) => a.rel.localeCompare(b.rel))) {
    const target = join(to, ...rel.split("/"));
    try {
      lstatSync(target);
      skipped.push({ path: rel, reason: "the worktree already has it" });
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
    mkdirSync(dirname(target), { recursive: true });
    const folder = realpathSync(dirname(target));
    copyFileSync(source, join(folder, basename(target)), constants.COPYFILE_EXCL);
    copied.push(rel);
  }
  return { copied, skipped };
}
