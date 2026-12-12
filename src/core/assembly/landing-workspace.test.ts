import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { defaultSettings } from "../config/project-file";
import { gitOk, headOf } from "../workspaces/git";
import { bunLine, commitAll, makeRepo, writeFiles } from "../workspaces/test-repo";
import { landingWorkspaces, verifyCandidateBytes } from "./landing-workspace";
import { assemblyTestTimeout, cleanups, harness } from "./testing";

setDefaultTimeout(assemblyTestTimeout());

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test("landing-only core.symlinks=false cannot certify a regular file as a symlink", async () => {
  const h = await harness(
    bunLine("if (require('fs').readFileSync('payload.txt', 'utf8') !== 'SAFE') process.exit(1)"),
  );
  const p = await h.part("Symlink payload");
  writeFiles(p.worktreePath, { SAFE: "BROKEN\n" });
  symlinkSync("SAFE", join(p.worktreePath, "payload.txt"));
  const candidate = await commitAll(p.worktreePath, "Symlink payload");
  const folder = join(h.dataDir, "assembly-landings", h.card.id);
  await gitOk(h.repo, ["worktree", "add", "--detach", "--no-checkout", folder, candidate]);
  const gitDir = (await gitOk(folder, ["rev-parse", "--absolute-git-dir"])).trim();
  const config = join(h.dataDir, "landing.config");
  await gitOk(h.repo, ["config", "--file", config, "core.symlinks", "false"]);
  await gitOk(h.repo, ["config", `includeIf.gitdir:${gitDir}.path`, config]);
  const before = h.service.get(h.card.id).verifiedTip;
  await h.land(p.id);
  expect(h.service.get(h.card.id).verifiedTip).toBe(before);
  expect(h.log()[0]?.status).toBe("refused");
  expect(h.log()[0]?.detail).toContain("payload.txt");
});

test("candidate verification rejects changed executable modes", async () => {
  const h = await harness();
  const candidate = await headOf(h.repo);
  if (!candidate) throw new Error("Missing candidate");
  // A staged mode change is meaningful even when chmod has no effect (Windows).
  await gitOk(h.repo, ["config", "core.fileMode", "false"]);
  await gitOk(h.repo, ["update-index", "--chmod=+x", "api.ts"]);
  await expect(verifyCandidateBytes(h.repo, candidate)).rejects.toThrow("api.ts");
});

test("candidate verification uses index modes when the filesystem has no executable bit", async () => {
  const h = await harness();
  await gitOk(h.repo, ["config", "core.fileMode", "false"]);
  await gitOk(h.repo, ["update-index", "--chmod=+x", "api.ts"]);
  const candidate = await commitAll(h.repo, "Executable in the index");
  chmodSync(join(h.repo, "api.ts"), 0o644);
  await expect(verifyCandidateBytes(h.repo, candidate)).resolves.toBeUndefined();
  await gitOk(h.repo, ["update-index", "--chmod=-x", "api.ts"]);
  await expect(verifyCandidateBytes(h.repo, candidate)).rejects.toThrow("api.ts");
});

test.skipIf(process.platform === "win32")(
  "candidate verification still checks executable bits on capable filesystems",
  async () => {
    const h = await harness();
    await gitOk(h.repo, ["config", "core.fileMode", "true"]);
    const candidate = await headOf(h.repo);
    if (!candidate) throw new Error("Missing candidate");
    chmodSync(join(h.repo, "api.ts"), 0o755);
    await expect(verifyCandidateBytes(h.repo, candidate)).rejects.toThrow("api.ts");
  },
);

test("every preparation removes ignored outputs and nested repositories before approved setup", async () => {
  const h = await harness();
  const workspaces = landingWorkspaces(h.dataDir, join(h.dataDir, "no-hooks"));
  writeFiles(h.repo, { ".gitignore": "payload.js\nnode_modules/\n" });
  const candidate = await commitAll(h.repo, "Ignored check outputs");
  const options = {
    assemblyId: h.card.id,
    repo: h.repo,
    project: h.repo,
    prefix: "",
    candidate,
    settings: {
      ...defaultSettings(h.project),
      setupCommand: bunLine(
        "const fs=require('fs'); if(fs.existsSync('payload.js') || fs.existsSync('nested')) process.exit(1); fs.mkdirSync('node_modules',{recursive:true}); fs.writeFileSync('node_modules/ready','fresh')",
      ),
    },
    signal: new AbortController().signal,
  };
  const { root } = await workspaces.prepare(options);
  writeFiles(root, { "payload.js": "STALE_PASS", "nested/old": "STALE_PASS" });
  await gitOk(join(root, "nested"), ["init", "-q"]);
  rmSync(join(root, "node_modules/ready"));
  await workspaces.prepare(options);
  expect(existsSync(join(root, "payload.js"))).toBe(false);
  expect(existsSync(join(root, "nested"))).toBe(false);
  expect(existsSync(join(root, "node_modules/ready"))).toBe(true);
});

test("a gitlink without submodule metadata cannot bypass landing cleanup", async () => {
  const h = await harness();
  const library = await makeRepo({ "version.txt": "one\n" });
  cleanups.push(async () => rmSync(library, { recursive: true, force: true }));
  await gitOk(library, ["worktree", "add", "--detach", join(h.repo, "lib"), "HEAD"]);
  const candidate = await commitAll(h.repo, "Gitlink without .gitmodules");
  const root = join(h.dataDir, "assembly-landings", h.card.id);
  await gitOk(h.repo, ["worktree", "add", "--detach", root, candidate]);
  await gitOk(library, ["worktree", "add", "--detach", join(root, "lib"), "HEAD"]);
  writeFiles(join(root, "lib"), { "stale-output.txt": "old check output\n" });
  const workspaces = landingWorkspaces(h.dataDir, join(h.dataDir, "no-hooks"));
  await expect(
    workspaces.prepare({
      assemblyId: h.card.id,
      repo: h.repo,
      project: h.repo,
      prefix: "",
      candidate,
      settings: defaultSettings(h.project),
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow(".gitmodules");
});

test("ignored JavaScript from an earlier check cannot mask broken tracked JSON", async () => {
  const h = await harness(
    bunLine(
      "const fs=require('fs'); const value=require(process.cwd()+'/payload'); if(value !== 'SAFE') process.exit(1); fs.writeFileSync('payload.js', 'module.exports = '+JSON.stringify(value))",
    ),
  );
  const p = await h.part("Output shadow");
  writeFiles(p.worktreePath, { ".gitignore": "payload.js\n", "payload.json": '"SAFE"\n' });
  await commitAll(p.worktreePath, "Safe input");
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("landed");
  const before = h.service.get(h.card.id).verifiedTip;
  writeFiles(p.worktreePath, { "payload.json": '"BROKEN"\n' });
  await commitAll(p.worktreePath, "Broken input");
  await h.land(p.id);
  expect(h.service.get(h.card.id).verifiedTip).toBe(before);
  expect(h.log()[0]?.status).toBe("checks_failed");
});
