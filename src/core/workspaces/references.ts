// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import { realpathSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, sep } from "node:path";
import { expandAtTokens, isSafeReference, MAX_REFERENCE_FILES } from "@shared/at-refs";
import type { Task } from "@shared/contracts";
import type { Db } from "../db/db";
import { getProject } from "../db/rows";
import { HttpError } from "../http/server";
import { isInside } from "../platform/paths";
import { gitOk, repoOf } from "./git";

/** Agent prompts contain literal paths, not JSON strings or shell arguments. */
export function formatResolvedReference(absolute: string): string | null {
  if (absolute.includes('"')) return null;
  return /\s/.test(absolute) ? `"${absolute}"` : absolute;
}

/** Existence and containment are checked again at dispatch, never trusted from the picker. */
export function resolveReference(
  cwd: string,
  path: string,
  directory = path.endsWith("/"),
): string | null {
  if (!isSafeReference(path)) return null;
  try {
    const root = realpathSync.native(cwd);
    const resolved = realpathSync.native(join(root, path));
    if (!isInside(resolved, root)) return null;
    const stat = statSync(resolved);
    if (directory ? !stat.isDirectory() : !stat.isFile() && !stat.isDirectory()) return null;
    const absolute = stat.isDirectory() ? resolved + sep : resolved;
    return formatResolvedReference(absolute);
  } catch (error) {
    if (error instanceof Error && "code" in error) return null;
    throw error;
  }
}

export function expandReferences(cwd: string, text: string): string {
  return expandAtTokens(text, (path, directory) => resolveReference(cwd, path, directory));
}

export async function referenceScope(db: Db, task: Task) {
  const project = getProject(db, task.projectId);
  if (!project) throw new HttpError(404, "The task's project no longer exists.");
  if (task.worktreePath) return { dir: task.worktreePath, ref: null };
  if (task.isolation === "none") return { dir: project.path, ref: null };
  const repo = await repoOf(project.path);
  if (!repo || !task.baseSha)
    throw new HttpError(409, "No task folder or base commit is available. Start the task first.");
  return { dir: repo.root, ref: task.baseSha };
}

export async function listReferenceFiles(scope: { dir: string; ref: string | null }) {
  let files: string[];
  let truncated = false;
  if (scope.ref) {
    // The pinned commit is server-owned; symlink blobs and submodules are not file references.
    files = (await gitOk(scope.dir, ["ls-tree", "-r", "-z", scope.ref]))
      .split("\0")
      .flatMap((entry) => {
        const match = /^100\d+ blob [a-f0-9]+\t([\s\S]+)$/.exec(entry);
        return match?.[1] && isSafeReference(match[1]) ? [match[1]] : [];
      });
  } else if (await repoOf(scope.dir)) {
    const tracked = await gitOk(scope.dir, [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
    ]);
    files = [...new Set(tracked.split("\0"))].filter(
      (path) => resolveReference(scope.dir, path) !== null,
    );
  } else {
    files = [];
    const folders = [""];
    while (folders.length && files.length < MAX_REFERENCE_FILES) {
      const folder = folders.shift() ?? "";
      const entries = await readdir(join(scope.dir, folder), { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name === ".git") continue;
        const path = folder + entry.name;
        if (!isSafeReference(path) || entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) folders.push(`${path}/`);
        else if (entry.isFile()) files.push(path);
      }
    }
    truncated = folders.length > 0;
  }
  files.sort();
  truncated ||= files.length > MAX_REFERENCE_FILES;
  const paths = new Set<string>();
  for (const file of files.slice(0, MAX_REFERENCE_FILES)) {
    paths.add(file);
    for (let at = file.indexOf("/"); at >= 0; at = file.indexOf("/", at + 1))
      paths.add(file.slice(0, at + 1));
  }
  return { paths: [...paths].sort(), truncated };
}
