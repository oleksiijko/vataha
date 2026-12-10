// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
//
// The files behind project notes (docs/ARCHITECTURE.md, section 20): checking the files a
// note refers to, the content hash each had when the note was checked, and whether they
// still have it. No git is involved, so a note works the same in any folder.

import { type BigIntStats, constants, realpathSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  isVisibleText,
  type NoteFreshness,
  type NoteRef,
  type NoteRefInput,
} from "@shared/contracts";
import { NOTE_REF_MAX_BYTES, NOTE_REFS_MAX, NOTES_PER_PROJECT_MAX } from "@shared/limits";
import { HttpError } from "../http/server";
import { isInside } from "../platform/paths";

/** Hashes are kept for every file of every note of a few projects; an unchanged file is read once. */
const HASH_CACHE_MAX = NOTES_PER_PROJECT_MAX * NOTE_REFS_MAX * 4;
/** Coarser than any file system's mtime resolution (FAT keeps two seconds). */
const RACY_MS = 3_000;
/** Read and hashed between turns of the event loop. */
const CHUNK_BYTES = 1024 * 1024;
/** Files looked at between turns of the event loop while freshness is computed. */
const FILES_PER_TURN = 100;
const TOO_LARGE = `over ${NOTE_REF_MAX_BYTES / (1024 * 1024)} MB, too large to check`;

/** How a note shows a file: `src/a.ts`, or `src/a.ts:12` with a line. */
export const refLabel = (ref: Pick<NoteRef, "path" | "line">) =>
  ref.line ? `${ref.path}:${ref.line}` : ref.path;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const isMissing = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "ENOENT" || error.code === "ENOTDIR");
const nextTurn = () => new Promise<void>((done) => setImmediate(done));

interface FileState {
  real: string;
  /** Relative to the folder, with `/`, in the file system's own spelling. */
  path: string;
  stats: BigIntStats;
}

type Located = FileState | { problem: string; unreadable: boolean };

/**
 * The file `refPath` names inside `root` (a real path). A path that leaves the folder is
 * refused before anything outside is looked at; a symlink that leads out, anything that is
 * not a regular file, anything in a `.git` folder and a name with hidden characters are
 * refused too. `unreadable` marks a file that exists but cannot be read.
 */
function locate(root: string, refPath: string): Located {
  const resolved = resolve(root, refPath);
  const rel = relative(root, resolved);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return {
      problem: `${refPath} is outside the project. Give paths relative to the project folder.`,
      unreadable: false,
    };
  }
  let real: string;
  let stats: BigIntStats;
  try {
    real = realpathSync.native(resolved);
    stats = statSync(real, { bigint: true });
  } catch (error) {
    return isMissing(error)
      ? { problem: `There is no file ${refPath} in the project.`, unreadable: false }
      : { problem: `${refPath} could not be read: ${errorText(error)}`, unreadable: true };
  }
  if (!isInside(real, root)) {
    return { problem: `${refPath} leads outside the project.`, unreadable: false };
  }
  const path = relative(root, real).split(sep).join("/");
  if (path.split("/").some((segment) => segment.toLowerCase() === ".git")) {
    return {
      problem: `${refPath} is inside .git; refer to the project's own files.`,
      unreadable: false,
    };
  }
  if (!isVisibleText(path)) {
    return {
      problem: `${refPath} leads to a file whose name has control or invisible characters.`,
      unreadable: false,
    };
  }
  if (!stats.isFile()) {
    const what = stats.isDirectory() ? "a folder" : "not a regular file";
    return { problem: `${refPath} is ${what}; refer to a file.`, unreadable: false };
  }
  return { real, path, stats };
}

interface Content {
  hash: string;
  lines: number;
}

/** What a cached hash is valid for: the same file, unchanged in size, content and metadata. */
const signatureOf = (s: BigIntStats) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
const hashes = new Map<string, Content & { signature: string }>();
/** Hashes being computed, by real path and signature: a second caller waits for the first. */
const hashing = new Map<string, Promise<Content>>();
let filesHashed = 0;

