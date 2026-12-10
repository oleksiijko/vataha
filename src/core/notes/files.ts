// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
//
// The files behind project notes (docs/ARCHITECTURE.md, section 20): checking the files a
// note refers to, the content hash each had when the note was checked, and whether they
// still have it. No git is involved, so a note works the same in any folder.

import { realpathSync, type Stats, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { NoteFreshness, NoteRef, NoteRefInput } from "@shared/contracts";
import { HttpError } from "../http/server";

/** Hashes are kept per file until this many pile up; an unchanged file is read once. */
const HASH_CACHE_MAX = 5_000;
/** Coarser than any file system's mtime resolution (FAT keeps two seconds). */
const RACY_MS = 3_000;

/** How a note shows a file: `src/a.ts`, or `src/a.ts:12` with a line. */
export const refLabel = (ref: Pick<NoteRef, "path" | "line">) =>
  ref.line ? `${ref.path}:${ref.line}` : ref.path;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const isMissing = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "ENOENT" || error.code === "ENOTDIR");

interface FileState {
  real: string;
  /** Relative to the folder, with `/`, in the file system's own spelling. */
  path: string;
  size: number;
  mtimeMs: number;
}

type Located = FileState | { problem: string; unreadable: boolean };

/**
 * The file `refPath` names inside `root` (a real path). A path that leaves the folder is
 * refused before anything outside is looked at; a symlink that leads out, a folder and
 * anything in `.git` are refused too. `unreadable` marks a file that exists but cannot be read.
 */
function locate(root: string, refPath: string): Located {
  const inside = (path: string) => {
    const rel = relative(root, path);
    return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  };
  const resolved = resolve(root, refPath);
  if (!inside(resolved)) {
    return {
      problem: `${refPath} is outside the project. Give paths relative to the project folder.`,
      unreadable: false,
    };
  }
  let real: string;
  let stats: Stats;
  try {
    real = realpathSync.native(resolved);
    stats = statSync(real);
  } catch (error) {
    return isMissing(error)
      ? { problem: `There is no file ${refPath} in the project.`, unreadable: false }
      : { problem: `${refPath} could not be read: ${errorText(error)}`, unreadable: true };
  }
  if (!inside(real)) return { problem: `${refPath} leads outside the project.`, unreadable: false };
  const path = relative(root, real).split(sep).join("/");
  if (path.split("/")[0]?.toLowerCase() === ".git") {
    return {
      problem: `${refPath} is inside .git; refer to the project's own files.`,
      unreadable: false,
    };
  }
  if (!stats.isFile())
    return { problem: `${refPath} is a folder; refer to a file.`, unreadable: false };
  return { real, path, size: stats.size, mtimeMs: stats.mtimeMs };
}

const read = new Map<string, { size: number; mtimeMs: number; hash: string; lines: number }>();

/** The file's sha-256 and line count, read in one pass, cached while its size and mtime hold. */
async function contentOf(file: FileState): Promise<{ hash: string; lines: number }> {
  const cached = read.get(file.real);
  if (cached && cached.size === file.size && cached.mtimeMs === file.mtimeMs) return cached;
  const hasher = new Bun.CryptoHasher("sha256");
  let lines = 0;
  let last = 10;
  for await (const chunk of Bun.file(file.real).stream()) {
    hasher.update(chunk);
    for (let i = chunk.indexOf(10); i !== -1; i = chunk.indexOf(10, i + 1)) lines++;
    if (chunk.length > 0) last = chunk[chunk.length - 1] ?? last;
  }
  // A last line without a line break still counts.
  const entry = {
    size: file.size,
    mtimeMs: file.mtimeMs,
    hash: hasher.digest("hex"),
    lines: last === 10 ? lines : lines + 1,
  };
  read.delete(file.real);
  // A file changed this recently could change again within the same mtime tick (whole
  // seconds on some file systems) without its size changing: it is read again next time.
  if (Date.now() - file.mtimeMs < RACY_MS) return entry;
  if (read.size >= HASH_CACHE_MAX) read.delete(read.keys().next().value ?? "");
  read.set(file.real, entry);
  return entry;
}

