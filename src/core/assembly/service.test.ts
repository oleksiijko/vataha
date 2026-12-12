import { afterEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Assembly, Landing, TaskGit } from "@shared/contracts";
import { OVERLAP_MAX_TASKS } from "@shared/limits";
import { overlapMetric } from "../advisor/metrics";
import { getTask, getTaskSession } from "../db/rows";
import { git as gitCommand, gitOk, headOf } from "../workspaces/git";
import { bunLine, commitAll, makeRepo, writeFiles } from "../workspaces/test-repo";
import * as assemblyGit from "./git";
import { abortMerge, detachAt, landingCommit, mergingCommit, treeOf } from "./git";
import { assemblyStore } from "./store";

import { assemblyTestTimeout, cleanups, harness } from "./testing";

setDefaultTimeout(assemblyTestTimeout());

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test("a failed combined check leaves the branch and the part intact, and re-landing keeps its work (t1b)", async () => {
  const h = await harness(bunLine("if (!require('fs').existsSync('.gitignore')) process.exit(1)"));
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "export const added = true;\n" });
  const original = await commitAll(p.worktreePath, "Add API");
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("checks_failed");
  expect(await headOf(h.repo)).toBe(h.card.baseSha);
  expect(await headOf(p.worktreePath)).toBe(original);
  h.sessions.finish(p.sessionId, "cancelled");
  writeFiles(p.worktreePath, { ".gitignore": "coverage/\n" });
  await commitAll(p.worktreePath, "Fix checks");
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("landed");
  expect(await gitOk(h.repo, ["show", `${h.card.branch}:new.ts`])).toContain("added");
  expect(await gitOk(h.card.worktreePath ?? "", ["rev-parse", "HEAD"])).toBe(
    await gitOk(h.repo, ["rev-parse", h.card.branch ?? ""]),
  );
});

function controlledCheck(h: Awaited<ReturnType<typeof harness>>, flag = "pass") {
  const script = join(h.dataDir, "check.cjs");
  const flagPath = join(h.dataDir, "check-flag");
  const countPath = join(h.dataDir, "check-count");
  writeFileSync(flagPath, flag);
  writeFileSync(countPath, "0");
  writeFileSync(
    script,
    `const fs = require('node:fs'); const path = require('node:path');
const flag = path.join(__dirname, 'check-flag'); const count = path.join(__dirname, 'check-count');
const n = Number(fs.readFileSync(count, 'utf8')) + 1; fs.writeFileSync(count, String(n));
while (fs.readFileSync(flag, 'utf8') === 'wait') Bun.sleepSync(10);
const mode = fs.readFileSync(flag, 'utf8'); console.log('Controlled check ' + n);
if (mode === 'fail' || (mode === 'flaky' && n === 1)) process.exit(1);
`,
  );
  h.db
    .query("UPDATE projects SET check_command=?1 WHERE id=?2")
    .run(`"${process.execPath}" "${script}"`, h.project.id);
  return {
    set: (value: string) => writeFileSync(flagPath, value),
    runs: () => Number(readFileSync(countPath, "utf8")),
  };
}

async function until(check: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for integration");
    await Bun.sleep(10);
  }
}

for (const flag of ["assume-unchanged", "skip-worktree"] as const) {
  test(`landing refuses ${flag} entries instead of checking concealed bytes`, async () => {
    const h = await harness(
      bunLine(
        "if (require('fs').readFileSync('payload.txt', 'utf8').trim() !== 'SAFE') process.exit(1)",
      ),
    );
    const p = await h.part("Concealed payload");
    writeFiles(p.worktreePath, { "payload.txt": "BROKEN\n" });
    await commitAll(p.worktreePath, "Commit broken payload");
    await gitOk(p.worktreePath, ["update-index", `--${flag}`, "payload.txt"]);
    writeFiles(p.worktreePath, { "payload.txt": "SAFE\n" });
    expect(await gitOk(p.worktreePath, ["status", "--porcelain"])).toBe("");
    const before = h.service.get(h.card.id).verifiedTip;
    await h.land(p.id);
    expect(h.service.get(h.card.id).verifiedTip).toBe(before);
    expect(h.log()[0]).toMatchObject({ status: "refused", refusalReason: "other" });
    expect(h.log()[0]?.detail).toContain("payload.txt");
    expect(h.log()[0]?.detail).toContain(flag);
  });
}

for (const scope of ["part", "repository"] as const) {
  test(`a ${scope} checkout filter cannot certify different committed bytes`, async () => {
    const h = await harness(
      bunLine(
        "if (require('fs').readFileSync('payload.txt', 'utf8').trim() !== 'SAFE') process.exit(1)",
      ),
    );
    const p = await h.part("Filtered payload");
    const filter = join(h.dataDir, "filter.cjs");
    writeFileSync(
      filter,
      "let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',x=>s+=x);process.stdin.on('end',()=>process.stdout.write(process.argv[2]==='clean'?s.replaceAll('SAFE','BROKEN'):s.replaceAll('BROKEN','SAFE')));",
    );
    const config = scope === "part" ? join(h.dataDir, "part-filter.config") : null;
    const args = config ? ["--file", config] : [];
    await gitOk(h.repo, [
      "config",
      ...args,
      "filter.review.clean",
      `"${process.execPath}" "${filter}" clean`,
    ]);
    await gitOk(h.repo, [
      "config",
      ...args,
      "filter.review.smudge",
      `"${process.execPath}" "${filter}" smudge`,
    ]);
    await gitOk(h.repo, ["config", ...args, "filter.review.required", "true"]);
    if (config) {
      const gitDir = (await gitOk(p.worktreePath, ["rev-parse", "--absolute-git-dir"])).trim();
      await gitOk(h.repo, ["config", `includeIf.gitdir:${gitDir}.path`, config]);
    }
    writeFiles(p.worktreePath, {
      ".gitattributes": "payload.txt filter=review\n",
      "payload.txt": "SAFE\n",
    });
    await commitAll(p.worktreePath, "Commit through a filter");
    expect(await gitOk(p.worktreePath, ["show", "HEAD:payload.txt"])).toBe("BROKEN\n");
    expect(await gitOk(p.worktreePath, ["status", "--porcelain"])).toBe("");
    const before = h.service.get(h.card.id).verifiedTip;
    await h.land(p.id);
    expect(h.service.get(h.card.id).verifiedTip).toBe(before);
    expect(h.log()[0]?.status).toBe(scope === "part" ? "checks_failed" : "refused");
    if (scope === "repository") {
      expect(h.log()[0]?.refusalReason).toBe("other");
      expect(h.log()[0]?.detail).toContain("payload.txt");
      expect(h.log()[0]?.detail).toContain("check would not test what lands");
    }
  });
}

test("landing setup runs after every clean attempt and follows changed inputs", async () => {
  const h = await harness();
  const p = await h.part("Dependencies");
  const control = controlledCheck(h, "fail");
  const setup = join(h.dataDir, "landing-setup.cjs");
  const count = join(h.dataDir, "setup-count");
  writeFileSync(count, "0");
  writeFileSync(
    setup,
    `const fs = require('node:fs'); fs.writeFileSync(${JSON.stringify(count)}, String(Number(fs.readFileSync(${JSON.stringify(count)}, 'utf8')) + 1)); fs.mkdirSync('node_modules', {recursive: true}); fs.writeFileSync('node_modules/installed', fs.readFileSync('dependencies.txt'));`,
  );
  h.db
    .query("UPDATE projects SET setup_command=?1 WHERE id=?2")
    .run(`"${process.execPath}" "${setup}"`, h.project.id);
  writeFiles(p.worktreePath, { ".gitignore": "node_modules/\n", "dependencies.txt": "one\n" });
  await commitAll(p.worktreePath, "Dependency inputs");
  await h.land(p.id);
  const folder = join(h.dataDir, "assembly-landings", h.card.id);
  expect(readFileSync(count, "utf8")).toBe("2");
  expect(existsSync(join(p.worktreePath, "node_modules"))).toBe(false);
  expect(readFileSync(join(folder, "node_modules/installed"), "utf8")).toBe("one\n");
  h.sessions.finish(p.sessionId, "cancelled");
  rmSync(join(folder, "node_modules"), { recursive: true });
  await h.land(p.id);
  expect(readFileSync(count, "utf8")).toBe("4");
  writeFiles(p.worktreePath, { "dependencies.txt": "two\n" });
  await commitAll(p.worktreePath, "Changed inputs");
  control.set("pass");
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("landed");
  expect(readFileSync(count, "utf8")).toBe("5");
  expect(readFileSync(join(folder, "node_modules/installed"), "utf8")).toBe("two\n");
  await h.tasks.remove(h.card.id, { force: true });
  await h.service.idle();
  expect(existsSync(folder)).toBe(false);
});

test("the landing folder checks raw CRLF and binary bytes, and refuses a check that edits tracked content", async () => {
  const h = await harness(
    bunLine("if (require('fs').readFileSync('payload.bin').length !== 4) process.exit(1)"),
  );
  const p = await h.part("Raw bytes");
  writeFiles(p.worktreePath, {
    "payload.bin": new Uint8Array([0, 13, 10, 255]),
    "lines.txt": "one\r\ntwo\r\n",
  });
  await commitAll(p.worktreePath, "Raw files");
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("landed");
  const before = h.service.get(h.card.id).verifiedTip;
  writeFiles(p.worktreePath, { "new.txt": "new\n" });
  await commitAll(p.worktreePath, "Next candidate");
  h.db
    .query("UPDATE projects SET check_command=?1 WHERE id=?2")
    .run(bunLine("require('fs').writeFileSync('lines.txt', 'changed')"), h.project.id);
  await h.land(p.id);
  expect(h.service.get(h.card.id).verifiedTip).toBe(before);
  expect(h.log()[0]).toMatchObject({ status: "refused", refusalReason: "other" });
  expect(h.log()[0]?.detail).toContain("lines.txt");
  expect(readFileSync(join(p.worktreePath, "lines.txt"), "utf8")).toBe("one\r\ntwo\r\n");
});

test("pause holds landings and lazy sync; excluding a landed part keeps its code", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  await h.service.update(h.card.id, {
    expectedRevision: h.service.get(h.card.id).revision,
    paused: true,
  });
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("queued");
  await h.service.update(h.card.id, {
    expectedRevision: h.service.get(h.card.id).revision,
    paused: false,
  });
  await h.service.idle();
  expect(h.log()[0]?.status).toBe("landed");
  await h.service.exclude(h.card.id, p.id, { expectedRevision: h.service.get(h.card.id).revision });
  writeFiles(p.worktreePath, { "new.ts": "not landed\n" });
  await commitAll(p.worktreePath, "More work");
  await expect(h.land(p.id)).rejects.toThrow("excluded");
  expect(await gitOk(h.repo, ["show", `${h.card.branch}:new.ts`])).toBe("new\n");
  expect(h.service.get(h.card.id).parts[0]?.state).toBe("excluded");
});

