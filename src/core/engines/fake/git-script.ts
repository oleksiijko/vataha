import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fakeGitScriptSchema } from "@shared/fake-engine";
import { isInside } from "../../platform/paths";
import { git, gitOk, resolveCommit } from "../../workspaces/git";

/** Test-only work, reread each turn so a fixture can answer an actual landing failure. */
export async function runGitScript(
  cwd: string,
  path: string,
  signal: AbortSignal,
): Promise<string> {
  const script = fakeGitScriptSchema.parse(await Bun.file(path).json());
  const files = Object.entries(script.files).map(([name, text]) => {
    const target = resolve(cwd, name);
    if (isAbsolute(name) || name.split(/[\\/]/).includes(".git") || !isInside(target, cwd)) {
      throw new Error(`The scripted file must be inside the task worktree: ${name}`);
    }
    return { name, target, text };
  });
  if (files.length === 0) throw new Error("The git script needs at least one file.");

  if (script.mode === "resolve") {
    const tip = await resolveCommit(cwd, script.ref);
    if (!tip) throw new Error(`The scripted merge ref does not exist: ${script.ref}`);
    const merge = await git(cwd, ["merge", "--no-edit", "--no-gpg-sign", tip], {}, signal);
    const marker = await resolveCommit(cwd, "MERGE_HEAD");
    if (merge.exitCode === 0 || marker !== tip) {
      throw new Error(`Expected a scripted merge conflict: ${merge.stderr || merge.stdout}`);
    }
  }
  for (const file of files) {
    mkdirSync(dirname(file.target), { recursive: true });
    writeFileSync(file.target, file.text);
  }
  await gitOk(cwd, ["add", "--", ...files.map((file) => file.name)], {}, signal);
  if (script.mode === "commit") {
    const diff = await git(cwd, ["diff", "--cached", "--quiet"], {}, signal);
    if (diff.exitCode === 0) return "The scripted change is already committed.";
    if (diff.exitCode !== 1) throw new Error(`Could not read the scripted diff: ${diff.stderr}`);
  }
  await gitOk(cwd, ["commit", "--no-gpg-sign", "-m", script.message], {}, signal);
  return script.mode === "resolve"
    ? "Resolved the scripted conflict."
    : "Committed the scripted change.";
}
