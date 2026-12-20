import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_ATTACHMENT_BYTES } from "@shared/composer-tools";
import { HttpError } from "../http/server";
import { isInside } from "../platform/paths";

/** Resolve both the candidate and roots, so symlinks cannot widen the task's file boundary. */
export function taskFile(roots: string[], input: string): string {
  try {
    if (!input || input.includes("\0")) throw new Error("Invalid path");
    const path = input.startsWith("file:") ? fileURLToPath(input) : input;
    const candidates = isAbsolute(path) ? [path] : roots.map((root) => resolve(root, path));
    for (const candidate of candidates) {
      let real: string;
      try {
        real = realpathSync.native(candidate);
      } catch {
        continue;
      }
      if (
        roots.some((root) => isInside(real, realpathSync.native(root))) &&
        statSync(real).isFile()
      )
        return real;
    }
  } catch {
    /* A malformed or unavailable file has the same public refusal as an outside path. */
  }
  throw new HttpError(404, "This file is unavailable or outside the task's folders.");
}

/** Only raster signatures are rendered inline; HTML and SVG remain downloads. */
export function imageMime(bytes: Uint8Array): string | null {
  const b = Buffer.from(bytes);
  if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(b.subarray(0, 6).toString())) return "image/gif";
  if (b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP")
    return "image/webp";
  return null;
}

/** Read a bounded, verified handle: replacing the pathname cannot redirect an open preview. */
export function taskFileBytes(
  roots: string[],
  input: string,
): { path: string; bytes: Buffer<ArrayBuffer> } {
  const path = taskFile(roots, input);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(fd);
    const current = statSync(taskFile(roots, input));
    if (!opened.isFile() || opened.dev !== current.dev || opened.ino !== current.ino)
      throw new HttpError(409, "This file changed while opening. Try again.");
    if (opened.size > MAX_ATTACHMENT_BYTES)
      throw new HttpError(413, "This file is too large to preview. Reveal it in its folder.");
    const buffer = Buffer.alloc(Math.min(opened.size + 1, MAX_ATTACHMENT_BYTES + 1));
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, length);
      if (count === 0) break;
      length += count;
    }
    if (length > opened.size)
      throw new HttpError(409, "This file changed while opening. Try again.");
    return { path, bytes: buffer.subarray(0, length) };
  } finally {
    closeSync(fd);
  }
}
