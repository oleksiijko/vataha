import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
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