test("a dependent starts from the verified tip; removed dependencies block until explicitly removed", async () => {
  const h = await harness();
  const a = await h.part("API");
  const b = await h.newPart("UI", [a.id]);
  expect(() => h.tasks.begin(b.id)).toThrow("Waiting");
  writeFiles(a.worktreePath, { "new.ts": "new\n" });
  await commitAll(a.worktreePath, "API");
  await h.land(a.id);
  const tip = h.service.get(h.card.id).verifiedTip;
  expect(getTask(h.db, b.id)?.baseSha).toBe(tip);
  expect(await headOf(getTask(h.db, b.id)?.worktreePath ?? "")).toBe(tip);
  const c = await h.newPart("Docs", [a.id]);
  await h.service.exclude(h.card.id, a.id, { expectedRevision: h.service.get(h.card.id).revision });
  expect(() => h.tasks.begin(c.id)).toThrow("Blocked");
  await h.service.updatePart(h.card.id, c.id, {
    dependsOn: [],
    expectedRevision: h.service.get(h.card.id).revision,
  });
  await h.tasks.start(c.id);
  expect(getTask(h.db, c.id)?.status).toBe("working");
});

test("Done reads current git state, and local finish refuses each unsafe checkout", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  await expect(Promise.resolve().then(() => h.tasks.markDone(p.id))).rejects.toThrow("Land now");
  await h.land(p.id);
  writeFiles(h.repo, { dirty: "dirty\n" });
  expect((await h.service.finishPreview(h.card.id)).merge.blocked).toContain("uncommitted");
  rmSync(join(h.repo, "dirty"));
  await gitOk(h.repo, ["switch", "-c", "different"]);
  await expect(
    h.service.finish(h.card.id, {
      way: "merge",
      expectedTip: h.service.get(h.card.id).verifiedTip,
    }),
  ).rejects.toThrow("base branch");
  await gitOk(h.repo, ["switch", "main"]);
  const other = await h.tasks.create({
    projectId: h.project.id,
    prompt: "Shared checkout",
    isolation: "none",
  });
  await h.tasks.start(other.id);
  expect((await h.service.finishPreview(h.card.id)).merge.blocked).toContain("without isolation");
  await h.tasks.stop(other.id);
  await h.service.finish(h.card.id, {
    way: "merge",
    expectedTip: h.service.get(h.card.id).verifiedTip,
  });
  expect(await headOf(h.repo)).toBe(h.service.get(h.card.id).verifiedTip);
});

test("a failed base update keeps the coworker's commit, then a passing retry can finish (t2)", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "feature.ts": "feature\n" });
  await commitAll(p.worktreePath, "Feature");
  await h.land(p.id);
  const tip = h.service.get(h.card.id).verifiedTip;
  writeFiles(h.repo, { "coworker.ts": "coworker\n" });
  const coworker = await commitAll(h.repo, "Coworker");
  expect((await h.service.finishPreview(h.card.id)).merge.blocked).toContain("Update from base");
  const control = controlledCheck(h, "fail");
  await h.service.updateBase(h.card.id, {
    expectedRevision: h.service.get(h.card.id).revision,
    expectedTip: h.service.get(h.card.id).verifiedTip,
  });
  await h.service.idle();
  expect(h.log()[0]?.status).toBe("checks_failed");
  expect(h.service.get(h.card.id).verifiedTip).toBe(tip);
  expect(await headOf(h.repo)).toBe(coworker);
  control.set("pass");
  await h.service.updateBase(h.card.id, {
    expectedRevision: h.service.get(h.card.id).revision,
    expectedTip: h.service.get(h.card.id).verifiedTip,
  });
  await h.service.idle();
  await h.service.finish(h.card.id, {
    way: "merge",
    expectedTip: h.service.get(h.card.id).verifiedTip,
  });
  expect(readFileSync(join(h.repo, "coworker.ts"), "utf8")).toBe("coworker\n");
});

test("delete during a landing waits and its safeguard counts every family branch (t11)", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  const control = controlledCheck(h, "wait");
  await h.service.land(h.card.id, p.id, h.consent());
  await until(() => control.runs() > 0);
  let deleted = false;
  const deletion = h.tasks.remove(p.id).then(() => {
    deleted = true;
  });
  // The pending rejection is consumed below, after releasing the check.
  const outcome = deletion.then(
    () => null,
    (error: unknown) => error,
  );
  await Bun.sleep(25);
  expect(deleted).toBe(false);
  control.set("pass");
  expect(await outcome).toBeNull();
  await expect(h.tasks.remove(h.card.id)).rejects.toMatchObject({ status: 409 });
  expect(await gitOk(h.repo, ["show", `${h.card.branch}:new.ts`])).toBe("new\n");
});

test("the delete safeguard excludes all family branches when they point at the same landed tip", async () => {
  const h = await harness();
  const a = await h.part("API");
  const b = await h.part("UI");
  writeFiles(a.worktreePath, { "api-new.ts": "API\n" });
  await commitAll(a.worktreePath, "API");
  await h.land(a.id);
  writeFiles(b.worktreePath, { "ui.ts": "UI\n" });
  await commitAll(b.worktreePath, "UI");
  await h.land(b.id);
  for (const part of [a, b]) {
    const session = getTaskSession(h.db, part.id);
    if (!session) throw new Error("Missing part session");
    await h.service.beforeTurn(session, false);
    expect(await headOf(part.worktreePath)).toBe(h.service.get(h.card.id).verifiedTip);
  }
  await expect(h.tasks.remove(h.card.id)).rejects.toMatchObject({ status: 409 });
  expect(getTask(h.db, a.id)).not.toBeNull();
  expect(getTask(h.db, b.id)).not.toBeNull();
});

test("a flaky combined check reruns exactly once and a CAS refusal never overwrites the external tip", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  const control = controlledCheck(h, "flaky");
  await h.land(p.id);
  expect(control.runs()).toBe(2);
  expect(h.log()[0]?.status).toBe("landed");
  writeFiles(p.worktreePath, { "more.ts": "more\n" });
  await commitAll(p.worktreePath, "More work");
  control.set("wait");
  await h.service.land(h.card.id, p.id, h.consent());
  await until(() => control.runs() === 3);
  const external = await gitOk(h.repo, [
    "commit-tree",
    "HEAD^{tree}",
    "-p",
    "HEAD",
    "-m",
    "Outside",
  ]);
  await gitOk(h.repo, ["update-ref", `refs/heads/${h.card.branch}`, external.trim()]);
  control.set("pass");
  await h.service.idle();
  expect(h.log()[0]?.detail).toContain("moved outside");
  expect((await gitOk(h.repo, ["rev-parse", h.card.branch ?? ""])).trim()).toBe(external.trim());
});

for (const stage of [
  "queued",
  "sync",
  "checked",
  "candidate",
  "cas",
  "recorded",
  "detached",
  "notified",
] as const) {
  test(`crash recovery after ${stage} preserves the verified branch and finishes notification and dependents`, async () => {
    const h = await harness();
    const p = await h.part("API");
    const dependent = await h.newPart("UI", [p.id]);
    writeFiles(p.worktreePath, { "new.ts": "new\n" });
    const head = await commitAll(p.worktreePath, "New work");
    const store = assemblyStore(h.db);
    const tip = h.service.get(h.card.id).verifiedTip;
    const landing = store.enqueue(h.card.id, p);
    if (stage !== "queued")
      store.saveLanding(landing.id, { status: "running", tipBefore: tip, startedAt: Date.now() });
    if (stage === "sync") store.savePart(p.id, { merging: tip });
    const candidate = await landingCommit(
      h.repo,
      await treeOf(h.repo, head),
      [tip, head],
      "Land API",
      join(h.dataDir, "no-hooks"),
    );
    if (["candidate", "cas", "recorded", "detached", "notified"].includes(stage)) {
      store.saveLanding(landing.id, { partHead: head, tipAfter: candidate, files: ["new.ts"] });
      store.saveProgress(landing.id, { checkStatus: "none", finalizedAt: null, baseSha: null });
    }
    if (["cas", "recorded", "detached", "notified"].includes(stage))
      await gitOk(h.repo, ["update-ref", `refs/heads/${h.card.branch}`, candidate, tip]);
    if (["recorded", "detached", "notified"].includes(stage)) {
      store.saveAssembly(h.card.id, {
        verifiedTip: candidate,
        tipCheck: { status: "none", sha: candidate, summary: null, at: Date.now() },
      });
      store.savePart(p.id, { landedSha: head, pendingCommits: 0 });
      store.saveLanding(landing.id, { status: "landed", endedAt: Date.now() });
    }
    if (["detached", "notified"].includes(stage))
      await detachAt(h.card.worktreePath ?? "", candidate);
    if (stage === "notified") {
      h.rooms.post(h.card.roomId ?? "", {
        sender: "system",
        text: "API landed: `new.ts`.",
        mentions: [],
        depth: 0,
      });
      store.saveProgress(landing.id, { ...store.progress(landing.id), finalizedAt: Date.now() });
    }
    await h.restart();
    expect(h.service.get(h.card.id).parts[0]?.landedSha).toBe(head);
    expect(getTask(h.db, dependent.id)?.status).toBe("working");
    const notifications = h.rooms
      .messages(h.card.roomId ?? "", { limit: 100 })
      .messages.filter((m) => m.text.includes("API landed"));
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.mentions).toEqual([]);
    const verified = h.service.get(h.card.id).verifiedTip;
    expect(await headOf(h.card.worktreePath ?? "")).toBe(verified);
    expect((await gitOk(h.repo, ["rev-parse", h.card.branch ?? ""])).trim()).toBe(verified);
  });
}

test("recovery refuses an unrelated commit even when its first parent is the saved tip", async () => {
  const h = await harness();
  const original = h.service.get(h.card.id).verifiedTip;
  const external = (
    await gitOk(h.repo, ["commit-tree", "HEAD^{tree}", "-p", original, "-m", "Unverified"])
  ).trim();
  await gitOk(h.repo, ["update-ref", `refs/heads/${h.card.branch}`, external, original]);
  await h.restart();
  expect(h.service.get(h.card.id).verifiedTip).toBe(original);
  expect(getTask(h.db, h.card.id)?.attention?.detail).toContain("moved outside");
});