/** How many files have been read and hashed since the core started (tests count reads). */
export const hashedFileCount = () => filesHashed;

/** The file's sha-256 and line count, from the cache while it holds, else read once. */
function contentOf(file: FileState): Promise<Content> {
  const signature = signatureOf(file.stats);
  const cached = hashes.get(file.real);
  if (cached?.signature === signature) return Promise.resolve(cached);
  const key = `${file.real}\n${signature}`;
  const running = hashing.get(key);
  if (running) return running;
  const started = hashFile(file).finally(() => hashing.delete(key));
  hashing.set(key, started);
  return started;
}

/** Whether `real` still resolves to itself and names the file that was opened. */
function stillLeadsTo(real: string, opened: BigIntStats): boolean {
  try {
    if (realpathSync.native(real) !== real) return false;
    const now = statSync(real, { bigint: true });
    return now.dev === opened.dev && now.ino === opened.ino;
  } catch {
    return false;
  }
}

/**
 * Reads the file through one descriptor, a chunk per turn of the event loop. The descriptor
 * must be the regular file `locate` checked, and the path must still lead to it, so a folder
 * swapped for a link after the check cannot make the core read outside the project; opening
 * does not wait for a writer when a FIFO was swapped in.
 */
async function hashFile(file: FileState): Promise<Content> {
  const handle = await open(file.real, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isFile() ||
      opened.dev !== file.stats.dev ||
      opened.ino !== file.stats.ino ||
      !stillLeadsTo(file.real, opened)
    ) {
      throw new Error("it changed while it was being checked");
    }
    // Up to the size that was checked, so a file growing meanwhile cannot run past the cap.
    const size = Number(opened.size);
    const hasher = new Bun.CryptoHasher("sha256");
    const buffer = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, Math.max(size, 1)));
    let read = 0;
    let lines = 0;
    let last = 10;
    while (read < size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - read));
      if (bytesRead === 0) break;
      const chunk = buffer.subarray(0, bytesRead);
      hasher.update(chunk);
      for (let i = chunk.indexOf(10); i !== -1; i = chunk.indexOf(10, i + 1)) lines++;
      last = chunk[bytesRead - 1] ?? last;
      read += bytesRead;
    }
    filesHashed++;
    // A last line without a line break still counts.
    const content = { hash: hasher.digest("hex"), lines: last === 10 ? lines : lines + 1 };
    hashes.delete(file.real);
    // A file changed this recently could change again within the same mtime tick (whole
    // seconds on some file systems) without its size changing: it is read again next time.
    if (Date.now() - Number(opened.mtimeMs) >= RACY_MS) {
      if (hashes.size >= HASH_CACHE_MAX) hashes.delete(hashes.keys().next().value ?? "");
      hashes.set(file.real, { ...content, signature: signatureOf(opened) });
    }
    return content;
  } finally {
    await handle.close();
  }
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
    if (file.stats.size > NOTE_REF_MAX_BYTES) {
      throw refused(`${ref.path} is ${TOO_LARGE}; refer to a smaller file.`);
    }
    let content: Content;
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
 * has another hash or is gone, `unchecked` when one exists but cannot be read or is too
 * large to check (it is not read then), `fresh` otherwise (a note without files included).
 * Each distinct file is read once.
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
  const current = new Map<string, string>();
  const GONE = "gone";
  const UNCHECKED = "unchecked";
  let looked = 0;
  const now = async (path: string) => {
    const known = current.get(path);
    if (known !== undefined) return known;
    if (++looked % FILES_PER_TURN === 0) await nextTurn();
    const file = locate(root, path);
    let state: string;
    if ("problem" in file) {
      state = file.unreadable ? UNCHECKED : GONE;
    } else if (file.stats.size > NOTE_REF_MAX_BYTES) {
      state = UNCHECKED;
    } else {
      try {
        state = (await contentOf(file)).hash;
      } catch {
        state = UNCHECKED;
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
      if (state === UNCHECKED) {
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
