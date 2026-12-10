import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeTempDir } from "../testing";
import {
  changedPaths,
  deleteOwnBranch,
  ensureWorktree,
  git,
  gitOk,
  listBranches,
  removeWorktree,
  repoOf,
  resolveCommit,
  taskChangedPaths,
  workspaceChanges,
} from "./git";
import { commitAll, makeRepo, writeFiles } from "./test-repo";

const cleanup: string[] = [];
const temp = (prefix?: string) => {
  const dir = makeTempDir(prefix);
  cleanup.push(dir);
  return dir;
};
const repo = async (files?: Record<string, string>) => {
  const dir = await makeRepo(files);
  cleanup.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of cleanup) rmSync(dir, { recursive: true, force: true });
});

const head = async (dir: string) => (await gitOk(dir, ["symbolic-ref", "--short", "HEAD"])).trim();

describe("repoOf and resolveCommit", () => {
  test("finds the repository root and the folder's place in it", async () => {
    const dir = await repo({ "app/index.ts": "x\n" });
    const root = realpathSync(dir);
    expect(await repoOf(dir)).toEqual({ root, prefix: "" });
    expect(await repoOf(join(dir, "app"))).toEqual({ root, prefix: "app/" });
    expect(await repoOf(temp())).toBeNull();
  });

  test("resolves refs to a commit and refuses what is not one", async () => {
    const dir = await repo();
    const sha = (await gitOk(dir, ["rev-parse", "HEAD"])).trim();
    expect(await resolveCommit(dir, "HEAD")).toBe(sha);
    expect(await resolveCommit(dir, "main")).toBe(sha);
    expect(await resolveCommit(dir, sha.slice(0, 8))).toBe(sha);
    expect(await resolveCommit(dir, "no-such-branch")).toBeNull();
    expect(await resolveCommit(dir, "--help")).toBeNull();
  });
});

describe("worktrees", () => {
  test("creates a worktree on a new branch from the pinned commit", async () => {
    const dir = await repo();
    const base = (await gitOk(dir, ["rev-parse", "HEAD"])).trim();
    writeFiles(dir, { "later.txt": "after the base\n" });
    await commitAll(dir, "moves main on");
    const owned = temp();
    const path = join(owned, "t1");

    expect(await ensureWorktree(dir, path, "vataha/fix-abc123", base)).toBe(true);
    expect(await head(path)).toBe("vataha/fix-abc123");
    expect((await gitOk(path, ["rev-parse", "HEAD"])).trim()).toBe(base);
    expect(existsSync(join(path, "later.txt"))).toBe(false);
    // The source checkout is untouched.
    expect(await head(dir)).toBe("main");
  });

  test("reuses a worktree as it is, even on another branch, and never checks anything out", async () => {
    const dir = await repo();
    const base = (await gitOk(dir, ["rev-parse", "HEAD"])).trim();
    const path = join(temp(), "t1");
    await ensureWorktree(dir, path, "vataha/a-111111", base);
    await gitOk(path, ["checkout", "-q", "-b", "agent-made"]);
    writeFiles(path, { "dirty.txt": "uncommitted\n" });

    expect(await ensureWorktree(dir, path, "vataha/a-111111", base)).toBe(false);
    expect(await head(path)).toBe("agent-made");
    expect(existsSync(join(path, "dirty.txt"))).toBe(true);
  });

  test("knows its worktree under a path git spells another way", async () => {
    const dir = await repo();
    const base = (await gitOk(dir, ["rev-parse", "HEAD"])).trim();
    // The temp folder as the system names it: /var/… on macOS (git says /private/var/…),
    // C:\Users\RUNNER~1\… on the Windows runners (git says C:\Users\runneradmin\…).
    const raw = mkdtempSync(join(tmpdir(), "vataha-raw-"));
    cleanup.push(raw);
    const path = join(raw, "t1");
    expect(await ensureWorktree(dir, path, "vataha/a-333333", base)).toBe(true);
    expect(await ensureWorktree(dir, path, "vataha/a-333333", base)).toBe(false);
    rmSync(path, { recursive: true, force: true });
    expect(await ensureWorktree(dir, path, "vataha/a-333333", base)).toBe(true);
    await removeWorktree(dir, path, raw);
    expect(existsSync(path)).toBe(false);
  });

  test("recreates a worktree deleted by hand on its existing branch", async () => {
    const dir = await repo();
    const base = (await gitOk(dir, ["rev-parse", "HEAD"])).trim();
    const path = join(temp(), "t1");
    await ensureWorktree(dir, path, "vataha/a-222222", base);
    writeFiles(path, { "work.txt": "done\n" });
    const work = await commitAll(path, "work");
    rmSync(path, { recursive: true, force: true });

    expect(await ensureWorktree(dir, path, "vataha/a-222222", base)).toBe(true);
    expect((await gitOk(path, ["rev-parse", "HEAD"])).trim()).toBe(work);
  });

  test("refuses a folder that exists but is not its worktree", async () => {
    const dir = await repo();
    const base = (await gitOk(dir, ["rev-parse", "HEAD"])).trim();
    const path = join(temp(), "t1");
    mkdirSync(path);
    writeFileSync(join(path, "mine.txt"), "keep me\n");
    await expect(ensureWorktree(dir, path, "vataha/a-333333", base)).rejects.toThrow(
      "not a worktree",
    );
    expect(existsSync(join(path, "mine.txt"))).toBe(true);
  });

  test("removes only folders under the owned root", async () => {
    const dir = await repo();
    const base = (await gitOk(dir, ["rev-parse", "HEAD"])).trim();
    const owned = temp();
    const path = join(owned, "t1");
    await ensureWorktree(dir, path, "vataha/a-444444", base);

    await expect(removeWorktree(dir, dir, owned)).rejects.toThrow("not a Vataha worktree");
    await expect(removeWorktree(dir, owned, owned)).rejects.toThrow("not a Vataha worktree");
    expect(existsSync(join(dir, "README.md"))).toBe(true);

    writeFiles(path, { "dirty.txt": "x\n" });
    await removeWorktree(dir, path, owned);
    expect(existsSync(path)).toBe(false);
    expect((await gitOk(dir, ["worktree", "list"])).includes(path)).toBe(false);
  });

  test("removes the folder when the repository is gone", async () => {
    const dir = await repo();
    const base = (await gitOk(dir, ["rev-parse", "HEAD"])).trim();
    const owned = temp();
    const path = join(owned, "t1");
    await ensureWorktree(dir, path, "vataha/a-555555", base);
    renameSync(dir, `${dir}-moved`);
    cleanup.push(`${dir}-moved`);
    await removeWorktree(null, path, owned);
    expect(existsSync(path)).toBe(false);
  });
});