test("Stop never queues a landing, and drift and leftover markers are refused without an attempt (t12)", async () => {
  const h = await harness();
  const p = await h.part("API");
  await h.tasks.send(p.id, "Keep working");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  await h.tasks.stop(p.id);
  await h.service.idle();
  expect(h.log()).toEqual([]);
  await gitOk(p.worktreePath, ["switch", "-c", "feature-drift"]);
  await h.land(p.id);
  expect(h.log()[0]).toMatchObject({ status: "refused", counted: false });
  expect(h.log()[0]?.detail).toContain("feature-drift");
  expect(h.log()[0]).toMatchObject({ refusalReason: "branch_drift" });
  await gitOk(p.worktreePath, ["switch", p.branch ?? ""]);
  writeFiles(p.worktreePath, { "new.ts": "<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> other\n" });
  await commitAll(p.worktreePath, "Broken resolution");
  await h.land(p.id);
  expect(h.log()[0]).toMatchObject({ status: "refused", counted: false });
  expect(h.log()[0]?.detail).toContain("conflict marker");
  expect(h.log()[0]).toMatchObject({ refusalReason: "conflict_markers" });
});

test("a merge that drops the integration side is held and names its owner (t3)", async () => {
  const h = await harness();
  const a = await h.part("Users");
  const b = await h.part("Orders");
  writeFiles(a.worktreePath, { "api.ts": "export const routes = ['/health', '/users'];\n" });
  await commitAll(a.worktreePath, "Users route");
  writeFiles(b.worktreePath, { "api.ts": "export const routes = ['/health', '/orders'];\n" });
  await commitAll(b.worktreePath, "Orders route");
  await h.land(a.id);
  await h.land(b.id);
  expect(h.log()[0]?.status).toBe("conflict");
  h.sessions.finish(b.sessionId, "cancelled");
  await gitOk(b.worktreePath, ["merge", "-s", "ours", "--no-edit", h.card.branch ?? ""]);
  await h.land(b.id);
  expect(h.log()[0]?.status).toBe("held_resolution");
  expect(h.log()[0]?.droppedLines[0]?.landedBy?.title).toBe("Users");
  expect(getTask(h.db, b.id)?.attention?.kind).toBe("landing");
});

for (const mode of [
  "modify-delete",
  "binary",
  "attributes",
  "textconv",
  "diff-indicator",
] as const) {
  test(`the resolution guard holds ${mode} conflicts without losing integrated work`, async () => {
    const h = await harness();
    const a = await h.part("Integration owner");
    const b = await h.part("Resolving part");
    const nul = mode === "binary" ? "\0" : "";
    writeFiles(a.worktreePath, { "api.ts": `INTEGRATION_SIDE_MUST_SURVIVE${nul}\n` });
    await commitAll(a.worktreePath, "Protected side");
    if (mode === "modify-delete") rmSync(join(b.worktreePath, "api.ts"));
    else writeFiles(b.worktreePath, { "api.ts": `OUR_SIDE${nul}\n` });
    await commitAll(b.worktreePath, "Part changes");
    await h.land(a.id);
    const tip = h.service.get(h.card.id).verifiedTip;
    expect((await gitCommand(b.worktreePath, ["merge", "--no-edit", tip])).exitCode).toBe(1);
    if (mode === "modify-delete") await gitOk(b.worktreePath, ["rm", "api.ts"]);
    else writeFiles(b.worktreePath, { "api.ts": `OUR_SIDE${nul}\n` });
    await commitAll(b.worktreePath, "Resolve by dropping integrated work");
    const converted = join(h.dataDir, "textconv-ran");
    if (mode === "attributes" || mode === "textconv") {
      writeFiles(b.worktreePath, {
        ".gitattributes": `api.ts ${mode === "attributes" ? "-diff" : "diff=conceal"}\n`,
      });
      await commitAll(b.worktreePath, "Diff attributes");
      if (mode === "textconv") {
        const converter = join(h.dataDir, "textconv.cjs");
        writeFileSync(
          converter,
          `require('node:fs').writeFileSync(${JSON.stringify(converted)}, 'ran'); console.log('No conflict');`,
        );
        await gitOk(h.repo, [
          "config",
          "diff.conceal.textconv",
          `"${process.execPath}" "${converter}"`,
        ]);
      }
    }
    if (mode === "diff-indicator") await gitOk(h.repo, ["config", "diff.outputIndicatorOld", "_"]);
    await h.land(b.id);
    expect(h.log()[0]?.status).toBe("held_resolution");
    expect(h.service.get(h.card.id).verifiedTip).toBe(tip);
    expect(getTask(h.db, b.id)).toMatchObject({
      status: "needs_you",
      attention: { kind: "landing" },
    });
    if (mode === "binary" || mode === "modify-delete") {
      expect(h.log()[0]?.detail).toBe("This conflict can't be checked automatically — review it");
    } else {
      expect(h.log()[0]?.droppedLines.flatMap((file) => file.lines)).toContain(
        "INTEGRATION_SIDE_MUST_SURVIVE",
      );
    }
    expect(existsSync(converted)).toBe(false);
  });
}

test("a rename/rename resolution that removes the integrated path is held", async () => {
  const h = await harness();
  const a = await h.part("Integrated rename");
  const b = await h.part("Part rename");
  await gitOk(a.worktreePath, ["mv", "api.ts", "integrated.ts"]);
  await commitAll(a.worktreePath, "Rename integrated API");
  await gitOk(b.worktreePath, ["mv", "api.ts", "own.ts"]);
  await commitAll(b.worktreePath, "Rename own API");
  await h.land(a.id);
  const tip = h.service.get(h.card.id).verifiedTip;
  expect((await gitCommand(b.worktreePath, ["merge", "--no-edit", tip])).exitCode).toBe(1);
  await gitOk(b.worktreePath, ["rm", "--", "api.ts", "integrated.ts"]);
  await commitAll(b.worktreePath, "Resolve by keeping only own rename");
  await h.land(b.id);
  expect(h.log()[0]).toMatchObject({
    status: "held_resolution",
    detail: "This conflict can't be checked automatically — review it",
  });
  expect(h.service.get(h.card.id).verifiedTip).toBe(tip);
  expect(await gitOk(h.repo, ["show", `${tip}:integrated.ts`])).toContain("/health");
  expect(getTask(h.db, b.id)?.attention?.kind).toBe("landing");
});

test("a divergent submodule resolution that drops the integrated commit is held", async () => {
  const h = await harness();
  const library = await makeRepo({ "version.txt": "one\n" });
  cleanups.push(async () => rmSync(library, { recursive: true, force: true }));
  const one = await headOf(library);
  if (!one) throw new Error("Missing library commit");
  writeFiles(library, { "version.txt": "integrated\n" });
  const integrated = await commitAll(library, "Integrated library change");
  await gitOk(library, ["checkout", "--detach", one]);
  writeFiles(library, { "version.txt": "own\n" });
  const own = await commitAll(library, "Own library change");
  const prime = (folder: string) =>
    gitOk(library, ["worktree", "add", "--detach", join(folder, "lib"), one]);
  const seed = await h.part("Seed library");
  await prime(seed.worktreePath);
  await prime(h.card.worktreePath ?? "");
  writeFiles(seed.worktreePath, {
    ".gitmodules": `[submodule "lib"]\n\tpath = lib\n\turl = ${JSON.stringify(library.replaceAll("\\", "/"))}\n`,
  });
  await commitAll(seed.worktreePath, "Add library");
  await h.land(seed.id);
  expect(h.log()[0]?.status).toBe("landed");
  const a = await h.part("Integrated library");
  const b = await h.part("Own library");
  await prime(a.worktreePath);
  await prime(b.worktreePath);
  await gitOk(join(a.worktreePath, "lib"), ["checkout", "--detach", integrated]);
  await commitAll(a.worktreePath, "Bump integrated library");
  await gitOk(join(b.worktreePath, "lib"), ["checkout", "--detach", own]);
  await commitAll(b.worktreePath, "Bump own library");
  await h.land(a.id);
  expect(h.log()[0]?.status).toBe("landed");
  const tip = h.service.get(h.card.id).verifiedTip;
  expect((await gitCommand(b.worktreePath, ["merge", "--no-edit", tip])).exitCode).toBe(1);
  await commitAll(b.worktreePath, "Resolve with own library only");
  await h.land(b.id);
  expect(h.log()[0]).toMatchObject({
    status: "held_resolution",
    detail: "This conflict can't be checked automatically — review it",
  });
  expect(h.service.get(h.card.id).verifiedTip).toBe(tip);
  expect((await gitOk(h.repo, ["ls-tree", tip, "lib"])).trim()).toBe(
    `160000 commit ${integrated}\tlib`,
  );
  expect(getTask(h.db, b.id)?.attention?.kind).toBe("landing");
}, 20_000);

for (const parent of ["first", "second"] as const) {
  for (const ancestor of ["tip", "descendant"] as const) {
    test(`the resolution guard protects the ${parent} parent at the verified ${ancestor}`, async () => {
      const h = await harness();
      const a = await h.part("Integration owner");
      const b = await h.part("Resolving part");
      writeFiles(a.worktreePath, { "api.ts": "INTEGRATION_SIDE_MUST_SURVIVE\n" });
      await commitAll(a.worktreePath, "Protected side");
      writeFiles(b.worktreePath, { "api.ts": "OUR_SIDE\n" });
      const own = await commitAll(b.worktreePath, "Part side");
      await h.land(a.id);
      const tip = h.service.get(h.card.id).verifiedTip;
      const integrated =
        ancestor === "tip"
          ? tip
          : (
              await gitOk(h.repo, [
                "commit-tree",
                await treeOf(h.repo, tip),
                "-p",
                tip,
                "-m",
                "Integrated descendant",
              ])
            ).trim();
      if (parent === "first") await gitOk(b.worktreePath, ["reset", "--hard", integrated]);
      expect(
        (
          await gitCommand(b.worktreePath, [
            "merge",
            "--no-edit",
            parent === "first" ? own : integrated,
          ])
        ).exitCode,
      ).toBe(1);
      writeFiles(b.worktreePath, { "api.ts": "OUR_SIDE\n" });
      await commitAll(b.worktreePath, "Resolve by dropping integrated work");
      await h.land(b.id);
      expect(h.log()[0]?.status).toBe("held_resolution");
      expect(h.log()[0]?.droppedLines.flatMap((file) => file.lines)).toContain(
        "INTEGRATION_SIDE_MUST_SURVIVE",
      );
      expect(h.service.get(h.card.id).verifiedTip).toBe(tip);
    });
  }
}

