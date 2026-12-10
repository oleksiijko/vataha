// Comparing folders the way the file system sees them. On Windows and on default macOS
// volumes `C:\Work` and `c:\work` (or `/Users/a/Work` and `/Users/a/work`) are one folder;
// on Linux and on case-sensitive volumes they are two. Every folder comparison in the core
// goes through here.
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

const IS_WINDOWS = process.platform === "win32";

/**
 * `path` made absolute with symlinks resolved, in the part of it that exists. Resolving also
 * gives that part the case it has on disk wherever the file system ignores case, so two
 * spellings of one folder come out the same; a part that does not exist is kept as written.
 * The native resolver is the one that also expands Windows short names (`C:\Users\RUNNER~1`
 * is `C:\Users\runneradmin`, the form git reports); the plain one keeps them.
 */
export function realPath(path: string): string {
  const full = resolve(path);
  if (existsSync(full)) return realpathSync.native(full);
  const parent = dirname(full);
  return parent === full ? full : join(realPath(parent), basename(full));
}

/**
 * The form of `path` to compare. On Windows it is also lower-cased: NTFS ignores case (only
 * folders set case-sensitive for WSL do not), so the comparison does not lean on the case the
 * system reports.
 */
export function pathKey(path: string): string {
  const real = realPath(path);
  return IS_WINDOWS ? real.toLowerCase() : real;
}

/** Whether two paths name the same file or folder. */
export function samePath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

/** Whether `child` lies inside the folder `parent` (not the folder itself). */
export function isInside(child: string, parent: string): boolean {
  const folder = pathKey(parent);
  return pathKey(child).startsWith(folder.endsWith(sep) ? folder : folder + sep);
}

/** Whether `child` is the folder `parent` or lies inside it. */
export function isSameOrInside(child: string, parent: string): boolean {
  return samePath(child, parent) || isInside(child, parent);
}

/**
 * Whether the volume holding `folder` ignores case in names: the folder (or its nearest
 * existing parent) spelled with every letter's case swapped is the same folder. A path with no
 * letters to swap falls back to the platform's default (Windows and macOS ignore case).
 */
export function ignoresCase(folder: string): boolean {
  let existing = resolve(folder);
  while (!existsSync(existing) && dirname(existing) !== existing) existing = dirname(existing);
  const real = realPath(existing);
  const swapped = [...real]
    .map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()))
    .join("");
  if (swapped === real) return IS_WINDOWS || process.platform === "darwin";
  return existsSync(swapped) && realpathSync.native(swapped) === real;
}