describe("deleteOwnBranch", () => {
  test("deletes a Vataha branch nobody uses", async () => {
    const dir = await repo();
    await gitOk(dir, ["branch", "vataha/done-666666"]);
    expect(await deleteOwnBranch(dir, "vataha/done-666666", false)).toBeNull();
    expect((await listBranches(dir)).branches).toEqual(["main"]);
    // Already gone is fine.
    expect(await deleteOwnBranch(dir, "vataha/done-666666", false)).toBeNull();
  });

  test("keeps branches it did not create, shared ones, defaults and checked-out ones", async () => {
    const dir = await repo();
    await gitOk(dir, ["branch", "feature"]);
    await gitOk(dir, ["branch", "vataha/shared-777777"]);
    expect(await deleteOwnBranch(dir, "feature", false)).toContain("did not create");
    expect(await deleteOwnBranch(dir, "vataha/shared-777777", true)).toContain("another task");

    await gitOk(dir, ["config", "init.defaultBranch", "vataha/trunk"]);
    await gitOk(dir, ["branch", "vataha/trunk"]);
    expect(await deleteOwnBranch(dir, "vataha/trunk", false)).toContain("default branch");

    const base = (await gitOk(dir, ["rev-parse", "HEAD"])).trim();
    const path = join(temp(), "t1");
    await ensureWorktree(dir, path, "vataha/live-888888", base);
    expect(await deleteOwnBranch(dir, "vataha/live-888888", false)).toContain("checked out");

    expect((await listBranches(dir)).branches.sort()).toEqual([
      "feature",
      "main",
      "vataha/live-888888",
      "vataha/shared-777777",
      "vataha/trunk",
    ]);
  });

  test("never deletes main, even when it looks like ours", async () => {
    const dir = await repo();
    expect(await deleteOwnBranch(dir, "main", false)).not.toBeNull();
    expect((await listBranches(dir)).current).toBe("main");
  });
});