for (const arrangement of ["octopus", "unrelated parents", "two integrated parents"] as const) {
  test(`the resolution guard holds ${arrangement}`, async () => {
    const h = await harness();
    const a = await h.part("Integration owner");
    const b = await h.part("Merging part");
    writeFiles(a.worktreePath, { "api.ts": "INTEGRATION_SIDE_MUST_SURVIVE\n" });
    await commitAll(a.worktreePath, "Protected side");
    await h.land(a.id);
    const tip = h.service.get(h.card.id).verifiedTip;
    const base = arrangement === "two integrated parents" ? tip : h.card.baseSha;
    if (!base) throw new Error("Missing base");
    await gitOk(b.worktreePath, ["reset", "--hard", base]);
    writeFiles(b.worktreePath, { "ui.ts": "Our work\n" });
    const own = await commitAll(b.worktreePath, "Part side");
    const other = (
      await gitOk(h.repo, [
        "commit-tree",
        await treeOf(h.repo, base),
        "-p",
        base,
        "-m",
        "Other parent",
      ])
    ).trim();
    const parents = arrangement === "octopus" ? [tip, own, other] : [own, other];
    const merge = (
      await gitOk(h.repo, [
        "commit-tree",
        await treeOf(h.repo, own),
        ...parents.flatMap((sha) => ["-p", sha]),
        "-m",
        "Agent merge",
      ])
    ).trim();
    await gitOk(b.worktreePath, ["reset", "--hard", merge]);
    await h.land(b.id);
    expect(h.log()[0]?.status).toBe("held_resolution");
    expect(h.log()[0]?.detail).toBe("This conflict can't be checked automatically — review it");
    expect(getTask(h.db, b.id)).toMatchObject({
      status: "needs_you",
      attention: { kind: "landing" },
    });
    expect(h.service.get(h.card.id).verifiedTip).toBe(tip);
  });
}

test("untracked check outputs never block or enter the landed tree", async () => {
  const h = await harness(
    bunLine(
      "require('fs').mkdirSync('coverage', {recursive:true}); require('fs').writeFileSync('coverage/report', 'ok')",
    ),
  );
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("landed");
  expect(await gitOk(h.repo, ["ls-tree", "-r", "--name-only", h.card.branch ?? ""])).not.toContain(
    "coverage",
  );
  expect(h.service.get(h.card.id).parts[0]?.checkOutputs).toEqual(["coverage/"]);
  await h.land(p.id);
  expect(h.log()).toHaveLength(1);
});

test("rewriting a landed commit needs the user even if no new content commit is ahead (t7)", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "old\n" });
  await commitAll(p.worktreePath, "New work");
  await h.land(p.id);
  writeFiles(p.worktreePath, { "new.ts": "amended\n" });
  await gitOk(p.worktreePath, ["add", "new.ts"]);
  await gitOk(p.worktreePath, ["commit", "--amend", "--no-edit"]);
  await h.land(p.id);
  expect(getTask(h.db, p.id)?.attention).toMatchObject({ kind: "landing" });
  expect(h.log()[0]?.detail).toContain("rewritten");
  expect(h.log()[0]).toMatchObject({ refusalReason: "rewritten_history" });
});

test("the Advisor pairs assembly parts and the Changes view uses their current merge base (t6)", async () => {
  const h = await harness();
  const a = await h.part("Users");
  const b = await h.part("Orders");
  writeFiles(a.worktreePath, { "api.ts": "users\n", "users.ts": "user\n" });
  await commitAll(a.worktreePath, "Users");
  writeFiles(b.worktreePath, { "api.ts": "orders\n" });
  await commitAll(b.worktreePath, "Orders");
  const pairs = await overlapMetric(h.db, h.card.projectId);
  expect(pairs.pairs[0]?.files).toContain("api.ts");
  expect(new Set([pairs.pairs[0]?.a.taskId, pairs.pairs[0]?.b.taskId])).toEqual(
    new Set([a.id, b.id]),
  );
  await h.land(a.id);
  await gitOk(b.worktreePath, ["merge", "-s", "ours", "--no-edit", h.card.branch ?? ""]);
  const changes = await h.tasks.changes(b.id);
  expect(changes.baseSha).toBe(h.service.get(h.card.id).verifiedTip);
  expect(changes.files.find((f) => f.path === "users.ts")?.status).toBe("deleted");
});

test("a held git lock is transient and never spends an attempt", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  const lock = (await gitOk(p.worktreePath, ["rev-parse", "--git-path", "index.lock"])).trim();
  await Bun.write(lock, "locked");
  const release = setTimeout(() => rmSync(lock, { force: true }), 30);
  try {
    await h.land(p.id);
    expect(h.log()[0]?.status).toBe("landed");
    expect(h.service.get(h.card.id).parts[0]?.attempts).toBe(0);
  } finally {
    clearTimeout(release);
    rmSync(lock, { force: true });
  }
});

test("copied files do not block a landing and cannot enter its committed tree", async () => {
  const h = await harness(null, ["local.env"]);
  writeFiles(h.repo, { "local.env": "test fixture only\n" });
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "safe.ts": "safe\n" });
  await gitOk(p.worktreePath, ["add", "safe.ts"]);
  await gitOk(p.worktreePath, ["commit", "-m", "Safe work"]);
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("landed");
  const tip = h.service.get(h.card.id).verifiedTip;
  expect(await gitOk(h.repo, ["ls-tree", "-r", "--name-only", tip])).not.toContain("local.env");
  await gitOk(p.worktreePath, ["add", "local.env"]);
  await gitOk(p.worktreePath, ["commit", "-m", "Accidentally include copied data"]);
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("refused");
  expect(h.log()[0]?.detail).toContain("copied files");
  expect(h.service.get(h.card.id).verifiedTip).toBe(tip);
});

test("remembered check outputs cannot be committed into a later landing", async () => {
  const h = await harness(
    bunLine(
      "require('fs').mkdirSync('coverage', {recursive:true}); require('fs').writeFileSync('coverage/report', 'ok')",
    ),
  );
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  await h.land(p.id);
  const tip = h.service.get(h.card.id).verifiedTip;
  // The part's own check can generate the same paths as the isolated combined check.
  writeFiles(p.worktreePath, { "coverage/report": "ok" });
  await commitAll(p.worktreePath, "Accidentally include coverage");
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("refused");
  expect(h.log()[0]?.detail).toContain("check outputs");
  expect(h.service.get(h.card.id).verifiedTip).toBe(tip);
});

test("a queued part that starts a turn is skipped and requeued only after a completed turn", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  const head = await commitAll(p.worktreePath, "New work");
  await h.service.update(h.card.id, {
    expectedRevision: h.service.get(h.card.id).revision,
    paused: true,
  });
  await h.service.land(h.card.id, p.id, h.consent());
  await h.tasks.send(p.id, "Keep working");
  await h.service.update(h.card.id, {
    expectedRevision: h.service.get(h.card.id).revision,
    paused: false,
  });
  await h.service.idle();
  expect(h.log()[0]).toMatchObject({ status: "skipped", counted: false });
  expect(h.service.get(h.card.id).parts[0]?.landedSha).toBeNull();
  h.sessions.finish(p.sessionId, "completed");
  await until(() => h.log()[0]?.status === "landed");
  expect(h.service.get(h.card.id).parts[0]?.landedSha).toBe(head);
});

test("a submodule bump is checked out in the integration folder and before the next turn (t8)", async () => {
  const h = await harness();
  const library = await makeRepo({ "version.txt": "one\n" });
  cleanups.push(async () => rmSync(library, { recursive: true, force: true }));
  const one = await headOf(library);
  if (!one) throw new Error("The library has no commit");
  writeFiles(library, { "version.txt": "two\n" });
  const two = await commitAll(library, "Library two");
  const a = await h.part("Library");
  const prime = async (folder: string) =>
    gitOk(library, ["worktree", "add", "--detach", join(folder, "lib"), one]);
  await prime(a.worktreePath);
  await prime(h.card.worktreePath ?? "");
  writeFiles(a.worktreePath, {
    ".gitmodules": `[submodule "lib"]\n\tpath = lib\n\turl = ${JSON.stringify(library.replaceAll("\\", "/"))}\n`,
  });
  await commitAll(a.worktreePath, "Add library");
  await h.land(a.id);
  expect(h.log()[0]?.status).toBe("landed");
  const b = await h.part("Bump");
  const c = await h.part("Consumer");
  await prime(b.worktreePath);
  await prime(c.worktreePath);
  await gitOk(join(b.worktreePath, "lib"), ["checkout", "--detach", two]);
  await commitAll(b.worktreePath, "Bump library");
  const landingFolder = join(h.dataDir, "assembly-landings", h.card.id);
  await gitOk(h.repo, ["worktree", "add", "--detach", landingFolder, "HEAD"]);
  await prime(landingFolder);
  writeFiles(join(landingFolder, "lib"), { "stale-output.txt": "old check output\n" });
  h.db
    .query("UPDATE projects SET check_command=?2 WHERE id=?1")
    .run(
      h.project.id,
      bunLine(
        "process.exit(require('fs').readFileSync('lib/version.txt', 'utf8').trim() === 'two' ? 0 : 1)",
      ),
    );
  await h.land(b.id);
  expect(h.log()[0]?.status).toBe("landed");
  expect(existsSync(join(landingFolder, "lib", "stale-output.txt"))).toBe(false);
  expect(await headOf(join(h.card.worktreePath ?? "", "lib"))).toBe(two);
  const session = getTaskSession(h.db, c.id);
  if (!session) throw new Error("Missing consumer session");
  expect(await h.service.beforeTurn(session, false)).toContain(
    "Their work is in your workspace now",
  );
  expect(readFileSync(join(c.worktreePath, "lib", "version.txt"), "utf8").trim()).toBe("two");
  expect(await gitOk(library, ["remote"])).toBe("");
});

test("shutdown before a check starts is bounded and leaves the landing queued for restart", async () => {
  const h = await harness();
  const p = await h.part("API");
  const control = controlledCheck(h, "wait");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  const head = await commitAll(p.worktreePath, "New work");
  await h.service.land(h.card.id, p.id, h.consent());
  const stopped = h.service.dispose();
  const bounded = await Promise.race([
    stopped.then(() => true),
    Bun.sleep(2_000).then(() => false),
  ]);
  control.set("pass");
  await stopped;
  expect(bounded).toBe(true);
  expect(h.log()[0]?.status).toBe("queued");
  expect(h.log()[1]?.status).toBe("interrupted");
  await h.restart();
  expect(h.service.get(h.card.id).parts[0]?.landedSha).toBe(head);
});

