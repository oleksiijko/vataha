import { afterEach, expect, test } from "bun:test";
import { realpathSync, rmSync } from "node:fs";
import { agentSchema, projectSchema } from "@shared/contracts";
import { getProjectRevision, getTask } from "../db/rows";
import { createFakeSessions, type FakeSessions } from "../tasks/fake-sessions";
import { startTestCore } from "../testing";
import { gitOk } from "../workspaces/git";
import { commitAll, makeRepo } from "../workspaces/test-repo";
import { hostingConnections } from "./connections";
import { createGitService } from "./service";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

for (const provider of ["gitlab", "bitbucket"] as const) {
  test(`${provider}: task requests keep the upstream identity through creation, refresh and issue import`, async () => {
    const dir = realpathSync(await makeRepo());
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const host = provider === "gitlab" ? "gitlab.com" : "bitbucket.org";
    const ownBare = `${dir}-bare`;
    await gitOk(dir, ["clone", "--bare", dir, ownBare]);
    cleanups.push(() => rmSync(ownBare, { recursive: true, force: true }));
    await gitOk(dir, ["remote", "add", "origin", `https://${host}/person/app.git`]);
    await gitOk(dir, ["remote", "set-url", "--push", "origin", ownBare]);
    let sessions: FakeSessions | undefined;
    const core = await startTestCore(
      {},
      {
        sessions: ({ db, bus }) => {
          sessions = createFakeSessions(db, bus);
          return sessions;
        },
      },
    );
    cleanups.push(() => core.dispose());
    const post = async (path: string, body: object) => {
      const response = await core.api(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`Fixture creation failed: ${path}`);
      return response.json();
    };
    const ownProject = projectSchema.parse(await post("/api/projects", { path: dir }));
    const agent = agentSchema.parse(
      await post("/api/agents", { name: "Builder", engineId: "fake", autonomy: "free" }),
    );
    const created = await core.services.tasks.create({
      projectId: ownProject.id,
      agentId: agent.id,
      prompt: "Hosted change",
    });
    await core.services.tasks.start(created.id);
    for (let i = 0; i < 300 && !sessions?.prompts.length; i++) await Bun.sleep(10);
    const sessionId = sessions?.prompts[0]?.sessionId;
    if (!sessionId || !sessions) throw new Error("The fake turn did not start");
    sessions.finish(sessionId, "completed");
    const task = await core.services.git.refresh(created.id);
    const worktree = task.worktreePath;
    if (!worktree) throw new Error("The task has no worktree");
    await commitAll(worktree, "Hosted change");
    const connections = hostingConnections(core.db);
    connections.save({
      host,
      provider,
      username: provider === "bitbucket" ? "person@example.com" : "",
      token: "test-only-token",
      expectedRevision: connections.secret(host)?.revision ?? 0,
    });
    let merged = false;
    const calls: string[] = [];
    const service = createGitService({
      db: core.db,
      bus: core.bus,
      tasks: core.services.tasks,
      githubApiUrl: "http://127.0.0.1:5851",
      appOpen: () => false,
      hostingRequest: async (url, init) => {
        calls.push(`${init.method} ${url}`);
        const path = new URL(url).pathname;
        const target = path.includes(provider === "gitlab" ? "team%2Fapp" : "team/app");
        if (path.endsWith("/issues/3"))
          return Response.json({
            id: 3,
            iid: 3,
            title: "Issue",
            description: "Body",
            author: null,
            created_at: "2026-12-01",
            web_url: "https://gitlab.com/person/app/-/issues/3",
            labels: ["bug"],
          });
        if (path.endsWith("/notes")) return Response.json([]);
        if (/\/(merge_requests|pullrequests)(\/7)?$/.test(path)) {
          if (init.method === "POST") {
            const fields: unknown = JSON.parse(String(init.body));
            expect(fields).toMatchObject(
              provider === "gitlab"
                ? { target_project_id: 2, source_branch: task.branch }
                : {
                    source: { repository: { full_name: "person/app" } },
                    destination: { repository: { full_name: "team/app" } },
                  },
            );
          } else expect(target).toBe(true);
          return Response.json(
            provider === "gitlab"
              ? {
                  iid: 7,
                  web_url: `https://${host}/team/app/-/merge_requests/7`,
                  title: "Hosted change",
                  target_branch: "main",
                  state: merged ? "merged" : "opened",
                }
              : {
                  id: 7,
                  links: { html: { href: `https://${host}/team/app/pull-requests/7` } },
                  title: "Hosted change",
                  destination: { branch: { name: "main" } },
                  state: merged ? "MERGED" : "OPEN",
                },
          );
        }
        return Response.json(
          provider === "gitlab"
            ? {
                id: target ? 2 : 1,
                path_with_namespace: target ? "team/app" : "person/app",
                default_branch: "main",
                ...(target ? {} : { forked_from_project: { path_with_namespace: "team/app" } }),
              }
            : {
                full_name: target ? "team/app" : "person/app",
                mainbranch: { name: "main" },
                ...(target ? {} : { parent: { full_name: "team/app" } }),
              },
        );
      },
    });
    try {
      const draft = await service.draft(task.id);
      expect(draft.target).toBe(`${host}/team/app`);
      const revision = getTask(core.db, task.id)?.revision ?? 0;
      const before = calls.length;
      await expect(
        service.openPullRequest(task.id, { expectedRevision: revision + 1 }),
      ).rejects.toThrow("changed since");
      expect(calls).toHaveLength(before);
      await expect(
        service.openPullRequest(task.id, {
          expectedRevision: revision,
          expectedTarget: `${host}/person/app`,
        }),
      ).rejects.toThrow("upstream repository changed");
      expect(calls.some((value) => value.startsWith("POST"))).toBe(false);
      const opened = await service.openPullRequest(task.id, {
        expectedRevision: revision,
        expectedTarget: draft.target,
      });
      expect(opened.pullRequest).toMatchObject({
        provider,
        host,
        repo: "team/app",
        number: 7,
        state: "open",
      });
      merged = true;
      expect((await service.refresh(task.id)).pullRequest?.state).toBe("merged");
      if (provider === "gitlab") {
        const imported = await service.importIssue(
          ownProject.id,
          "https://gitlab.com/person/app/-/issues/3",
          getProjectRevision(core.db, ownProject.id),
        );
        expect(imported.taskType).toBe("bug");
        const created = await core.services.tasks.create({
          projectId: ownProject.id,
          agentId: agent.id,
          title: imported.title,
          prompt: imported.prompt,
          issueImportId: imported.id,
        });
        expect(created.issueUrl).toBe(imported.url);
      }
    } finally {
      await service.dispose();
    }
  });
}
