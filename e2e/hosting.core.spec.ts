import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Project, Task } from "../src/shared/contracts";
import { core, shoot } from "./crew";
import { git, openApp, tempDir } from "./support";

for (const provider of ["gitlab", "bitbucket"] as const) {
  for (const fork of [false, true]) {
    test(`${provider}: settings and ${fork ? "fork target" : "request creation"}`, async ({
      page,
      request,
    }) => {
      const host = provider === "gitlab" ? "gitlab.com" : "bitbucket.org";
      const api = core(request);
      const repo = `${fork ? "person" : "team"}/app-${Date.now()}`;
      const target = repo.replace(/^person\//, "team/");
      const folder = tempDir("hosting-repo-");
      const bare = tempDir("hosting-origin-");
      git(bare, "init", "--bare", "-q", "-b", "main");
      git(folder, "init", "-q", "-b", "main");
      writeFileSync(join(folder, "README.md"), "Fixture\n");
      git(folder, "add", ".");
      git(folder, "commit", "-qm", "Initial fixture");
      git(folder, "remote", "add", "origin", `https://${host}/${repo}.git`);
      git(folder, "config", "remote.origin.pushurl", bare);
      git(folder, "push", "-q", "origin", "main");
      const project = await api.call<Project>("POST", "/api/projects", {
        name: repo,
        path: folder,
      });
      const agent = await api.agent(`Hosting ${Date.now()}`);
      await openApp(page, "/settings?section=github", { sample: false });
      const row = page.locator(`[data-focus-row="${host}"]`);
      await row.getByRole("button", { name: /^(Connect|Replace token)$/ }).click();
      if (provider === "bitbucket")
        await page.getByLabel("Atlassian email").fill("test@example.test");
      await page.getByLabel("Token", { exact: true }).fill("fake-host-only");
      await page.getByRole("button", { name: "Save connection" }).click();
      await expect(row.getByRole("button", { name: "Replace token" })).toBeVisible();
      await page.reload();
      await row.getByRole("button", { name: "Replace token" }).click();
      await expect(page.getByLabel("Token", { exact: true })).toHaveValue("");
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      if (!fork) await shoot(page, `hosting-${provider}-settings`);
      let task = await api.call<Task>("POST", "/api/tasks", {
        projectId: project.id,
        agentId: agent.id,
        title: "Hosted change",
        prompt: "reply: Ready for review",
      });
      await api.start(task);
      task = await api.getTask(task.id);
      if (!task.worktreePath) throw new Error("Task has no worktree");
      writeFileSync(join(task.worktreePath, "change.txt"), "Hosted change\n");
      git(task.worktreePath, "add", ".");
      git(task.worktreePath, "commit", "-qm", "Hosted change");
      await openApp(page, `/tasks/${task.id}`, { sample: false });
      const section = page.getByTestId("git-section");
      await section.getByRole("button", { name: "Read git again" }).click();
      await section.locator("[data-git-action=pullRequest]").click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText(`${host}/${target}`);
      if (fork) await shoot(page, `hosting-${provider}-fork`);
      await dialog
        .getByRole("button", {
          name: provider === "gitlab" ? "Open merge request" : "Open pull request",
          exact: true,
        })
        .click();
      await expect(dialog.getByTestId("pull-request-opened")).toBeVisible();
      await dialog.getByRole("button", { name: "Done", exact: true }).click();
      await expect.poll(async () => (await api.getTask(task.id)).pullRequest?.repo).toBe(target);
      const opened = (await api.getTask(task.id)).pullRequest;
      expect(opened).toMatchObject({ provider, host, repo: target, number: 7, state: "open" });
      await expect(section.getByRole("link", { name: /#7/ })).toBeVisible();
      expect(git(bare, "rev-parse", task.branch ?? "")).toBe(
        git(task.worktreePath, "rev-parse", "HEAD"),
      );
    });
  }
}