test(
  "counted failures hold after two, a new tip resets the count, and a successful retry clears attention",
  async () => {
    const h = await harness();
    const a = await h.part("API");
    const b = await h.part("UI");
    const control = controlledCheck(h, "fail");
    writeFiles(a.worktreePath, { "api-new.ts": "a\n" });
    await commitAll(a.worktreePath, "API");
    await h.land(a.id);
    expect(h.service.get(h.card.id).parts[0]?.attempts).toBe(1);
    h.sessions.finish(a.sessionId, "cancelled");
    control.set("pass");
    writeFiles(b.worktreePath, { "ui.ts": "b\n" });
    await commitAll(b.worktreePath, "UI");
    await h.land(b.id);
    control.set("fail");
    await h.land(a.id);
    expect(h.log()[0]?.counted).toBe(false);
    expect(h.service.get(h.card.id).parts[0]?.attempts).toBe(0);
    h.sessions.finish(a.sessionId, "cancelled");
    await h.land(a.id);
    h.sessions.finish(a.sessionId, "cancelled");
    await h.land(a.id);
    expect(h.service.get(h.card.id).parts[0]?.attempts).toBe(2);
    expect(getTask(h.db, a.id)?.attention?.kind).toBe("landing");
    control.set("pass");
    await h.land(a.id);
    expect(h.service.get(h.card.id).parts[0]?.state).toBe("landed");
    expect(getTask(h.db, a.id)?.attention).toBeNull();
  },
  assemblyTestTimeout(15_000),
);

test("resetting a landed part to its base is held without queuing an empty landing", async () => {
  const h = await harness();
  const p = await h.part("API");
  const base = await headOf(p.worktreePath);
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  await h.land(p.id);
  await gitOk(p.worktreePath, ["reset", "--hard", base ?? ""]);
  await expect(Promise.resolve().then(() => h.tasks.markDone(p.id))).rejects.toThrow("rewritten");
  const count = h.log().length;
  const frames: Landing[] = [];
  const off = h.bus.on("landing.updated", ({ landing }) => frames.push(landing));
  try {
    await h.land(p.id);
  } finally {
    off();
  }
  expect(assemblyStore(h.db).open(h.card.id)).toEqual([]);
  expect(
    frames.some((landing) => landing.status === "queued" || landing.status === "running"),
  ).toBe(false);
  expect(h.log()).toHaveLength(count + 1);
  expect(h.log()[0]).toMatchObject({
    status: "refused",
    refusalReason: "rewritten_history",
    counted: false,
  });
  expect(h.log()[1]?.status).toBe("landed");
  expect(h.service.get(h.card.id).parts[0]?.lastLanding?.refusalReason).toBe("rewritten_history");
  expect(getTask(h.db, p.id)?.attention?.kind).toBe("landing");
});

test("preparing an unsent prompt never consumes contract or overlap notices across restart", async () => {
  const h = await harness();
  const p = await h.part("API");
  const session = getTaskSession(h.db, p.id);
  if (!session) throw new Error("Missing session");
  h.service.preambleContext(p.id);
  await h.service.update(h.card.id, {
    expectedRevision: h.service.get(h.card.id).revision,
    contract: "Updated contract",
  });
  assemblyStore(h.db).savePart(p.id, {
    nextPromptLines: ["API and UI both change api.ts — agree in the room who owns it."],
  });
  const first = await h.service.beforeTurn(session, false);
  expect(first).toContain("Updated contract");
  expect(first).toContain("both change");
  await h.restart();
  const retried = await h.service.beforeTurn(session, false);
  expect(retried).toContain("Updated contract");
  expect(retried).toContain("both change");
  await h.tasks.send(p.id, "Dispatch the prepared prompt");
  h.sessions.finish(p.sessionId, "completed");
  await h.service.idle();
  expect(await h.service.beforeTurn(session, false)).toBeNull();
});

test("replaying saved text leaves new contract and overlap context pending", async () => {
  const h = await harness();
  const p = await h.part("API");
  const session = getTaskSession(h.db, p.id);
  if (!session) throw new Error("Missing session");
  await h.service.update(h.card.id, {
    expectedRevision: h.service.get(h.card.id).revision,
    contract: "New context after the interrupted dispatch",
  });
  assemblyStore(h.db).savePart(p.id, { nextPromptLines: ["New overlap notice"] });
  await h.service.beforeTurn(session, false, true);
  await h.tasks.send(p.id, "Replay the saved prompt");
  h.sessions.finish(p.sessionId, "completed");
  await h.service.idle();
  const context = await h.service.beforeTurn(session, false);
  expect(context).toContain("New context after the interrupted dispatch");
  expect(context).toContain("New overlap notice");
});

test("dropped lines name their landing owner even when a later part edited the same file", async () => {
  const h = await harness();
  const a = await h.part("Users");
  const b = await h.part("Orders");
  writeFiles(a.worktreePath, { "api.ts": "export const routes = ['/health', '/users'];\n" });
  await commitAll(a.worktreePath, "Users route");
  writeFiles(b.worktreePath, { "api.ts": "export const routes = ['/health', '/orders'];\n" });
  await commitAll(b.worktreePath, "Orders route");
  await h.land(a.id);
  const c = await h.part("Comments");
  writeFiles(c.worktreePath, {
    "api.ts": "// API routes\nexport const routes = ['/health', '/users'];\n",
  });
  await commitAll(c.worktreePath, "Document routes");
  await h.land(c.id);
  await gitOk(b.worktreePath, ["merge", "-s", "ours", "--no-edit", h.card.branch ?? ""]);
  await h.land(b.id);
  expect(h.log()[0]?.status).toBe("held_resolution");
  const dropped = h
    .log()[0]
    ?.droppedLines.find((d) => d.lines.some((line) => line.includes("/users")));
  expect(dropped?.landedBy?.title).toBe("Users");
});

test("a new merge commit beyond the tip is pending work even without a new non-merge commit", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  await h.land(p.id);
  await gitOk(p.worktreePath, ["merge", "--no-ff", "--no-edit", h.card.branch ?? ""]);
  const head = await headOf(p.worktreePath);
  await h.land(p.id);
  expect(h.log()).toHaveLength(2);
  expect(h.log()[0]?.status).toBe("held_resolution");
  expect(h.log()[0]?.detail).toBe("This conflict can't be checked automatically — review it");
  if (!head) throw new Error("Missing merge commit");
  await h.service.approve(h.card.id, p.id, { landingId: h.log()[0]?.id ?? 0, partHead: head });
  await h.service.idle();
  expect(h.log()[0]?.status).toBe("landed");
  expect(h.service.get(h.card.id).parts[0]?.landedSha).toBe(head);
});

for (const stage of [
  "queued",
  "merged",
  "checked",
  "candidate",
  "cas",
  "recorded",
  "detached",
] as const) {
  test(`base update recovery after ${stage} keeps the checked tree and posts once`, async () => {
    const h = await harness();
    writeFiles(h.repo, { "base.ts": "base work\n" });
    const base = await commitAll(h.repo, "Base update");
    const store = assemblyStore(h.db);
    const tip = h.service.get(h.card.id).verifiedTip;
    const landing = store.enqueue(h.card.id, null);
    if (stage !== "queued") {
      store.saveLanding(landing.id, { status: "running", tipBefore: tip, startedAt: Date.now() });
      await gitOk(h.card.worktreePath ?? "", ["merge", "--ff-only", base]);
    }
    const candidate = await landingCommit(
      h.repo,
      await treeOf(h.repo, base),
      [tip, base],
      "Update from main",
      join(h.dataDir, "no-hooks"),
    );
    if (["candidate", "cas", "recorded", "detached"].includes(stage)) {
      store.saveLanding(landing.id, { partHead: base, tipAfter: candidate, files: ["base.ts"] });
      store.saveProgress(landing.id, { checkStatus: "none", finalizedAt: null, baseSha: base });
    }
    if (["cas", "recorded", "detached"].includes(stage))
      await gitOk(h.repo, ["update-ref", `refs/heads/${h.card.branch}`, candidate, tip]);
    if (["recorded", "detached"].includes(stage)) {
      store.saveAssembly(h.card.id, {
        verifiedTip: candidate,
        tipCheck: { status: "none", sha: candidate, summary: null, at: Date.now() },
      });
      h.tasks.setByAssembly(h.card.id, { baseSha: base });
      store.saveLanding(landing.id, { status: "landed", endedAt: Date.now() });
    }
    if (stage === "detached") await detachAt(h.card.worktreePath ?? "", candidate);
    await h.restart();
    const recovered = h.service.get(h.card.id);
    expect(await gitOk(h.repo, ["show", `${recovered.verifiedTip}:base.ts`])).toBe("base work\n");
    expect(getTask(h.db, h.card.id)?.baseSha).toBe(base);
    expect(await headOf(recovered.folder)).toBe(recovered.verifiedTip);
    expect(
      h.rooms
        .messages(h.card.roomId ?? "", { limit: 100 })
        .messages.filter((m) => m.text.includes("Base update landed")),
    ).toHaveLength(1);
  });
}

for (const owned of [true, false]) {
  test(`recovery ${owned ? "aborts its own" : "leaves a foreign"} part merge marker`, async () => {
    const h = await harness();
    const a = await h.part("API");
    const b = await h.part("UI");
    writeFiles(a.worktreePath, { "api.ts": "API\n" });
    await commitAll(a.worktreePath, "API");
    writeFiles(b.worktreePath, { "api.ts": "UI\n" });
    await commitAll(b.worktreePath, "UI");
    await h.land(a.id);
    const tip = h.service.get(h.card.id).verifiedTip;
    const result = await gitCommand(b.worktreePath, ["merge", "--no-edit", tip]);
    expect(result.exitCode).toBe(1);
    assemblyStore(h.db).savePart(b.id, { merging: owned ? tip : h.card.baseSha });
    await h.restart();
    expect(await mergingCommit(b.worktreePath)).toBe(owned ? null : tip);
    if (!owned) await abortMerge(b.worktreePath);
  });
}

