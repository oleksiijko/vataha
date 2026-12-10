// Comparing folders the way the file system sees them. On Windows and on default macOS
// volumes `C:\Work` and `c:\work` (or `/Users/a/Work` and `/Users/a/work`) are one folder;
// on Linux and on case-sensitive volumes they are two. Every folder comparison in the core
// goes through here.
import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, parse, sep } from "node:path";

const IS_WINDOWS = process.platform === "win32";

/** The part of a path that exists, as the disk has it, and the rest as written. */
interface Resolved {
  real: string;
  missing: string[];
}

/**
 * Walks `path` the way the system does: `..` leaves the folder a symlink points to, not the
 * folder the link sits in. Throws on a relative or empty path, which is a caller's bug: it
 * would silently be taken against the core's own working folder.
 */
function resolveParts(path: string): Resolved {
  if (!isAbsolute(path)) throw new Error(`Expected an absolute path, got "${path}"`);
  const { root } = parse(path);
  let current: Resolved = { real: root, missing: [] };
  for (const part of path.slice(root.length).split(/[\\/]+/)) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      current =
        current.missing.length > 0
          ? { real: current.real, missing: current.missing.slice(0, -1) }
          : { real: dirname(current.real), missing: [] };
      continue;
    }
    const next = join(current.real, part);
    current =
      current.missing.length === 0 && existsSync(next)
        ? { real: realpathSync.native(next), missing: [] }
        : { real: current.real, missing: [...current.missing, part] };
  }
  return current;
}

/**
 * `path` with symlinks resolved, in the part of it that exists. Resolving also gives that part
 * the case it has on disk wherever the file system ignores case, so two spellings of one
 * folder come out the same; a part that does not exist is kept as written. The native resolver
 * is the one that also expands Windows short names (`C:\Users\RUNNER~1` is
 * `C:\Users\runneradmin`, the form git reports); the plain one keeps them.
 */
export function realPath(path: string): string {
  const { real, missing } = resolveParts(path);
  return join(real, ...missing);
}

/** What a volume does with case when the disk cannot be asked: Windows and macOS ignore it. */
const PLATFORM_IGNORES_CASE = IS_WINDOWS || process.platform === "darwin";

/**
 * Whether the volume holding `path` ignores case in names, asked of the disk: the nearest
 * name in its existing part with letters, spelled the other way, is the same folder. Missing
 * parts are skipped up to the nearest one that exists. With no letters on its volume, or
 * nothing of the path left to ask (a removed drive, a folder deleted while it was read), the
 * platform's default. Never throws for a missing path; a relative path is a caller's bug and
 * throws. The one check for the core (folder comparison, the Advisor's overlap, notes' paths).
 */
export function ignoresCase(path: string): boolean {
  if (!isAbsolute(path)) throw new Error(`Expected an absolute path, got "${path}"`);
  try {
    return volumeIgnoresCase(resolveParts(path).real);
  } catch (error) {
    if (!isFileSystemError(error)) throw error;
    return PLATFORM_IGNORES_CASE;
  }
}

/** An error from the file system (it carries a code such as ENOENT), not a bug. */
const isFileSystemError = (error: unknown) =>
  error instanceof Error && typeof (error as { code?: unknown }).code === "string";

function volumeIgnoresCase(dir: string): boolean {
  const device = statSync(dir).dev;
  for (let at = dir; dirname(at) !== at; at = dirname(at)) {
    const name = at.slice(dirname(at).length).replace(/^[\\/]+/, "");
    const flipped = [...name]
      .map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()))
      .join("");
    if (flipped === name) continue;
    const here = statSync(at);
    if (here.dev !== device) break;
    const other = join(dirname(at), flipped);
    if (!existsSync(other)) return false;
    const there = statSync(other);
    return there.dev === here.dev && there.ino === here.ino;
  }
  return PLATFORM_IGNORES_CASE;
}

/**
 * The form of `path` to compare. On Windows it is also lower-cased: NTFS ignores case (only
 * folders set case-sensitive for WSL do not), so the comparison does not lean on the case the
 * system reports. A part that does not exist yet is lower-cased where its volume ignores case,
 * since it will be one folder however it is spelled.
 */
export function pathKey(path: string): string {
  const { real, missing } = resolveParts(path);
  if (IS_WINDOWS) return join(real, ...missing).toLowerCase();
  const fold = missing.length > 0 && ignoresCase(real);
  return join(real, ...(fold ? missing.map((part) => part.toLowerCase()) : missing));
}

/** Whether two paths name the same file or folder. */
export function samePath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

/** Whether `child` lies inside the folder `parent` (not the folder itself). */
export function isInside(child: string, parent: string): boolean {
  const folder = pathKey(parent);
  const key = pathKey(child);
  return key !== folder && key.startsWith(folder.endsWith(sep) ? folder : folder + sep);
}

/** Whether `child` is the folder `parent` or lies inside it. */
export function isSameOrInside(child: string, parent: string): boolean {
  return samePath(child, parent) || isInside(child, parent);
}
