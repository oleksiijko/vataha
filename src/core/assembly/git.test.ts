import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { git, gitOk, headOf } from "../workspaces/git";
import { commitAll, makeRepo, writeFiles } from "../workspaces/test-repo";
import {
  compareAndSwap,
  detachAt,
  inspectResolution,
  landingCommit,
  mergeInto,
  remergeDiff,
  retryTransient,
  treeOf,
} from "./git";
import { assemblyTestTimeout } from "./testing";

setDefaultTimeout(assemblyTestTimeout());

const repos: string[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true });
});

test("mechanical merges accept built-in merge attributes with CRLF rules and nested paths", async () => {
  const rules = [
    "merge=text",
    "merge=binary",
    "merge=union",
    "merge",
    "-merge",
    "!merge",
    "merge=unspecified",
    "merge=set",
    "merge=unset",
  ];
  const files = Object.fromEntries(
    rules.map((_, index) => [`nested dir/file ${index}.ts`, "base\n"]),
  );
  const repo = await makeRepo({
    ...files,
    ".gitattributes": rules
      .map((rule, index) => `"nested dir/file ${index}.ts" ${rule}\r\n`)
      .join(""),
  });
  repos.push(repo);
  // Effective info attributes also model rules inherited from Git for Windows' installation.
  writeFiles(repo, { ".git/info/attributes": "part.ts merge=text\r\n" });
  await gitOk(repo, ["switch", "-c", "part"]);
  writeFiles(repo, { "part.ts": "part\n" });
  await commitAll(repo, "Part");
  await gitOk(repo, ["switch", "main"]);
  writeFiles(repo, { "main.ts": "main\n" });
  const tip = await commitAll(repo, "Integration");
  await gitOk(repo, ["switch", "part"]);
  const outcome = await mergeInto(repo, tip, "Sync", join(repo, ".git/no-hooks"));
  expect(outcome.outcome).toBe("clean");
  const head = await headOf(repo);
  if (!head) throw new Error("Missing merge commit");
  await expect(remergeDiff(repo, head)).resolves.toBeString();
});

for (const integratedParent of [1, 2] as const)
  for (const markerSize of [7, 11])
    for (const keep of [true, false]) {
      test(`remerge parsing for parent ${integratedParent} with CRLF, diff3 and marker size ${markerSize} ${keep ? "keeps both sides" : "reports the dropped side"}`, async () => {
        const repo = await makeRepo({
          ".gitattributes": `*.txt text eol=crlf conflict-marker-size=${markerSize}\n`,
          "routes.txt": "start\nbase\nend\n",
        });
        repos.push(repo);
        await gitOk(repo, ["config", "merge.conflictStyle", "diff3"]);
        await gitOk(repo, ["switch", "-c", "part"]);
        writeFiles(repo, { "routes.txt": "start\r\nours\r\nend\r\n" });
        await commitAll(repo, "Part");
        await gitOk(repo, ["switch", "main"]);
        writeFiles(repo, { "routes.txt": "start\r\ntheirs\r\nend\r\n" });
        await commitAll(repo, "Integration");
        await gitOk(repo, ["switch", "part"]);
        expect((await git(repo, ["merge", "--no-edit", "main"])).exitCode).toBe(1);
        const remaining = integratedParent === 1 ? "theirs" : "ours";
        writeFiles(repo, {
          "routes.txt": keep
            ? "start\r\nours\r\ntheirs\r\nend\r\n"
            : `start\r\n${remaining}\r\nend\r\n`,
        });
        const resolution = await commitAll(repo, "Resolve");
        const diff = await remergeDiff(repo, resolution);
        expect(inspectResolution(diff.replaceAll("\n", "\r\n"), integratedParent)).toEqual({
          inspected: true,
          drops: keep
            ? []
            : [{ path: "routes.txt", lines: [integratedParent === 1 ? "ours" : "theirs"] }],
        });
      });
    }

test("EBUSY retries without converting permanent errors to success", async () => {
  let attempts = 0;
  expect(
    await retryTransient(
      async () => {
        if (++attempts < 3) throw new Error("EBUSY: resource busy");
        return "done";
      },
      3,
      1,
    ),
  ).toBe("done");
  expect(attempts).toBe(3);
  await expect(
    retryTransient(
      async () => {
        throw new Error("unrelated failure");
      },
      3,
      1,
    ),
  ).rejects.toThrow("unrelated failure");
});

test("mechanical merges, CAS and checkout skip hooks, signing and merge.ff restrictions (t9)", async () => {
  const repo = await makeRepo();
  repos.push(repo);
  await gitOk(repo, ["branch", "integration"]);
  await gitOk(repo, ["switch", "-c", "part"]);
  writeFiles(repo, { "part.ts": "part\n" });
  const part = await commitAll(repo, "Part");
  await gitOk(repo, ["switch", "main"]);
  writeFiles(repo, { "base.ts": "base\n" });
  const base = await commitAll(repo, "Base");
  const hooks = join(repo, ".git", "test-hooks");
  const marker = join(repo, ".git", "hook-ran");
  const noHooks = join(repo, ".git", "missing-hooks");
  const hook = `#!${process.execPath.replaceAll("\\", "/")}\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran'); process.exit(1);\n`;
  writeFiles(hooks, { "pre-merge-commit": hook });
  chmodSync(join(hooks, "pre-merge-commit"), 0o755);
  await gitOk(repo, ["config", "core.hooksPath", hooks]);
  expect((await git(repo, ["merge", "--no-edit", part])).exitCode).not.toBe(0);
  expect(existsSync(marker)).toBe(true);
  await gitOk(repo, ["-c", `core.hooksPath=${noHooks}`, "merge", "--abort"]);
  rmSync(marker);
  for (const name of ["reference-transaction", "post-checkout", "post-merge"]) {
    writeFiles(hooks, { [name]: hook });
    chmodSync(join(hooks, name), 0o755);
  }
  await gitOk(repo, ["config", "commit.gpgsign", "true"]);
  await gitOk(repo, ["config", "gpg.program", join(repo, "no-signing-program")]);
  await gitOk(repo, ["config", "merge.ff", "only"]);
  await gitOk(repo, ["config", "rerere.enabled", "true"]);
  const merged = await mergeInto(repo, part, "Mechanical merge", noHooks);
  expect(merged.outcome).toBe("clean");
  if (merged.outcome !== "clean") throw new Error("Merge was refused");
  expect(await gitOk(repo, ["cat-file", "-p", merged.head])).not.toContain("gpgsig");
  const old = (await gitOk(repo, ["rev-parse", "integration"])).trim();
  const landed = await landingCommit(
    repo,
    await treeOf(repo, merged.head),
    [old, merged.head],
    "Land",
    noHooks,
  );
  expect(await compareAndSwap(repo, "integration", landed, old, noHooks)).toBe(true);
  await detachAt(repo, landed, noHooks);
  expect(existsSync(marker)).toBe(false);
  expect(await headOf(repo)).toBe(landed);
  // --ff must also permit a fast-forward when the repository requests merge.ff=false.
  await gitOk(repo, ["config", "merge.ff", "false"]);
  await detachAt(repo, base, noHooks);
  expect(await mergeInto(repo, landed, "Fast-forward", noHooks)).toEqual({
    outcome: "clean",
    head: landed,
  });
});
