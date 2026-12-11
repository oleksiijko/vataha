// Each run builds a real repository and stops immediately after one durable write.
import { spyOn } from "bun:test";
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import * as database from "../db/db";
import { git as gitCommand, gitOk } from "../workspaces/git";
import { bunLine, commitAll, writeFiles } from "../workspaces/test-repo";
import * as git from "./git";
import * as stores from "./store";
import { harness } from "./testing";

const [output, target, kind] = z
  .tuple([
    z.string().min(1),
    z.coerce.number().int().nonnegative(),
    z.enum([
      "part",
      "base",
      "sql",
      "driver-sync",
      "driver-resolution",
      "symlink",
      "ignored-output",
      "queued-base",
    ]),
  ])
  .parse(process.argv.slice(2));
let enabled = false;
let armed = false;
const checkpoints: string[] = [];
function checkpoint(name: string): void {
  if (!armed) return;
  checkpoints.push(name);
  writeFileSync(join(output, "checkpoints.json"), JSON.stringify(checkpoints));
  if (checkpoints.length === target) process.exit(77);
}
const transaction = database.transaction;
spyOn(database, "transaction").mockImplementation(<T>(db: database.Db, fn: () => T): T => {
  const result = transaction(db, fn);
  if (!db.inTransaction) checkpoint("transaction committed");
  return result;
});
function observe<Args extends unknown[], Result>(
  db: database.Db,
  name: string,
  action: (...args: Args) => Result,
) {
  return (...args: Args): Result => {
    const result = action(...args);
    if (!db.inTransaction) checkpoint(name);
    return result;
  };
}
const assemblyStore = stores.assemblyStore;
spyOn(stores, "assemblyStore").mockImplementation((db) => {
  const store = assemblyStore(db);
  return {
    ...store,
    savePart: observe(db, "part saved", store.savePart),
    saveProgress: observe(db, "progress saved", store.saveProgress),
    saveBaseConsent: observe(db, "consent saved", store.saveBaseConsent),
    saveWorkspace: observe(db, "workspace saved", store.saveWorkspace),
    enqueue(...args) {
      const landing = store.enqueue(...args);
      if (enabled) {
        armed = true;
        if (!db.inTransaction) checkpoint("landing queued");
      }
      return landing;
    },
  };
});
const compareAndSwap = git.compareAndSwap;
spyOn(git, "compareAndSwap").mockImplementation(async (...args) => {
  const result = await compareAndSwap(...args);
  if (result) checkpoint("ref advanced");
  return result;
});
const mergeInto = git.mergeInto;
spyOn(git, "mergeInto").mockImplementation(async (...args) => {
  const result = await mergeInto(...args);
  checkpoint("merge completed");
  return result;
});
const detachAt = git.detachAt;
spyOn(git, "detachAt").mockImplementation(async (...args) => {
  await detachAt(...args);
  checkpoint("folder detached");
});
try {
  const h = await harness(null, [], { "audit.txt": "base\n" });
  const part = await h.part("Crash-tested API");
  const dependent = await h.newPart("Dependent screen", [part.id]);
  const guarded = kind !== "part" && kind !== "base";
  if (["sql", "driver-sync", "driver-resolution"].includes(kind)) {
    const owner = await h.part("Protected work");
    writeFiles(owner.worktreePath, {
      "api.ts": "-- name: ProtectedQuery :one\nSELECT 1;\n",
      "audit.txt": "PROTECTED_AUDIT\n",
    });
    await commitAll(owner.worktreePath, "Protected work");
    writeFiles(part.worktreePath, {
      "api.ts": "-- name: OurQuery :one\nSELECT 1;\n",
      "audit.txt": "OUR_AUDIT\n",
    });
    if (kind.startsWith("driver")) {
      const driver = join(h.dataDir, "driver.cjs");
      writeFileSync(driver, "process.exit(0);");
      await gitOk(h.repo, ["config", "merge.ours.driver", `"${process.execPath}" "${driver}"`]);
      writeFiles(part.worktreePath, { ".gitattributes": "api.ts merge=ours\n" });
    }
    await commitAll(part.worktreePath, "Conflicting work");
    await h.land(owner.id);
    if (kind !== "driver-sync") {
      const merge = await gitCommand(part.worktreePath, [
        "merge",
        "--no-edit",
        h.service.get(h.card.id).verifiedTip,
      ]);
      if (merge.exitCode !== 1) throw new Error("Expected a conflict");
      writeFiles(part.worktreePath, {
        "api.ts": "-- name: OurQuery :one\nSELECT 1;\n",
        "audit.txt": "OUR_AUDIT\nPROTECTED_AUDIT\n",
      });
      await commitAll(part.worktreePath, "Manual resolution");
    }
  }
  if (kind === "ignored-output") {
    h.db
      .query("UPDATE projects SET check_command=?2 WHERE id=?1")
      .run(
        h.project.id,
        bunLine(
          "const fs=require('fs'); const value=require(process.cwd()+'/payload'); if(value !== 'SAFE') process.exit(1); fs.writeFileSync('payload.js', 'module.exports = '+JSON.stringify(value))",
        ),
      );
    writeFiles(part.worktreePath, { ".gitignore": "payload.js\n", "payload.json": '"SAFE"\n' });
    await commitAll(part.worktreePath, "Safe payload");
    await h.land(part.id);
    writeFiles(part.worktreePath, { "payload.json": '"BROKEN"\n' });
  }
  if (kind === "symlink") {
    writeFiles(part.worktreePath, { SAFE: "BROKEN\n" });
    symlinkSync("SAFE", join(part.worktreePath, "payload.txt"));
  }
  writeFiles(part.worktreePath, { "new.ts": "checked part\n" });
  const head = await commitAll(part.worktreePath, "Part to land");
  if (kind === "base" || kind === "queued-base") {
    await h.land(part.id);
    writeFiles(h.repo, { "base.ts": "checked base\n" });
    await commitAll(h.repo, "Base to land");
    if (kind === "queued-base")
      await h.service.update(h.card.id, {
        expectedRevision: h.service.get(h.card.id).revision,
        paused: true,
      });
  }
  if (kind === "symlink") {
    const folder = join(h.dataDir, "assembly-landings", h.card.id);
    await gitOk(h.repo, ["worktree", "add", "--detach", "--no-checkout", folder, head]);
    const gitDir = (await gitOk(folder, ["rev-parse", "--absolute-git-dir"])).trim();
    const config = join(h.dataDir, "landing.config");
    await gitOk(h.repo, ["config", "--file", config, "core.symlinks", "false"]);
    await gitOk(h.repo, ["config", `includeIf.gitdir:${gitDir}.path`, config]);
  }
  const protectedTip = h.service.get(h.card.id).verifiedTip;
  const checked = join(h.dataDir, "checked-trees.jsonl");
  const script = join(h.dataDir, "check.cjs");
  writeFileSync(
    script,
    `const fs = require('node:fs'); const assert = require('node:assert/strict');
assert.equal(fs.readFileSync('new.ts', 'utf8'), 'checked part\\n');
${kind === "base" ? "assert.equal(fs.readFileSync('base.ts', 'utf8'), 'checked base\\n');" : ""}
fs.appendFileSync(${JSON.stringify(checked)}, fs.readFileSync('new.ts', 'utf8'));`,
  );
  if (kind !== "ignored-output")
    h.db
      .query("UPDATE projects SET check_command=?2 WHERE id=?1")
      .run(h.project.id, `"${process.execPath}" "${script}"`);
  writeFileSync(
    join(output, "fixture.json"),
    JSON.stringify({
      dataDir: h.dataDir,
      repo: h.repo,
      assemblyId: h.card.id,
      partId: part.id,
      dependentId: dependent.id,
      head,
      branch: h.card.branch,
      protectedTip,
      guarded,
    }),
  );
  enabled = true;
  if (kind !== "base" && kind !== "queued-base") await h.land(part.id);
  else {
    const assembly = h.service.get(h.card.id);
    await h.service.updateBase(h.card.id, {
      expectedRevision: assembly.revision,
      expectedTip: assembly.verifiedTip,
    });
    if (kind === "queued-base")
      await h.service.update(h.card.id, {
        expectedRevision: h.service.get(h.card.id).revision,
        paused: false,
        contract: "Changed after queuing",
      });
    await h.service.idle();
  }
  armed = false;
  if (guarded) {
    if (h.service.get(h.card.id).verifiedTip !== protectedTip || h.log()[0]?.status === "landed")
      throw new Error("Unsafe fixture advanced integration");
  } else if (h.log()[0]?.status !== "landed") throw new Error("Fixture did not land");
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