test("a conflict in the integration folder is aborted only for its recorded base marker", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "api.ts": "part\n" });
  await commitAll(p.worktreePath, "Part");
  await h.land(p.id);
  const tip = h.service.get(h.card.id).verifiedTip;
  writeFiles(h.repo, { "api.ts": "base\n" });
  const base = await commitAll(h.repo, "Conflicting base");
  expect((await gitCommand(h.card.worktreePath ?? "", ["merge", "--no-edit", base])).exitCode).toBe(
    1,
  );
  const store = assemblyStore(h.db);
  store.saveWorkspace(h.card.id, { ...store.workspace(h.card.id), merging: base });
  const landing = store.enqueue(h.card.id, null);
  store.saveLanding(landing.id, { status: "running", tipBefore: tip });
  await h.restart();
  expect(h.log()[0]?.status).toBe("conflict");
  expect(await mergingCommit(h.card.worktreePath ?? "")).toBeNull();
  expect(await headOf(h.card.worktreePath ?? "")).toBe(tip);
  expect(await headOf(h.repo)).toBe(base);
});

test("pause stops lazy sync, dirty work is untouched, and overlap warnings wake nobody", async () => {
  const h = await harness();
  const a = await h.part("API");
  const b = await h.part("UI");
  writeFiles(a.worktreePath, { "api.ts": "API\n" });
  await commitAll(a.worktreePath, "API");
  writeFiles(b.worktreePath, { "api.ts": "UI\n" });
  await h.tasks.send(a.id, "Work");
  await h.tasks.send(b.id, "Work");
  h.sessions.finish(a.sessionId, "cancelled");
  await h.service.idle();
  h.sessions.finish(b.sessionId, "cancelled");
  await h.service.idle();
  expect(h.service.get(h.card.id).overlaps).toHaveLength(1);
  await h.land(a.id);
  const session = getTaskSession(h.db, b.id);
  if (!session) throw new Error("Missing session");
  const before = await headOf(b.worktreePath);
  await h.service.update(h.card.id, {
    expectedRevision: h.service.get(h.card.id).revision,
    paused: true,
  });
  expect(await h.service.beforeTurn(session, false)).toContain("both change");
  expect(await headOf(b.worktreePath)).toBe(before);
  await h.service.update(h.card.id, {
    expectedRevision: h.service.get(h.card.id).revision,
    paused: false,
  });
  expect(await h.service.beforeTurn(session, false)).toContain("Integrated work is waiting");
  expect(readFileSync(join(b.worktreePath, "api.ts"), "utf8")).toBe("UI\n");
  expect(h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM room_wakes").get()?.n).toBe(0);
});

test("approval covers only the held resolution and leaves a later changed head for review", async () => {
  const h = await harness();
  const a = await h.part("API");
  const b = await h.part("UI");
  writeFiles(a.worktreePath, { "api.ts": "API\n" });
  await commitAll(a.worktreePath, "API");
  writeFiles(b.worktreePath, { "api.ts": "UI\n" });
  await commitAll(b.worktreePath, "UI");
  await h.land(a.id);
  await gitOk(b.worktreePath, ["merge", "-s", "ours", "--no-edit", h.card.branch ?? ""]);
  await h.land(b.id);
  expect(h.log()[0]?.status).toBe("held_resolution");
  writeFiles(b.worktreePath, { "extra.ts": "changed after hold\n" });
  await commitAll(b.worktreePath, "New head");
  await expect(
    h.service.approve(h.card.id, b.id, {
      landingId: h.log()[0]?.id ?? 0,
      partHead: h.log()[0]?.partHead ?? "",
    }),
  ).rejects.toThrow("changed");
  await h.land(b.id);
  await h.service.approve(h.card.id, b.id, {
    landingId: h.log()[0]?.id ?? 0,
    partHead: h.log()[0]?.partHead ?? "",
  });
  await h.service.idle();
  expect(h.log()[0]?.status).toBe("landed");
  expect(getTask(h.db, b.id)?.attention).toBeNull();
});

test("approval rejects an older held landing even when its part head is unchanged", async () => {
  const h = await harness();
  const a = await h.part("API");
  const b = await h.part("UI");
  writeFiles(a.worktreePath, { "api.ts": "API\n" });
  await commitAll(a.worktreePath, "API");
  writeFiles(b.worktreePath, { "api.ts": "UI\n" });
  await commitAll(b.worktreePath, "UI");
  await h.land(a.id);
  await gitOk(b.worktreePath, ["merge", "-s", "ours", "--no-edit", h.card.branch ?? ""]);
  await h.land(b.id);
  const earlier = h.log()[0];
  if (!earlier?.partHead) throw new Error("Missing held landing");
  await h.land(b.id);
  const latest = h.log()[0];
  expect(latest?.partHead).toBe(earlier.partHead);
  await expect(
    h.service.approve(h.card.id, b.id, {
      landingId: earlier.id,
      partHead: earlier.partHead,
    }),
  ).rejects.toThrow("changed");
  expect(assemblyStore(h.db).part(b.id)?.approvedMerges).toEqual([]);
  expect(h.log()[0]?.status).toBe("held_resolution");
});

test("approval holds queued prompts and refuses a HEAD changed while reading the resolution", async () => {
  const h = await harness();
  const a = await h.part("API");
  const b = await h.part("UI");
  writeFiles(a.worktreePath, { "api.ts": "API\n" });
  await commitAll(a.worktreePath, "API");
  writeFiles(b.worktreePath, { "api.ts": "UI\n" });
  await commitAll(b.worktreePath, "UI");
  await h.land(a.id);
  await gitOk(b.worktreePath, ["merge", "-s", "ours", "--no-edit", h.card.branch ?? ""]);
  await h.land(b.id);
  const held = h.log()[0];
  const session = getTaskSession(h.db, b.id);
  if (!held?.partHead || !session) throw new Error("Missing held resolution");
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const read = assemblyGit.remergeDiff;
  const inspection = spyOn(assemblyGit, "remergeDiff").mockImplementation(async (...args) => {
    entered.resolve();
    await release.promise;
    return read(...args);
  });
  const approval = h.service.approve(h.card.id, b.id, {
    landingId: held.id,
    partHead: held.partHead,
  });
  const result = Promise.allSettled([approval]);
  let dispatched = false;
  let prompt: Promise<void> | undefined;
  try {
    await entered.promise;
    prompt = h.service.beforeTurn(session, false).then(() => {
      dispatched = true;
    });
    await Bun.sleep(30);
    expect(dispatched).toBe(false);
    writeFiles(b.worktreePath, { "after-review.ts": "new work\n" });
    await commitAll(b.worktreePath, "Change while approval reads git");
  } finally {
    release.resolve();
    await result;
    await prompt;
    inspection.mockRestore();
  }
  const outcome = (await result)[0];
  expect(outcome?.status).toBe("rejected");
  if (outcome?.status === "rejected") expect(String(outcome.reason)).toContain("changed");
  expect(assemblyStore(h.db).part(b.id)?.approvedMerges).toEqual([]);
  expect(dispatched).toBe(true);
});

test("a capped resolution reports every omitted integration line", async () => {
  const h = await harness();
  const a = await h.part("API");
  const b = await h.part("UI");
  writeFiles(a.worktreePath, {
    "api.ts": `${Array.from({ length: 107 }, (_, i) => `API line ${i}`).join("\n")}\n`,
  });
  await commitAll(a.worktreePath, "API");
  writeFiles(b.worktreePath, { "api.ts": "UI\n" });
  await commitAll(b.worktreePath, "UI");
  await h.land(a.id);
  await gitOk(b.worktreePath, ["merge", "-s", "ours", "--no-edit", h.card.branch ?? ""]);
  await h.land(b.id);
  const landing = h.log()[0];
  expect(landing?.status).toBe("held_resolution");
  expect(landing?.droppedLinesTruncated).toBe(true);
  expect(landing?.droppedLinesOmitted).toBe(7);
  expect(landing?.droppedLines.flatMap((entry) => entry.lines)).toHaveLength(100);
});

test("consent is rechecked after waiting for a running landing, without partially applying an edit", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "api-new.ts": "API\n" });
  await commitAll(p.worktreePath, "API");
  const check = controlledCheck(h, "wait");
  await h.service.land(h.card.id, p.id, h.consent());
  await until(() => check.runs() > 0);
  const reviewed = h.service.get(h.card.id);
  const changes = Promise.allSettled([
    h.service.update(h.card.id, {
      expectedRevision: reviewed.revision,
      checksMode: "none",
      paused: true,
      contract: "Must not replace the contract",
    }),
    h.service.finish(h.card.id, { way: "merge", expectedTip: reviewed.verifiedTip }),
    h.service.finish(h.card.id, { way: "pull_request", expectedTip: reviewed.verifiedTip }),
  ]);
  check.set("pass");
  const results = await changes;
  for (const result of results) {
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") expect(String(result.reason)).toContain("changed");
  }
  const current = h.service.get(h.card.id);
  expect(current.verifiedTip).not.toBe(reviewed.verifiedTip);
  expect(current.contract).toBe(reviewed.contract);
  expect(current.paused).toBe(false);
  expect(current.checksMode).toBe("combined");
  expect(await headOf(h.repo)).toBe(reviewed.verifiedTip);
});

test("task and dependency changes version assembly snapshots before any later announcement", async () => {
  const h = await harness();
  const p = await h.part("API");
  const before = h.service.get(h.card.id);
  h.db.query("UPDATE tasks SET status='working' WHERE id=?1").run(p.id);
  const working = h.service.get(h.card.id);
  expect(working.parts[0]?.state).toBe("working");
  expect(working.revision).toBeGreaterThan(before.revision);
  const store = assemblyStore(h.db);
  store.savePart(p.id, { excluded: true });
  const excluded = h.service.get(h.card.id);
  expect(excluded.parts[0]?.state).toBe("excluded");
  expect(excluded.revision).toBeGreaterThan(working.revision);
});

test("Exclude revalidates consent after waiting for a landing", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  const check = controlledCheck(h, "wait");
  await h.service.land(h.card.id, p.id, h.consent());
  await until(() => check.runs() === 1);
  const reviewed = h.service.get(h.card.id);
  const result = h.service.exclude(h.card.id, p.id, { expectedRevision: reviewed.revision }).then(
    () => null,
    (error: unknown) => error,
  );
  try {
    await h.service.update(h.card.id, {
      expectedRevision: reviewed.revision,
      contract: "Newer contract",
    });
  } finally {
    check.set("pass");
  }
  expect(await result).toMatchObject({ status: 409 });
  await h.service.idle();
  expect(h.service.get(h.card.id).parts[0]?.excluded).toBe(false);
  expect(h.log()[0]?.status).toBe("landed");
});

