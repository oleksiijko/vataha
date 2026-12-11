// Each run builds a real repository and stops immediately after one durable write.
import { spyOn } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import * as database from "../db/db";
import { commitAll, writeFiles } from "../workspaces/test-repo";
import * as git from "./git";
import * as stores from "./store";
import { harness } from "./testing";

const [output, target, kind] = z
  .tuple([z.string().min(1), z.coerce.number().int().nonnegative(), z.enum(["part", "base"])])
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
  const h = await harness();
  const part = await h.part("Crash-tested API");
  const dependent = await h.newPart("Dependent screen", [part.id]);
  writeFiles(part.worktreePath, { "new.ts": "checked part\n" });
  const head = await commitAll(part.worktreePath, "Part to land");
  if (kind === "base") {
    await h.land(part.id);
    writeFiles(h.repo, { "base.ts": "checked base\n" });
    await commitAll(h.repo, "Base to land");
  }
  const checked = join(h.dataDir, "checked-trees.jsonl");
  const script = join(h.dataDir, "check.cjs");
  writeFileSync(
    script,
    `const fs = require('node:fs'); const assert = require('node:assert/strict');
assert.equal(fs.readFileSync('new.ts', 'utf8'), 'checked part\\n');
${kind === "base" ? "assert.equal(fs.readFileSync('base.ts', 'utf8'), 'checked base\\n');" : ""}
fs.appendFileSync(${JSON.stringify(checked)}, fs.readFileSync('new.ts', 'utf8'));`,
  );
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
    }),
  );
  enabled = true;
  if (kind === "part") await h.land(part.id);
  else {
    const assembly = h.service.get(h.card.id);
    await h.service.updateBase(h.card.id, {
      expectedRevision: assembly.revision,
      expectedTip: assembly.verifiedTip,
    });
    await h.service.idle();
  }
  armed = false;
  if (h.log()[0]?.status !== "landed") throw new Error("Fixture did not land");
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