describe("workspaceChanges", () => {
  test("lists committed, unstaged, untracked, deleted, renamed and binary changes", async () => {
    const dir = await repo({
      "keep.txt": "one\ntwo\nthree\n",
      "gone.txt": "bye\n",
      "old-name.txt": "a file long enough to be recognised as the same file after a rename\n",
      ".gitignore": "ignored.log\n",
    });
    const base = (await gitOk(dir, ["rev-parse", "HEAD"])).trim();
    const path = join(temp(), "t1");
    await ensureWorktree(dir, path, "vataha/c-999999", base);

    writeFiles(path, { "committed.txt": "in a commit\n" });
    await commitAll(path, "agent commit");
    writeFiles(path, {
      "keep.txt": "one\n2\nthree\nfour\n",
      "new/untracked.txt": "fresh\n",
      "ignored.log": "noise\n",
      "image.bin": new Uint8Array([0, 1, 2, 0, 255, 0]),
    });
    rmSync(join(path, "gone.txt"));
    renameSync(join(path, "old-name.txt"), join(path, "new-name.txt"));

    const changes = await workspaceChanges(path, base);
    const byPath = Object.fromEntries(changes.files.map((f) => [f.path, f]));
    expect(Object.keys(byPath).sort()).toEqual([
      "committed.txt",
      "gone.txt",
      "image.bin",
      "keep.txt",
      "new-name.txt",
      "new/untracked.txt",
    ]);
    expect(byPath["committed.txt"]).toMatchObject({ status: "added", added: 1, removed: 0 });
    expect(byPath["keep.txt"]).toMatchObject({ status: "modified", added: 2, removed: 1 });
    expect(byPath["gone.txt"]).toMatchObject({ status: "deleted", added: 0, removed: 1 });
    expect(byPath["new/untracked.txt"]).toMatchObject({ status: "added", oldPath: null });
    expect(byPath["new-name.txt"]).toMatchObject({
      status: "renamed",
      oldPath: "old-name.txt",
      added: 0,
      removed: 0,
    });
    expect(byPath["image.bin"]).toMatchObject({ status: "added", binary: true });
    expect(changes.diff).toContain("+++ b/new/untracked.txt");
    expect(changes.diff).toContain("+fresh");
    expect(changes.diff).not.toContain("ignored.log");

    // The agent's own index is untouched: untracked files stay untracked.
    const status = (await git(path, ["status", "--porcelain"])).stdout;
    expect(status).toContain("?? new/");
  });

  test("an unchanged worktree has nothing to show", async () => {
    const dir = await repo();
    const base = (await gitOk(dir, ["rev-parse", "HEAD"])).trim();
    const path = join(temp(), "t1");
    await ensureWorktree(dir, path, "vataha/n-000000", base);
    expect(await workspaceChanges(path, base)).toEqual({ files: [], diff: "" });
  });
});

describe("changedPaths", () => {
  test("names every changed file, both sides of a rename, untracked included", async () => {
    const dir = await repo({
      "a.txt": "a\n",
      "b.txt": "b\n",
      "old.txt": "a file long enough to be recognised as the same file after a rename\n",
    });
    const base = (await gitOk(dir, ["rev-parse", "HEAD"])).trim();
    const path = join(temp(), "t1");
    await ensureWorktree(dir, path, "vataha/p-121212", base);
    writeFiles(path, { "a.txt": "changed\n", "z/new.txt": "new\n" });
    renameSync(join(path, "old.txt"), join(path, "moved.txt"));

    const expected = ["a.txt", "moved.txt", "old.txt", "z/new.txt"];
    expect(await changedPaths(path, base)).toEqual(expected);
    expect(
      await taskChangedPaths({ isolation: "worktree", baseSha: base, worktreePath: path }),
    ).toEqual(expected);
  });

  test("a task with nothing to compare changed nothing", async () => {
    const dir = await repo();
    const base = (await gitOk(dir, ["rev-parse", "HEAD"])).trim();
    expect(
      await taskChangedPaths({ isolation: "none", baseSha: null, worktreePath: null }),
    ).toEqual([]);
    const missing = { isolation: "worktree" as const, baseSha: base, worktreePath: join(dir, "x") };
    expect(await taskChangedPaths(missing)).toEqual([]);
  });
});