test("assembly frames carry the final revision after updating the card", async () => {
  const h = await harness();
  const p = await h.part("API");
  const frames: Assembly[] = [];
  const off = h.bus.on("assembly.updated", ({ assembly }) => frames.push(assembly));
  try {
    const result = await h.service.exclude(h.card.id, p.id, {
      expectedRevision: h.service.get(h.card.id).revision,
    });
    expect(frames.at(-1)).toEqual(result);
  } finally {
    off();
  }
});

test("git display updates keep assembly and task consent on their own channel", async () => {
  const h = await harness();
  const part = await h.part("API");
  const reviewed = h.service.get(h.card.id);
  const gitFrames: Array<{ taskId: string; git: TaskGit | null }> = [];
  const offGit = h.bus.on("task.git.updated", (frame) => gitFrames.push(frame));
  const frames: Assembly[] = [];
  const off = h.bus.on("assembly.updated", ({ assembly }) => frames.push(assembly));
  try {
    for (const taskId of [h.card.id, part.id]) {
      const before = getTask(h.db, taskId);
      for (const uncommitted of [1, 2, 0]) {
        h.tasks.setGit(taskId, {
          git: {
            state: "committed",
            uncommitted,
            unpushed: 1,
            behind: 2,
            pushed: false,
            remote: null,
          },
        });
        expect(getTask(h.db, taskId)?.git?.uncommitted).toBe(uncommitted);
        expect(getTask(h.db, taskId)?.revision).toBe(before?.revision);
        expect(h.service.get(h.card.id)).toEqual(reviewed);
      }
      for (const state of ["open", "closed", "merged"] as const) {
        h.tasks.setGit(taskId, {
          pullRequest: {
            provider: "github",
            number: 23,
            url: "https://github.com/test/app/pull/23",
            repo: "test/app",
            base: "main",
            title: "Reviewed change",
            state,
          },
        });
        expect(getTask(h.db, taskId)?.pullRequest?.state).toBe(state);
        expect(getTask(h.db, taskId)?.revision).toBe(before?.revision);
        expect(h.service.get(h.card.id)).toEqual(reviewed);
      }
    }
    expect(frames).toHaveLength(0);
    expect(gitFrames).toHaveLength(12);
    expect(gitFrames.at(-1)?.taskId).toBe(part.id);
    h.tasks.setByAssembly(part.id, { activity: "Reading files" });
    expect(h.service.get(h.card.id).revision).toBe(reviewed.revision);
    expect(h.service.get(h.card.id).parts).toEqual(reviewed.parts);
    expect(frames.at(-1)?.revision).toBe(reviewed.revision);
    const paused = await h.service.update(h.card.id, {
      expectedRevision: reviewed.revision,
      paused: true,
    });
    expect(paused.paused).toBe(true);
    expect(paused.revision).toBeGreaterThan(reviewed.revision);
    await expect(
      h.service.update(h.card.id, {
        expectedRevision: reviewed.revision,
        contract: "Stale contract",
      }),
    ).rejects.toMatchObject({ status: 409 });
  } finally {
    off();
    offGit();
  }
});

test("Finish preview reads new commits without changing assembly consent", async () => {
  const h = await harness();
  const part = await h.part("API");
  writeFiles(part.worktreePath, { "feature.ts": "export const feature = true;\n" });
  await commitAll(part.worktreePath, "Add feature");
  await h.land(part.id);
  const frames: Assembly[] = [];
  const off = h.bus.on("assembly.updated", ({ assembly }) => frames.push(assembly));
  try {
    const before = h.service.get(h.card.id);
    expect((await h.service.finishPreview(h.card.id)).merge.blocked).toBeNull();
    expect(h.service.get(h.card.id).revision).toBe(before.revision);
    expect(frames).toHaveLength(0);
    writeFiles(part.worktreePath, { "followup.ts": "export const followup = true;\n" });
    await commitAll(part.worktreePath, "Add a followup");
    expect((await h.service.finishPreview(h.card.id)).merge.blocked).toContain("Land or exclude");
    expect(h.service.get(h.card.id)).toEqual(before);
    expect(frames).toHaveLength(0);
  } finally {
    off();
  }
});

test("explicit branch adoption and re-land allow recovery without changing another task's branch", async () => {
  const h = await harness();
  const a = await h.part("API");
  const b = await h.part("UI");
  await gitOk(a.worktreePath, ["switch", "-c", "agent-choice"]);
  writeFiles(a.worktreePath, { "api-new.ts": "API\n" });
  await commitAll(a.worktreePath, "API");
  await h.service.adoptBranch(h.card.id, a.id, await h.service.previewAdoptBranch(h.card.id, a.id));
  expect(getTask(h.db, a.id)?.branch).toBe("agent-choice");
  await h.land(a.id);
  writeFiles(a.worktreePath, { "api-new.ts": "rewritten\n" });
  await gitOk(a.worktreePath, ["commit", "-a", "--amend", "--no-edit"]);
  await h.land(a.id);
  expect(getTask(h.db, a.id)?.attention?.kind).toBe("landing");
  await h.service.reland(h.card.id, a.id, h.consent());
  await h.service.idle();
  expect(assemblyStore(h.db).part(a.id)?.landedSha).toBeNull();
  expect(h.log()[0]?.status).toBe("conflict");
  expect(getTask(h.db, b.id)?.branch).toBe(b.branch);
});

test("setup reruns after a manifest landing and an archive waits for its completion", async () => {
  const h = await harness();
  const p = await h.part("API");
  const control = controlledCheck(h, "wait");
  const script = join(h.dataDir, "setup.cjs");
  const runs = join(h.dataDir, "setup-runs");
  writeFileSync(script, `require('node:fs').writeFileSync(${JSON.stringify(runs)}, 'done')`);
  h.db
    .query("UPDATE projects SET setup_command=?2 WHERE id=?1")
    .run(h.project.id, `"${process.execPath}" "${script}"`);
  writeFiles(p.worktreePath, { "package.json": "{}\n" });
  await commitAll(p.worktreePath, "Manifest");
  await h.service.land(h.card.id, p.id, h.consent());
  await until(() => control.runs() === 1);
  let archived = false;
  const work = h.tasks.archive(h.card.id).then(() => {
    archived = true;
  });
  expect(archived).toBe(false);
  control.set("pass");
  await work;
  expect(readFileSync(runs, "utf8")).toBe("done");
  expect(getTask(h.db, p.id)?.archivedAt).not.toBeNull();
  expect(h.log()[0]?.status).toBe("landed");
});

test.each([false, true])(
  "restore keeps the assembly detached and restores its parts (missing folder: %s)",
  async (missingFolder) => {
    const h = await harness();
    const part = await h.part("Retained part");
    writeFiles(part.worktreePath, { "draft.txt": "Keep this unsaved work\n" });
    await h.tasks.archive(h.card.id);
    const saved = getTask(h.db, h.card.id);
    if (!saved?.worktreePath) throw new Error("Missing assembly folder");
    if (missingFolder) rmSync(saved.worktreePath, { recursive: true, force: true });
    const restored = await h.tasks.restore(saved.id, saved.revision);
    expect(restored.archivedAt).toBeNull();
    expect(getTask(h.db, part.id)?.archivedAt).toBeNull();
    expect(readFileSync(join(part.worktreePath, "draft.txt"), "utf8")).toBe(
      "Keep this unsaved work\n",
    );
    expect(await headOf(saved.worktreePath)).toBe(h.service.get(saved.id).verifiedTip);
    expect(
      (await gitCommand(saved.worktreePath, ["symbolic-ref", "--quiet", "HEAD"])).exitCode,
    ).not.toBe(0);
    expect((await gitOk(h.repo, ["rev-parse", saved.branch ?? ""])).trim()).toBe(
      h.service.get(saved.id).verifiedTip,
    );
  },
);

test.each(["head", "branch", "pointer"])(
  "restore refuses an assembly with a changed %s without restoring its parts",
  async (changed) => {
    const h = await harness();
    const part = await h.part("Retained part");
    await h.tasks.archive(h.card.id);
    const saved = getTask(h.db, h.card.id);
    if (!saved?.worktreePath || !saved.branch) throw new Error("Missing assembly workspace");
    if (changed === "head") {
      writeFiles(saved.worktreePath, { "foreign.txt": "Other work\n" });
      await commitAll(saved.worktreePath, "Other work");
    } else if (changed === "branch") {
      await gitOk(h.repo, ["branch", "-D", saved.branch]);
    } else {
      writeFileSync(
        join(saved.worktreePath, ".git"),
        readFileSync(join(part.worktreePath, ".git")),
      );
    }
    await expect(h.tasks.restore(saved.id, saved.revision)).rejects.toMatchObject({ status: 409 });
    expect(getTask(h.db, saved.id)?.archivedAt).not.toBeNull();
    expect(getTask(h.db, part.id)?.archivedAt).not.toBeNull();
    expect(h.service.get(saved.id).verifiedTip).toBe(h.card.baseSha ?? "");
  },
);

test("older git holds agent resolutions but trusts Vataha's clean sync and explicit approval", async () => {
  const h = await harness();
  const a = await h.part("API");
  const b = await h.part("UI");
  const c = await h.part("Orders");
  writeFiles(a.worktreePath, { "api.ts": "API\n" });
  await commitAll(a.worktreePath, "API");
  writeFiles(b.worktreePath, { "ui.ts": "UI\n" });
  await commitAll(b.worktreePath, "UI");
  writeFiles(c.worktreePath, { "api.ts": "Orders\n" });
  await commitAll(c.worktreePath, "Orders");
  await h.land(a.id);
  const capability = spyOn(assemblyGit, "hasRemergeDiff").mockResolvedValue(false);
  try {
    await h.land(b.id);
    expect(h.log()[0]?.status).toBe("landed");
    expect(assemblyStore(h.db).part(b.id)?.approvedMerges).toHaveLength(1);
    await gitOk(c.worktreePath, ["merge", "-s", "ours", "--no-edit", h.card.branch ?? ""]);
    await h.land(c.id);
    expect(h.log()[0]?.status).toBe("held_resolution");
    expect(h.log()[0]?.detail).toBe("This conflict can't be checked automatically — review it");
    await h.service.approve(h.card.id, c.id, {
      landingId: h.log()[0]?.id ?? 0,
      partHead: h.log()[0]?.partHead ?? "",
    });
    await h.service.idle();
    expect(h.log()[0]?.status).toBe("landed");
  } finally {
    capability.mockRestore();
  }
});

