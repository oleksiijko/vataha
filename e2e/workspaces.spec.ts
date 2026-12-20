import { expect, test } from "@playwright/test";
import type { Worktree } from "../src/shared/worktrees";
import { shoot } from "./crew";
import { openApp, SAMPLE } from "./support";
import { openTask, TASK_ID } from "./task-fixtures";

test("Worktrees removes only the confirmed orphan and retains task links", async ({ page }) => {
  const project = SAMPLE.projects[0];
  const task = SAMPLE.tasks[0];
  if (!project || !task) throw new Error("Missing sample project or task");
  const orphan: Worktree = {
    projectId: project.id,
    projectName: project.name,
    path: "/tmp/orphan",
    branch: "fix/old",
    head: "a".repeat(40),
    taskId: null,
    taskTitle: null,
    state: "orphaned",
    size: 1024,
    problem: null,
    removable: true,
    revision: 2,
  };
  const owned: Worktree = {
    ...orphan,
    path: "/tmp/owned",
    state: "task",
    removable: false,
    taskId: task.id,
    taskTitle: task.title,
  };
  let rows = [orphan, owned];
  await page.route("**/api/worktrees", (route) => route.fulfill({ json: rows }));
  await page.route("**/api/worktrees/remove", async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      projectId: project.id,
      path: orphan.path,
      expectedRevision: 2,
      expectedHead: orphan.head,
      expectedBranch: orphan.branch,
    });
    rows = [owned];
    await route.fulfill({ status: 204, body: "" });
  });
  await openApp(page, "/worktrees");
  await expect(page.getByRole("link", { name: "Open task" })).toHaveAttribute(
    "href",
    `/tasks/${task.id}`,
  );
  await page.getByRole("button", { name: "Remove orphaned worktree", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(orphan.path);
  await dialog.getByRole("button", { name: /Remove/ }).click();
  await expect(page.getByText(orphan.path, { exact: true })).toHaveCount(0);
  await expect(page.getByText(owned.path, { exact: true })).toBeVisible();
});

test("pull request prefill keeps the explicit issue closing text editable", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route(`**/api/tasks/${TASK_ID}/pull-request/draft`, (route) =>
    route.fulfill({
      json: {
        title: "Fix pagination",
        body: "Review the pagination.\n\nCloses #42",
        base: "release",
      },
    }),
  );
  await openTask(page, {
    task: {
      issueNumber: 42,
      git: {
        state: "committed",
        uncommitted: 0,
        unpushed: 2,
        behind: 0,
        pushed: false,
        remote: { host: "github.com", provider: "github" },
      },
    },
  });
  await page.locator('[data-git-action="pullRequest"]').click();
  const dialog = page.getByRole("dialog", { name: /pull request/i });
  await expect(dialog.getByLabel("Title", { exact: true })).toHaveValue("Fix pagination");
  await expect(dialog.getByLabel("Description · optional", { exact: true })).toHaveValue(
    "Review the pagination.\n\nCloses #42",
  );
  await expect(dialog.getByLabel("Merge into")).toHaveValue("release");
  await dialog
    .getByLabel("Description · optional", { exact: true })
    .fill("Reviewed locally.\n\nCloses #42");
  await expect(dialog.getByLabel("Description · optional", { exact: true })).toHaveValue(
    "Reviewed locally.\n\nCloses #42",
  );
});

// Reuse the view sweep for the populated state reached by each feature's interaction.
test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus)
    await shoot(page, `feature-${info.title.replace(/[^a-z0-9]+/gi, "-")}-${info.project.name}`);
});
