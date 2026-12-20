import { afterEach, expect, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { cloneInputSchema, cloneJobSchema } from "@shared/clone";
import { projectSchema } from "@shared/contracts";
import { pullRequestDraft } from "@shared/pull-request";
import { worktreeSchema } from "@shared/worktrees";
import { apiOf } from "../config/test-api";
import { makeTempDir, startTestCore } from "../testing";
import { cloneProgress } from "./clone";
import { ensureWorktree, gitOk, headOf } from "./git";
import { makeRepo } from "./test-repo";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function keep(path: string) {
  cleanups.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test("PR prefill links only an explicit issue and clone progress reveals no raw stderr", () => {
  expect(
    pullRequestDraft({ title: " Fix login ", prompt: "Fix the cookie", issueNumber: 42 }),
  ).toEqual({ title: "Fix login", body: "Fix the cookie\n\nCloses #42" });
  expect(pullRequestDraft({ title: "Fix #42", prompt: "Discuss #42" }).body).toBe("Discuss #42");
  expect(cloneProgress("https://secret@example.invalid Receiving objects: 35% (7/20)\r")).toBe(
    "Receiving objects: 35%",
  );
  expect(cloneProgress("fatal: secret credential")).toBeNull();
  for (const source of [
    "--upload-pack=bad",
    "ext::bad",
    "https://user:secret@example.invalid/repo",
    "https://example.invalid/r?token=secret",
  ]) {
    expect(cloneInputSchema.safeParse({ source, path: "/tmp/new-repo" }).success).toBe(false);
  }
});

test("worktree removal refuses stale consent, dirty files and external folders, retaining branches", async () => {
  const repo = keep(await makeRepo());
  const outside = join(keep(makeTempDir()), "external");
  const core = await startTestCore();
  cleanups.push(() => core.dispose());
  const api = apiOf(core);
  projectSchema.parse(await api.post("/api/projects", { path: repo }, 201));
  const owned = join(core.config.dataDir, "worktrees", "orphan");
  const base = await headOf(repo);
  if (!base) throw new Error("Fixture has no commit");
  await ensureWorktree(repo, owned, "vataha/orphan", base);
  await ensureWorktree(repo, outside, "external", base);
  await api.post("/api/projects", { path: outside }, 201);
  const list = worktreeSchema.array().parse(await api.get("/api/worktrees"));
  expect(list).toHaveLength(3);
  const orphan = list.find((row) => row.path === owned);
  expect(orphan?.state).toBe("orphaned");
  expect(list.find((row) => row.path === outside)?.removable).toBe(false);
  const body = {
    projectId: orphan?.projectId ?? "",
    path: owned,
    expectedRevision: orphan?.revision ?? 0,
    expectedHead: base,
    expectedBranch: "vataha/orphan",
  };
  expect(
    await api.refused(
      "POST",
      "/api/worktrees/remove",
      { ...body, expectedRevision: body.expectedRevision + 1 },
      409,
    ),
  ).toContain("changed since");
  writeFileSync(join(owned, "unsaved.txt"), "keep me");
  expect(await api.refused("POST", "/api/worktrees/remove", body, 409)).toContain("uncommitted");
  expect(existsSync(join(owned, "unsaved.txt"))).toBe(true);
  rmSync(join(owned, "unsaved.txt"));
  await gitOk(owned, ["switch", "-c", "changed-branch"]);
  expect(await api.refused("POST", "/api/worktrees/remove", body, 409)).toContain(
    "worktree changed",
  );
  await gitOk(owned, ["switch", "vataha/orphan"]);
  await api.post("/api/worktrees/remove", body, 204);
  expect(existsSync(owned)).toBe(false);
  expect((await gitOk(repo, ["rev-parse", "refs/heads/vataha/orphan"])).trim()).toBe(base);
  expect(
    await api.refused("POST", "/api/worktrees/remove", { ...body, path: outside }, 409),
  ).toContain("Only an orphaned");
});

test("cancelling a stalled clone stops git and keeps the destination", async () => {
  const destination = join(keep(makeTempDir()), "cancelled-clone");
  const connected = Promise.withResolvers<void>();
  // Accept TCP but never complete TLS, so git remains in a cancellable network operation.
  const remote = Bun.listen({
    hostname: "127.0.0.1",
    port: 5843,
    socket: {
      open() {
        connected.resolve();
      },
      data() {
        /* Intentionally stalled TLS handshake. */
      },
    },
  });
  cleanups.push(() => remote.stop(true));
  const core = await startTestCore();
  cleanups.push(() => core.dispose());
  const api = apiOf(core);
  const first = cloneJobSchema.parse(
    await api.post(
      "/api/clones",
      {
        source: `https://127.0.0.1:${remote.port}/repo.git`,
        path: destination,
      },
      201,
    ),
  );
  await Promise.race([
    connected.promise,
    Bun.sleep(3_000).then(() => {
      throw new Error("git did not connect to the test server");
    }),
  ]);
  const current = cloneJobSchema.parse(await api.get(`/api/clones/${first.id}`));
  const stopped = cloneJobSchema.parse(
    await api.post(`/api/clones/${first.id}/cancel`, {
      expectedRevision: current.revision,
    }),
  );
  expect(stopped.state).toBe("cancelled");
  expect(stopped.project).toBeNull();
  expect(existsSync(destination)).toBe(true);
  expect(stopped.error).toContain("partial files remain");
});

test("clone adds a local repository, refuses existing destinations, and guards cancellation", async () => {
  const repo = keep(await makeRepo());
  const destination = join(keep(makeTempDir()), "clone");
  const core = await startTestCore();
  cleanups.push(() => core.dispose());
  const api = apiOf(core);
  const input = { source: pathToFileURL(repo).href, path: destination };
  const first = cloneJobSchema.parse(await api.post("/api/clones", input, 201));
  expect(
    await api.refused("POST", `/api/clones/${first.id}/cancel`, { expectedRevision: -1 }, 400),
  ).toContain("expectedRevision");
  let job = first;
  const deadline = Date.now() + 10_000;
  while (job.state === "cloning" && Date.now() < deadline) {
    await Bun.sleep(10);
    job = cloneJobSchema.parse(await api.get(`/api/clones/${first.id}`));
  }
  expect(job.state).toBe("completed");
  expect(job.project?.path).toBe(destination);
  expect(existsSync(join(destination, "README.md"))).toBe(true);
  expect(await api.refused("POST", "/api/clones", input, 409)).toContain(
    "destination already exists",
  );
  expect(
    await api.refused(
      "POST",
      `/api/clones/${first.id}/cancel`,
      { expectedRevision: first.revision },
      409,
    ),
  ).toContain("changed since");
});