test("startup recovery refuses new part turns until its merge and base check have settled", async () => {
  const h = await harness();
  const p = await h.part("API");
  const control = controlledCheck(h, "wait");
  const store = assemblyStore(h.db);
  const saved = store.assembly(h.card.id);
  store.saveAssembly(h.card.id, { tipCheck: { ...saved.tipCheck, status: "running" } });
  const recovery = h.service.recover();
  try {
    await until(() => control.runs() === 1);
    await expect(h.tasks.send(p.id, "Start while recovery runs")).rejects.toThrow("recovering");
  } finally {
    control.set("pass");
    await recovery;
  }
});

test("unrelated recent worktrees cannot crowd assembly parts out of overlap detection", async () => {
  const h = await harness();
  const a = await h.part("API");
  const b = await h.part("UI");
  writeFiles(a.worktreePath, { "api.ts": "API\n" });
  writeFiles(b.worktreePath, { "api.ts": "UI\n" });
  for (let index = 0; index < OVERLAP_MAX_TASKS; index++) {
    const task = await h.tasks.create({ projectId: h.project.id, prompt: `Unrelated ${index}` });
    h.db
      .query(
        "UPDATE tasks SET status='review',worktree_path=?2,base_sha=?3,updated_at=?4 WHERE id=?1",
      )
      .run(task.id, join(h.dataDir, `unavailable-${index}`), h.card.baseSha, Date.now() + 60_000);
  }
  await h.tasks.send(a.id, "Work");
  await h.tasks.send(b.id, "Work");
  h.sessions.finish(a.sessionId, "cancelled");
  await h.service.idle();
  expect(h.service.get(h.card.id).overlaps).toHaveLength(1);
});

test("landing revisions order equal-time corrections in the log, part view and live frames", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "API");
  const frames: Landing[] = [];
  const off = h.bus.on("landing.updated", ({ landing }) => frames.push(landing));
  try {
    await h.land(p.id);
  } finally {
    off();
  }
  expect(frames.length).toBeGreaterThan(2);
  for (let index = 1; index < frames.length; index++)
    expect(frames[index]?.revision).toBeGreaterThan(frames[index - 1]?.revision ?? 0);
  const last = h.log()[0];
  if (!last) throw new Error("Missing landing");
  const clock = spyOn(Date, "now").mockReturnValue(last.createdAt - 1000);
  try {
    const store = assemblyStore(h.db);
    const first = store.saveLanding(last.id, { detail: "First correction" });
    const second = store.saveLanding(last.id, { detail: "Second correction" });
    expect(second.revision).toBeGreaterThan(first.revision);
    expect(h.service.get(h.card.id).parts[0]?.lastLanding?.revision).toBe(second.revision);
    expect(h.log()[0]?.revision).toBe(second.revision);
  } finally {
    clock.mockRestore();
  }
  const beforeDelete = h.log()[0]?.revision ?? 0;
  await h.tasks.remove(p.id);
  expect(h.log()[0]?.partId).toBeNull();
  expect(h.log()[0]?.revision).toBeGreaterThan(beforeDelete);
});

test("SQL directives inside diff hunks cannot hide dropped integration lines", async () => {
  const h = await harness();
  const a = await h.part("Protected query");
  const b = await h.part("Other query");
  writeFiles(a.worktreePath, { "api.ts": "-- name: ProtectedQuery :one\nSELECT 1;\n" });
  await commitAll(a.worktreePath, "Protected query");
  writeFiles(b.worktreePath, { "api.ts": "-- name: OurQuery :one\nSELECT 1;\n" });
  await commitAll(b.worktreePath, "Other query");
  await h.land(a.id);
  const tip = h.service.get(h.card.id).verifiedTip;
  expect((await gitCommand(b.worktreePath, ["merge", "--no-edit", tip])).exitCode).toBe(1);
  writeFiles(b.worktreePath, { "api.ts": "-- name: OurQuery :one\nSELECT 1;\n" });
  const sha = await commitAll(b.worktreePath, "Drop protected directive");
  expect(assemblyGit.inspectResolution(await assemblyGit.remergeDiff(b.worktreePath, sha))).toEqual(
    {
      inspected: true,
      drops: [{ path: "api.ts", lines: ["-- name: ProtectedQuery :one"] }],
    },
  );
  await h.land(b.id);
  expect(h.log()[0]?.status).toBe("held_resolution");
  expect(h.service.get(h.card.id).verifiedTip).toBe(tip);
});

for (const { manual, driverName } of [
  { manual: false, driverName: "ours" },
  { manual: true, driverName: "ours" },
  ...["custom-text", "custom-binary", "custom-union"].map((driverName) => ({
    manual: false,
    driverName,
  })),
]) {
  test(`custom merge drivers (${driverName}) are held before ${manual ? "remerge inspection" : "automatic sync"}`, async () => {
    const h = await harness(null, [], { "audit.txt": "base\n" });
    const a = await h.part("Protected integration");
    const b = await h.part("Custom driver");
    writeFiles(a.worktreePath, { "api.ts": "PROTECTED\n", "audit.txt": "PROTECTED_AUDIT\n" });
    await commitAll(a.worktreePath, "Integrated work");
    const driver = join(h.dataDir, "ours.cjs");
    const marker = join(h.dataDir, "driver-ran");
    writeFileSync(driver, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');`);
    await gitOk(h.repo, [
      "config",
      `merge.${driverName}.driver`,
      `"${process.execPath}" "${driver}"`,
    ]);
    writeFiles(b.worktreePath, {
      ".gitattributes": `api.ts merge=${driverName}\n`,
      "api.ts": "OURS\n",
      ...(manual ? { "audit.txt": "OUR_AUDIT\n" } : {}),
    });
    await commitAll(b.worktreePath, "Part with custom driver");
    await h.land(a.id);
    const tip = h.service.get(h.card.id).verifiedTip;
    if (manual) {
      expect((await gitCommand(b.worktreePath, ["merge", "--no-edit", tip])).exitCode).toBe(1);
      writeFiles(b.worktreePath, { "audit.txt": "OUR_AUDIT\nPROTECTED_AUDIT\n" });
      await commitAll(b.worktreePath, "Keep ordinary conflict sides");
      rmSync(marker);
    }
    const head = await headOf(b.worktreePath);
    await h.land(b.id);
    expect(h.service.get(h.card.id).verifiedTip).toBe(tip);
    expect(await headOf(b.worktreePath)).toBe(head);
    expect(h.log()[0]?.detail).toContain("merge driver");
    expect(getTask(h.db, b.id)?.attention?.kind).toBe("landing");
    expect(existsSync(marker)).toBe(false);
  });
}

test("queued Update from base rechecks consent after a part advances the tip", async () => {
  const h = await harness();
  const p = await h.part("Part before base");
  writeFiles(p.worktreePath, { "part.txt": "part\n" });
  await commitAll(p.worktreePath, "Part work");
  writeFiles(h.repo, { "base.txt": "base\n" });
  await commitAll(h.repo, "Base work");
  const control = controlledCheck(h, "wait");
  await h.service.land(h.card.id, p.id, h.consent());
  await until(() => control.runs() === 1);
  const reviewed = h.service.get(h.card.id);
  try {
    await h.service.updateBase(h.card.id, {
      expectedRevision: reviewed.revision,
      expectedTip: reviewed.verifiedTip,
    });
  } finally {
    control.set("pass");
  }
  await h.service.idle();
  const part = h.log().find((entry) => entry.partId === p.id);
  expect(part?.status).toBe("landed");
  expect(h.log().find((entry) => entry.kind === "base")?.status).toBe("refused");
  expect(h.service.get(h.card.id).verifiedTip).toBe(part?.tipAfter ?? "");
});

for (const action of ["land", "reland", "adoptBranch", "startAnyway"] as const) {
  test(`${action} rechecks reviewed consent after waiting for a running check`, async () => {
    const h = await harness();
    const a = await h.part("Checking part");
    const b = await h.part("Reviewed part");
    writeFiles(a.worktreePath, { "checking.txt": "checked\n" });
    await commitAll(a.worktreePath, "Checked work");
    writeFiles(b.worktreePath, { "reviewed.txt": "reviewed\n" });
    await commitAll(b.worktreePath, "Reviewed work");
    const control = controlledCheck(h, "wait");
    await h.service.land(h.card.id, a.id, h.consent());
    await until(() => control.runs() > 0);
    const input = {
      ...h.consent(),
      expectedBranch: b.branch ?? "",
      partHead: (await headOf(b.worktreePath)) ?? "",
    };
    const before = assemblyStore(h.db).part(b.id);
    const pending = h.service[action](h.card.id, b.id, input).then(
      () => null,
      (error: unknown) => error,
    );
    control.set("pass");
    const failure = await pending;
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).toContain("changed");
    expect(assemblyStore(h.db).part(b.id)).toEqual(before);
    expect(h.log().filter((entry) => entry.partId === b.id)).toEqual([]);
  });
}

test("Adopt branch is bound to both the reviewed branch name and HEAD", async () => {
  const h = await harness();
  const p = await h.part("Branch drift");
  await gitOk(p.worktreePath, ["switch", "-c", "reviewed"]);
  const input = await h.service.previewAdoptBranch(h.card.id, p.id);
  await gitOk(p.worktreePath, ["switch", "-c", "different"]);
  await expect(h.service.adoptBranch(h.card.id, p.id, input)).rejects.toThrow(
    "branch or commit changed",
  );
  await gitOk(p.worktreePath, ["switch", "reviewed"]);
  writeFiles(p.worktreePath, { "new.txt": "unreviewed\n" });
  await commitAll(p.worktreePath, "Unreviewed head");
  await expect(h.service.adoptBranch(h.card.id, p.id, input)).rejects.toThrow(
    "branch or commit changed",
  );
  expect(getTask(h.db, p.id)?.branch).toBe(p.branch);
});

test("queued Update from base retains consent across restart and rejects later edits", async () => {
  const h = await harness();
  await h.service.update(h.card.id, {
    expectedRevision: h.service.get(h.card.id).revision,
    paused: true,
  });
  writeFiles(h.repo, { "base.txt": "new base\n" });
  await commitAll(h.repo, "Base work");
  const consent = h.consent();
  await h.service.updateBase(h.card.id, consent);
  const queued = h.log()[0];
  if (!queued) throw new Error("Missing queue entry");
  expect(assemblyStore(h.db).baseConsent(queued.id)).toMatchObject(consent);
  await h.restart();
  await h.service.update(h.card.id, {
    expectedRevision: h.service.get(h.card.id).revision,
    paused: false,
  });
  await h.service.idle();
  expect(h.log()[0]?.status).toBe("refused");
  expect(h.service.get(h.card.id).verifiedTip).toBe(consent.expectedTip);
});
