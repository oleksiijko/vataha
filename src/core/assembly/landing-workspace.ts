import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync } from "node:fs";
import { lstat, readlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ProjectSettings } from "@shared/config";
import { CHECK_OUTPUT_TAIL_BYTES, SETUP_COMMAND_TIMEOUT_MS } from "@shared/limits";
import { copyMatchingFiles } from "../config/copy-files";
import { HttpError } from "../http/server";
import { runShellCommand } from "../platform/shell";
import { gitOk, headOf, removeWorktree, withoutRepoVariables } from "../workspaces/git";
import { ownCommitConfig, retryTransient, updateSubmodules } from "./git";

/** Hash raw bytes with git's blob header; filters, textconv and index flags cannot affect it. */
async function blobId(
  path: string,
  mode: string,
  algorithm: "sha1" | "sha256",
  fileMode: boolean,
): Promise<string> {
  const stat = await lstat(path);
  if (
    (mode === "120000" && !stat.isSymbolicLink()) ||
    (mode === "100644" && (!stat.isFile() || (fileMode && (stat.mode & 0o100) !== 0))) ||
    (mode === "100755" && (!stat.isFile() || (fileMode && (stat.mode & 0o100) === 0))) ||
    !["120000", "100644", "100755"].includes(mode)
  )
    throw new Error("The filesystem type does not match the candidate tree mode.");
  const hash = createHash(algorithm);
  if (stat.isSymbolicLink()) {
    const target = await readlink(path, { encoding: "buffer" });
    return hash.update(`blob ${target.length}\0`).update(target).digest("hex");
  }
  if (!stat.isFile()) throw new Error("The tracked path is not a file.");
  hash.update(`blob ${stat.size}\0`);
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** Every blob, including submodule contents, is checked without one git process per file. */
export async function verifyCandidateBytes(root: string, candidate: string): Promise<void> {
  if ((await headOf(root)) !== candidate)
    throw new HttpError(409, "The landing folder's commit changed during the check. Land again.");
  const format = (await gitOk(root, ["rev-parse", "--show-object-format"])).trim();
  if (format !== "sha1" && format !== "sha256")
    throw new HttpError(
      409,
      "The repository's object format cannot be checked. Review its git configuration.",
    );
  const entries = (await gitOk(root, ["ls-tree", "-r", "-z", candidate]))
    .split("\0")
    .filter(Boolean);
  const fileMode =
    (
      await gitOk(root, ["config", "--type=bool", "--default=true", "--get", "core.fileMode"])
    ).trim() === "true";
  const indexModes = new Map<string, string>();
  if (!fileMode) {
    // On filesystems without executable bits, Git preserves the mode in the index.
    for (const entry of (await gitOk(root, ["ls-files", "--stage", "-z"])).split("\0")) {
      if (!entry) continue;
      const match = /^(\d+) [a-f0-9]+ 0\t([\s\S]+)$/.exec(entry);
      if (!match?.[1] || !match[2])
        throw new HttpError(
          409,
          "The landing folder's index is unmerged or unreadable. Land again.",
        );
      indexModes.set(match[2], match[1]);
    }
  }
  // Bound open files and memory while still hashing large repositories concurrently.
  for (let offset = 0; offset < entries.length; offset += 8) {
    await Promise.all(
      entries.slice(offset, offset + 8).map(async (entry) => {
        const match = /^(\d+) (blob|commit) ([a-f0-9]+)\t([\s\S]+)$/.exec(entry);
        if (!match) throw new Error("Git returned an unreadable tree entry.");
        const [, mode, kind, oid, path] = match;
        if (!oid || !path) throw new Error("Git returned an incomplete tree entry.");
        const file = join(root, path);
        let actual: string;
        try {
          if (!fileMode && indexModes.get(path) !== mode)
            throw new Error("The index mode does not match the candidate tree mode.");
          if (kind === "commit" && mode === "160000") {
            if (!(await lstat(file)).isDirectory())
              throw new Error("The gitlink is not a directory.");
            await verifyCandidateBytes(file, oid);
            return;
          }
          actual = await blobId(file, mode ?? "", format, fileMode);
        } catch (error) {
          const failure = new HttpError(
            409,
            `The landing folder's tracked path ${path} has the wrong type or cannot be read. The check would not test what lands.`,
          );
          failure.cause = error;
          throw failure;
        }
        if (actual !== oid)
          throw new HttpError(
            409,
            `A git filter or command changes ${path} in the landing folder, so the check would not test what lands. Remove the filter or stop the command from changing tracked files, then land again.`,
          );
      }),
    );
  }
}

/** One disposable, detached check workspace per assembly. Agents never work here. */
export function landingWorkspaces(dataDir: string, noHooks: string) {
  return {
    async prepare(options: {
      assemblyId: string;
      repo: string;
      project: string;
      prefix: string;
      candidate: string;
      settings: ProjectSettings;
      signal: AbortSignal;
    }): Promise<{ root: string; cwd: string }> {
      const { assemblyId, repo, project, prefix, candidate, settings, signal } = options;
      const root = join(dataDir, "assembly-landings", assemblyId);
      const own = ownCommitConfig(noHooks);
      if (!existsSync(join(root, ".git"))) {
        mkdirSync(dirname(root), { recursive: true });
        await retryTransient(() =>
          gitOk(
            repo,
            [...own, "worktree", "add", "--detach", "--no-checkout", root, candidate],
            {},
            signal,
          ),
        );
      }
      // Never reset a branch a command may have checked out in this owned folder.
      await retryTransient(() =>
        gitOk(root, [...own, "checkout", "--detach", "--force", candidate], {}, signal),
      );
      await retryTransient(() => gitOk(root, [...own, "reset", "--hard", candidate], {}, signal));
      await retryTransient(() => gitOk(root, ["clean", "-ffdx"], {}, signal));
      await updateSubmodules(root);
      // Submodule worktrees are tracked gitlinks, so the parent clean does not enter them.
      // Inspect the index: a gitlink with missing .gitmodules must still fail cleanup.
      const hasSubmodules = (await gitOk(root, ["ls-files", "--stage", "-z"], {}, signal))
        .split("\0")
        .some((entry) => entry.startsWith("160000 "));
      if (hasSubmodules) {
        await gitOk(
          root,
          ["submodule", "foreach", "--recursive", "git", "clean", "-ffdx"],
          {},
          signal,
        );
      }
      await verifyCandidateBytes(root, candidate);
      const cwd = join(root, prefix);
      copyMatchingFiles(project, cwd, settings.copyFiles);
      if (settings.setupCommand !== null) {
        const outcome = await runShellCommand(settings.setupCommand, {
          cwd,
          env: withoutRepoVariables(),
          timeoutMs: SETUP_COMMAND_TIMEOUT_MS,
          tailBytes: CHECK_OUTPUT_TAIL_BYTES,
          signal,
        });
        if (outcome.exitCode !== 0 || outcome.aborted)
          throw new HttpError(
            409,
            `Landing setup did not finish successfully. Fix the setup command and land again.\n${outcome.outputTail}`,
          );
      }
      await verifyCandidateBytes(root, candidate);
      return { root, cwd };
    },
    async remove(assemblyId: string, repo: string): Promise<void> {
      const root = join(dataDir, "assembly-landings", assemblyId);
      await retryTransient(() => removeWorktree(repo, root, join(dataDir, "assembly-landings")));
    },
  };
}