const refused = (reason: string) => new HttpError(400, reason);

/**
 * Checks each ref inside `folder` (the calling task's workspace, or the project folder for
 * the user's notes) and returns them as stored, with the hash of the file now, without
 * duplicates. Throws HttpError 400 with the reason for the first bad ref.
 */
export async function checkRefs(folder: string, refs: readonly NoteRefInput[]): Promise<NoteRef[]> {
  let root: string;
  try {
    root = realpathSync.native(folder);
  } catch {
    throw refused("The workspace folder is missing, so the files cannot be checked.");
  }
  const checked: NoteRef[] = [];
  for (const ref of refs) {
    const file = locate(root, ref.path);
    if ("problem" in file) throw refused(file.problem);
    let content: { hash: string; lines: number };
    try {
      content = await contentOf(file);
    } catch (error) {
      throw refused(`${ref.path} could not be read: ${errorText(error)}`);
    }
    if (ref.line !== undefined && ref.line > content.lines) {
      throw refused(
        `${ref.path} has ${content.lines} line${content.lines === 1 ? "" : "s"}, so line ${ref.line} does not exist.`,
      );
    }
    const stored: NoteRef = {
      path: file.path,
      ...(ref.line ? { line: ref.line } : {}),
      hash: content.hash,
    };
    if (!checked.some((c) => c.path === stored.path && c.line === stored.line)) {
      checked.push(stored);
    }
  }
  return checked;
}

/**
 * Each note's freshness against the project folder now: `stale` when a file it refers to
 * has another hash or is gone, `unchecked` when one exists but cannot be read, `fresh`
 * otherwise (a note without files included). Each distinct file is read once.
 */
export async function freshnessOf(
  projectPath: string,
  notes: readonly { id: string; refs: readonly NoteRef[] }[],
): Promise<Map<string, NoteFreshness>> {
  let root: string;
  try {
    root = realpathSync.native(projectPath);
  } catch (error) {
    console.error(`[notes] the project folder ${projectPath} is missing:`, error);
    return new Map(notes.map((n) => [n.id, "unchecked"]));
  }
  const current = new Map<string, string | "gone" | "unreadable">();
  const now = async (path: string) => {
    const known = current.get(path);
    if (known !== undefined) return known;
    const file = locate(root, path);
    let state: string;
    if ("problem" in file) {
      state = file.unreadable ? "unreadable" : "gone";
    } else {
      try {
        state = (await contentOf(file)).hash;
      } catch {
        state = "unreadable";
      }
    }
    current.set(path, state);
    return state;
  };
  const result = new Map<string, NoteFreshness>();
  for (const note of notes) {
    let freshness: NoteFreshness = "fresh";
    for (const ref of note.refs) {
      const state = await now(ref.path);
      if (state === "unreadable") {
        freshness = "unchecked";
      } else if (state !== ref.hash) {
        freshness = "stale";
        break;
      }
    }
    result.set(note.id, freshness);
  }
  return result;
}

const caseFolding = new Map<string, boolean>();

/**
 * Whether paths in `folder` compare case-insensitively: the folder is looked up again with
 * the case of its own name flipped. A name without letters falls back to what Windows and
 * macOS do by default.
 */
export function ignoresCase(folder: string): boolean {
  const cached = caseFolding.get(folder);
  if (cached !== undefined) return cached;
  let folds = process.platform === "win32" || process.platform === "darwin";
  try {
    const real = realpathSync.native(folder);
    const name = basename(real);
    const flipped = [...name]
      .map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()))
      .join("");
    if (flipped !== name) {
      const own = statSync(real, { bigint: true });
      const other = statSync(join(dirname(real), flipped), { bigint: true, throwIfNoEntry: false });
      folds = other !== undefined && other.ino === own.ino && other.dev === own.dev;
    }
  } catch (error) {
    console.error(`[notes] could not tell how paths compare in ${folder}:`, error);
  }
  caseFolding.set(folder, folds);
  return folds;
}
