import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { REVISION_CONFLICT } from "@shared/revision";
import { z } from "zod";
import { getTask } from "../db/rows";
import { bunChildArgs } from "../platform/bun-child";
import { OWN_PROCESS_GROUP, stopOnCoreExit, stopProcessTree } from "../platform/process";
import { createFakeSessions } from "../tasks/fake-sessions";
import { makeTempDir, startTestCore } from "../testing";
import { gitOk, headOf } from "../workspaces/git";

const fixtureSchema = z.object({
  dataDir: z.string(),
  repo: z.string(),
  assemblyId: z.string(),
  partId: z.string(),
  dependentId: z.string(),
  head: z.string(),
  branch: z.string(),
  protectedTip: z.string(),
  guarded: z.boolean(),
});

const coverage = process.platform === "win32" ? "sampled" : "every";

for (const kind of [
  "part",
  "base",
  "sql",
  "driver-sync",
  "driver-resolution",
  "symlink",
  "ignored-output",
  "queued-base",
] as const) {
  test(`process-crash sweep recovers ${coverage} persisted ${kind} landing checkpoint`, async () => {
    let checkpoints: string[] = [];
    let recovered = 0;
    // Target 0 records the real path. Each following process dies at the next write on it.
    for (let target = 0; target <= checkpoints.length; target++) {
      // Windows process startup is slow: sample first, last and every fourth checkpoint.
      // macOS/Linux still crash at every persisted checkpoint on the discovered path.
      if (
        process.platform === "win32" &&
        target > 1 &&
        target < checkpoints.length &&
        target % 4 !== 0
      )
        continue;
      const output = makeTempDir();
      let fixture: z.infer<typeof fixtureSchema> | undefined;
      try {
        const child = Bun.spawn(
          [
            process.execPath,
            ...bunChildArgs(output),
            join(import.meta.dir, "landing-crash-child.ts"),
            output,
            String(target),
            kind,
          ],
          {
            env: { ...process.env, VATAHA_DATA_DIR: output, VATAHA_FAKE_ENGINE: "1" },
            stdout: "pipe",
            stderr: "pipe",
            detached: OWN_PROCESS_GROUP,
          },
        );
        const forget = stopOnCoreExit(child);
        try {
          const [code, stderr] = await Promise.all([
            child.exited,
            new Response(child.stderr).text(),
            new Response(child.stdout).text(),
          ]);
          if (kind === "driver-resolution" && stderr) expect(stderr).toContain("merge driver");
          else expect(stderr, `${kind} checkpoint ${target}`).toBe("");
          expect(code, `${kind} checkpoint ${target}`).toBe(target === 0 ? 0 : 77);
        } finally {
          await stopProcessTree(child);
          forget();
        }
        fixture = fixtureSchema.parse(
          JSON.parse(readFileSync(join(output, "fixture.json"), "utf8")),
        );
        const trace = z
          .array(z.string())
          .parse(JSON.parse(readFileSync(join(output, "checkpoints.json"), "utf8")));
        if (target === 0) {
          checkpoints = trace;
          if (!fixture.guarded) {
            expect(checkpoints).toContain("ref advanced");
            expect(checkpoints).toContain("progress saved");
          }
          expect(checkpoints).toContain("transaction committed");
          if (!fixture.guarded) expect(checkpoints).toContain("folder detached");
        } else expect(trace).toEqual(checkpoints.slice(0, target));
        const core = await startTestCore(
          { dataDir: fixture.dataDir },
          {
            sessions: ({ db, bus }) => createFakeSessions(db, bus),
          },
        );
        try {
          await core.services.assemblies.idle();
          const assembly = core.services.assemblies.get(fixture.assemblyId);
          const baseRefused =
            kind === "base" &&
            core.db
              .query<{ detail: string }, [string]>(
                "SELECT detail FROM landings WHERE assembly_id=?1 AND kind='base' AND status='refused'",
              )
              .get(fixture.assemblyId);
          if (baseRefused) expect(baseRefused.detail).toBe(REVISION_CONFLICT);
          if (fixture.guarded || baseRefused) {
            expect(assembly.verifiedTip).toBe(fixture.protectedTip);
            expect((await gitOk(fixture.repo, ["rev-parse", fixture.branch])).trim()).toBe(
              fixture.protectedTip,
            );
            if (kind === "queued-base" && assembly.paused) {
              await core.services.assemblies.update(assembly.taskId, {
                expectedRevision: core.services.assemblies.get(assembly.taskId).revision,
                paused: false,
              });
              await core.services.assemblies.idle();
            }
            await core.services.assemblies.recover();
            await core.services.assemblies.idle();
            expect(core.services.assemblies.get(fixture.assemblyId).verifiedTip).toBe(
              fixture.protectedTip,
            );
            if (kind === "sql") {
              const held = core.db
                .query<{ dropped_lines: string }, [string]>(
                  "SELECT dropped_lines FROM landings WHERE part_id=?1 AND status='held_resolution' ORDER BY id DESC LIMIT 1",
                )
                .get(fixture.partId);
              expect(held?.dropped_lines).toContain("-- name: ProtectedQuery :one");
            }
            continue;
          }
          expect(assembly.parts.find((part) => part.taskId === fixture?.partId)?.landedSha).toBe(
            fixture.head,
          );
          expect(assembly.tipCheck.status).toBe("passed");
          expect(await headOf(assembly.folder)).toBe(assembly.verifiedTip);
          expect((await gitOk(fixture.repo, ["rev-parse", fixture.branch])).trim()).toBe(
            assembly.verifiedTip,
          );
          expect(await gitOk(fixture.repo, ["show", `${assembly.verifiedTip}:new.ts`])).toBe(
            "checked part\n",
          );
          if (kind === "base")
            expect(await gitOk(fixture.repo, ["show", `${assembly.verifiedTip}:base.ts`])).toBe(
              "checked base\n",
            );
          expect(existsSync(join(fixture.dataDir, "checked-trees.jsonl"))).toBe(true);
          const dependent = getTask(core.db, fixture.dependentId);
          expect(
            dependent?.worktreePath,
            `${kind} checkpoint ${target}: ${checkpoints[target - 1]}`,
          ).not.toBeNull();
          expect(dependent?.baseSha).not.toBeNull();
          const notifications = () =>
            core.services.rooms
              .messages(getTask(core.db, fixture?.assemblyId ?? "")?.roomId ?? "", { limit: 100 })
              .messages.filter((message) =>
                message.text.includes(
                  kind === "part" ? "Crash-tested API landed" : "Base update landed",
                ),
              );
          expect(notifications()).toHaveLength(1);
          expect(core.db.query("SELECT id FROM room_wakes").all()).toEqual([]);
          await core.services.assemblies.recover();
          await core.services.assemblies.idle();
          expect(core.services.assemblies.get(fixture.assemblyId).verifiedTip).toBe(
            assembly.verifiedTip,
          );
          expect(notifications()).toHaveLength(1);
        } finally {
          await core.stop();
          if (target > 0) recovered++;
        }
      } finally {
        if (!fixture && existsSync(join(output, "fixture.json")))
          fixture = fixtureSchema.parse(
            JSON.parse(readFileSync(join(output, "fixture.json"), "utf8")),
          );
        if (fixture) {
          rmSync(fixture.dataDir, { recursive: true, force: true });
          rmSync(fixture.repo, { recursive: true, force: true });
        }
        rmSync(output, { recursive: true, force: true });
      }
    }
    console.info(
      `[assembly crash sweep] ${kind}: ${recovered}/${checkpoints.length} persisted checkpoints recovered`,
    );
  }, 180_000);
}
