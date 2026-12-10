import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join, sep } from "node:path";
import { makeTempDir } from "../testing";
import { ignoresCase, isInside, isSameOrInside, realPath, samePath } from "./paths";

const root = makeTempDir();
afterAll(() => rmSync(root, { recursive: true, force: true }));
const work = join(root, "Work");
mkdirSync(join(work, "App"), { recursive: true });
mkdirSync(join(root, "..Work"));
// Asked of the disk, not of the platform: the same tests hold on any volume.
const diskIgnoresCase = existsSync(join(root, "WORK"));

test("two spellings of one folder are the same where the file system ignores case", () => {
  expect(samePath(join(root, "work", "app"), join(work, "App"))).toBe(diskIgnoresCase);
  expect(samePath(join(work, "App", ".."), work)).toBe(true);
  expect(isInside(join(root, "WORK", "app"), work)).toBe(diskIgnoresCase);
  expect(isSameOrInside(join(root, "work"), work)).toBe(diskIgnoresCase);
});

test("ignoresCase asks the volume holding the folder", () => {
  expect(ignoresCase(work)).toBe(diskIgnoresCase);
  expect(ignoresCase(join(work, "App", "not-yet"))).toBe(diskIgnoresCase);
});

test("ignoresCase answers for a path that is gone, never throws", () => {
  const gone = join(work, "deleted-later");
  mkdirSync(join(gone, "deep"), { recursive: true });
  rmSync(gone, { recursive: true, force: true });
  // The nearest folder that still exists answers for the missing parts.
  expect(ignoresCase(join(gone, "deep", "file.ts"))).toBe(diskIgnoresCase);
  expect(() => ignoresCase("relative/path")).toThrow("Expected an absolute path");
});

test.if(process.platform === "win32")(
  "ignoresCase uses the platform's default when nothing of the path exists",
  () => {
    const letter = [..."ZYXWVUTSRQPONMLKJIHGFE"].find((l) => !existsSync(`${l}:\\`));
    if (!letter) throw new Error("Every drive letter is in use");
    expect(ignoresCase(`${letter}:\\no\\such\\folder`)).toBe(true);
  },
);

test("inside means below the folder, not beside it with the same prefix", () => {
  expect(isInside(join(work, "App"), work)).toBe(true);
  expect(isInside(work, work)).toBe(false);
  expect(isSameOrInside(work, work)).toBe(true);
  expect(isInside(join(root, "Work-2"), work)).toBe(false);
  expect(isInside(join(root, "..Work"), root)).toBe(true);
  expect(isInside(root, work)).toBe(false);
});

test("a path that does not exist yet compares by its existing part", () => {
  const missing = join(work, "App", "not-yet", "deeper");
  expect(isInside(missing, work)).toBe(true);
  expect(realPath(missing)).toBe(join(realPath(work), "App", "not-yet", "deeper"));
});

test("a symlinked folder is the folder it points to", () => {
  const link = join(root, "link");
  // Windows makes a junction for a folder; that needs no privilege.
  symlinkSync(work, link, "junction");
  expect(samePath(link, work)).toBe(true);
  expect(isInside(join(link, "App"), work)).toBe(true);
});

test("a folder is not inside itself, the root included", () => {
  const top = realPath(root).slice(0, realPath(root).indexOf(sep) + 1);
  expect(isInside(top, top)).toBe(false);
  expect(isSameOrInside(top, top)).toBe(true);
  expect(isInside(root, top)).toBe(true);
});

test("an empty or relative path is a caller's bug, not the core's working folder", () => {
  expect(() => realPath("")).toThrow("Expected an absolute path");
  expect(() => samePath("rel/x", root)).toThrow("Expected an absolute path");
  expect(() => isInside("", root)).toThrow("Expected an absolute path");
});

test("`..` after a symlink leaves the folder it points to, as the system does", () => {
  const target = join(root, "deep", "b", "c");
  mkdirSync(target, { recursive: true });
  mkdirSync(join(root, "elsewhere"));
  symlinkSync(target, join(root, "elsewhere", "link"), "junction");
  const viaLink = `${join(root, "elsewhere", "link")}${sep}..`;
  expect(samePath(viaLink, join(root, "deep", "b"))).toBe(true);
  expect(samePath(viaLink, join(root, "elsewhere"))).toBe(false);
});

test("a missing tail is one folder however it is spelled where the volume ignores case", () => {
  expect(samePath(join(work, "New"), join(root, "WORK", "new"))).toBe(diskIgnoresCase);
  expect(isInside(join(work, "New", "x"), join(work, "new"))).toBe(diskIgnoresCase);
  // Where case matters, the written case is kept for showing the path.
  expect(realPath(join(work, "New"))).toEndWith(`${sep}New`);
});
