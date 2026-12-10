// Test fixtures: throwaway git repositories (always under the system temp folder) and
// command lines that run on every platform.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { makeTempDir } from "../testing";
import { gitOk } from "./git";

/** Writes files relative to `dir`, creating folders as needed. */
export function writeFiles(dir: string, files: Record<string, string | Uint8Array>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

/** Commits everything in `dir` and returns the new commit's sha. */
export async function commitAll(dir: string, message: string): Promise<string> {
  await gitOk(dir, ["add", "--all"]);
  await gitOk(dir, ["commit", "-q", "--allow-empty", "-m", message]);
  return (await gitOk(dir, ["rev-parse", "HEAD"])).trim();
}

/**
 * A new repository on `main` with one commit. Its own config pins the identity and turns
 * hooks and signing off, so the developer's global git config cannot change a test.
 */
export async function makeRepo(
  files: Record<string, string> = { "README.md": "hello\n" },
): Promise<string> {
  const dir = makeTempDir("vataha-repo-");
  await gitOk(dir, ["init", "-q", "-b", "main"]);
  for (const [key, value] of [
    ["user.name", "Vataha Test"],
    ["user.email", "test@example.invalid"],
    ["commit.gpgsign", "false"],
    // A folder that does not exist: no hooks, on every platform.
    ["core.hooksPath", join(dir, ".git", "no-hooks")],
  ] as const) {
    await gitOk(dir, ["config", key, value]);
  }
  writeFiles(dir, files);
  await commitAll(dir, "initial");
  return dir;
}

/**
 * A command line that runs `script` with this Bun, the same under `sh -c` and `cmd.exe /c`,
 * so tests need no POSIX tools. The script must not contain `"`, `$`, `%`, backticks or
 * backslashes.
 */
export const bunLine = (script: string) => `"${process.execPath}" -e "${script}"`;
