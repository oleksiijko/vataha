import { afterEach, expect, test } from "bun:test";
import { mkdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import {
  AT_TOKEN_MAX_LEN,
  expandAtTokens,
  findActiveAtQuery,
  findAtTokens,
  formatAtToken,
} from "@shared/at-refs";
import { makeTempDir } from "../testing";
import { gitOk } from "./git";
import {
  expandReferences,
  formatResolvedReference,
  listReferenceFiles,
  resolveReference,
} from "./references";
import { makeRepo } from "./test-repo";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp() {
  const dir = realpathSync(makeTempDir("vataha-refs-"));
  dirs.push(dir);
  return dir;
}

test("token boundaries, punctuation, CRLF, quoted spaces and oversized runs", () => {
  const text = 'user@host (@no) @src/a.ts.,;:!?) ] @src/\r\n@"docs/my file.md". @last';
  const tokens = findAtTokens(text);
  expect(tokens.map((token) => token.path)).toEqual([
    "src/a.ts",
    "src/",
    "docs/my file.md",
    "last",
  ]);
  for (const token of tokens) expect(text.slice(token.start, token.end)).toBe(token.raw);
  expect(findAtTokens(`@${"a".repeat(AT_TOKEN_MAX_LEN + 1)}`)).toEqual([]);
  expect(findAtTokens('@a"b, @a.ts"').map((token) => token.path)).toEqual(['a"b', "a.ts"]);
  expect(findAtTokens('@"open\nquote" @ok').map((token) => token.path)).toEqual(["ok"]);
  for (const path of ["a.ts", "my file.md", "src/", "file.", " file "])
    expect(findAtTokens(formatAtToken(path))[0]?.path).toBe(path);
  expect(findActiveAtQuery('See @"my folder/', 16)?.query).toBe("my folder/");
  expect(findActiveAtQuery("user@host", 9)).toBeNull();
  expect(findActiveAtQuery("@src/ ", 6)).toBeNull();
  expect(expandAtTokens("@missing, @ok!", (path) => (path === "ok" ? "/root/ok" : null))).toBe(
    "@missing, /root/ok!",
  );
});

test("only existing contained paths expand, directories retain their marker, raw text survives", () => {
  const root = temp();
  mkdirSync(join(root, "my folder"));
  writeFileSync(join(root, "my folder", "a.ts"), "hello");
  const raw = 'Read @"my folder/a.ts", then @"my folder" and @missing.';
  expect(expandReferences(root, raw)).toBe(
    `Read "${join(root, "my folder", "a.ts")}", then "${join(root, "my folder")}${sep}" and @missing.`,
  );
  expect(raw).toContain('@"my folder/a.ts"');
  expect(resolveReference(root, "my folder/a.ts/")).toBeNull();
  for (const unsafe of [
    "../escape",
    "a/../escape",
    "/tmp/file",
    "C:/file",
    "C:\\file",
    "\\\\server\\file",
    "a\0b",
    "./a",
    "a\nb",
    ".",
  ])
    expect(resolveReference(root, unsafe)).toBeNull();
  const outside = temp();
  writeFileSync(join(outside, "secret"), "private");
  symlinkSync(outside, join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  expect(resolveReference(root, "escape/secret")).toBeNull();
  expect(expandReferences(root, "@escape/secret")).toBe("@escape/secret");
});

test("resolved Windows paths use literal quotes without escaping backslashes", () => {
  for (const absolute of [
    "C:\\Users\\Builder\\my folder\\a.ts",
    "C:\\Users\\Builder\\my folder\\",
    "\\\\server\\shared folder\\a.ts",
  ]) {
    expect(formatResolvedReference(absolute)).toBe(`"${absolute}"`);
    expect(expandAtTokens('Read @"my folder/a.ts".', () => formatResolvedReference(absolute))).toBe(
      `Read "${absolute}".`,
    );
  }
  expect(formatResolvedReference("C:\\repo\\a.ts")).toBe("C:\\repo\\a.ts");
});

test("resolved POSIX paths containing a quote leave the original token intact", () => {
  for (const absolute of ['/repo/with"quote/a.ts', '/repo/with "quote/a.ts']) {
    expect(formatResolvedReference(absolute)).toBeNull();
    const text = 'Read @"my folder/a.ts", then @a.ts.';
    expect(expandAtTokens(text, () => formatResolvedReference(absolute))).toBe(text);
  }
});

test.skipIf(process.platform === "win32")(
  "a quote in the real session root refuses expansion",
  () => {
    const root = join(temp(), 'with "quote');
    mkdirSync(root);
    writeFileSync(join(root, "a.ts"), "hello");
    expect(expandReferences(root, "Read @a.ts.")).toBe("Read @a.ts.");
  },
);

test("the base listing stays pinned and the live listing includes new files but no deletions or escapes", async () => {
  const root = await makeRepo({ "src/a.ts": "a", "deleted.ts": "gone", ".gitignore": "ignored\n" });
  dirs.push(root);
  const ref = (await gitOk(root, ["rev-parse", "HEAD"])).trim();
  unlinkSync(join(root, "deleted.ts"));
  writeFileSync(join(root, "new.ts"), "new");
  writeFileSync(join(root, "ignored"), "ignored");
  const base = await listReferenceFiles({ dir: root, ref });
  expect(base.paths).toContain("deleted.ts");
  expect(base.paths).not.toContain("new.ts");
  expect(base.paths).toContain("src/");
  const live = await listReferenceFiles({ dir: root, ref: null });
  expect(live.paths).toContain("new.ts");
  expect(live.paths).not.toContain("deleted.ts");
  expect(live.paths).not.toContain("ignored");
  expect(resolveReference(root, "ignored")).not.toBeNull();
});
