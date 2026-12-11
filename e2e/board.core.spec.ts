import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import type { Task } from "../src/shared/contracts";
import { openApp, tempDir, token } from "./support";

/*
 * Against the real core with the fake engine (VATAHA_FAKE_ENGINE=1 in playwright.config.ts).
 * This group has its own core (project "core-board"), one test at a time.
 */

const auth = () => ({ Authorization: `Bearer ${token()}` });
const column = (page: Page, status: Task["status"]) =>
  page.getByTestId("board").locator(`[data-board-column="${status}"]`);

async function listTasks(request: APIRequestContext): Promise<Task[]> {
  const response = await request.get("/api/tasks", { headers: auth() });
  expect(response.ok()).toBe(true);
  return (await response.json()) as Task[];
}

async function getTask(request: APIRequestContext, id: string): Promise<Task | undefined> {
  return (await listTasks(request)).find((t) => t.id === id);
}

/**
 * Empties this group's core, so the first-run screens show even when the specs run again
 * (`--repeat-each`): every task (forced past unsaved work), then projects and agents.
 */
async function emptyCore(request: APIRequestContext): Promise<void> {
  const remove = async (path: string, expectedRevision?: number) => {
    const response = await request.delete(path, {
      headers: auth(),
      ...(expectedRevision === undefined ? {} : { data: { expectedRevision } }),
    });
    expect(response.status(), path).toBe(204);
  };
  for (const task of await listTasks(request)) await remove(`/api/tasks/${task.id}?force=true`);
  for (const kind of ["projects", "agents"] as const) {
    const response = await request.get(`/api/${kind}`, { headers: auth() });
    expect(response.ok()).toBe(true);
    for (const { id, revision } of (await response.json()) as { id: string; revision: number }[]) {
      await remove(`/api/${kind}/${id}`, kind === "agents" ? revision : undefined);
    }
  }
}

async function taskTitled(request: APIRequestContext, title: string): Promise<Task> {
  const task = (await listTasks(request)).find((t) => t.title === title);
  if (!task) throw new Error(`no task "${title}"`);
  return task;
}

test.describe.configure({ mode: "serial" });

test.describe("board against the core", () => {
  let repo = "";

  test.beforeAll(() => {
    repo = tempDir("repo-");
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=E2E", "-c", "user.email=e2e@example.com", ...args], {
        cwd: repo,
      });
    git("init", "-q", "-b", "main");
    writeFileSync(join(repo, "README.md"), "# Demo\n");
    git("add", ".");
    git("commit", "-q", "-m", "First commit");
  });

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("first run: add a project, get an agent, run a task, mark it done", async ({
    page,
    request,
  }) => {
    await emptyCore(request);
    await openApp(page, "/board", { sample: false });
    await expect(page.getByRole("heading", { name: "Add a project first" })).toBeVisible();
    await page.getByRole("button", { name: "Add project" }).click();
    const add = page.getByRole("dialog", { name: "Add project" });
    await add.getByLabel("Folder").fill(repo);
    await add.getByRole("button", { name: "Add project" }).click();
    await expect(add).toHaveCount(0);

    // Agent creation is available inside New task, including an empty crew.
    await expect(page.getByRole("heading", { name: "No tasks yet" })).toBeVisible();
    await expect(page.getByRole("button", { name: /New task/ })).toBeVisible();
    const created = await request.post("/api/agents", {
      headers: auth(),
      data: { name: "Ada", engineId: "fake", autonomy: "ask" },
    });
    expect(created.status()).toBe(201);
    await expect(page.getByRole("heading", { name: "No tasks yet" })).toBeVisible();

    await page.keyboard.press("n");
    const dialog = page.getByRole("dialog", { name: "New task" });
    await expect(dialog.getByRole("button", { name: "Agent", exact: true })).toContainText("Ada");
    await expect(dialog.getByRole("switch", { name: "Work in a separate copy" })).toBeChecked();
    await dialog
      .getByLabel("What should the agent do?")
      .fill("reply: hello\ndelay: 1500\nreply: done");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);

    const card = page.getByTestId("task-card").filter({ hasText: "reply: hello" });
    await expect(column(page, "working").getByTestId("task-card")).toHaveCount(1);
    await expect(column(page, "review").getByTestId("task-card")).toHaveCount(1, {
      timeout: 15_000,
    });

    await card.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Mark done" }).click();
    await expect(column(page, "done").getByTestId("task-card")).toHaveCount(1);
    const task = await taskTitled(request, "reply: hello");
    expect((await getTask(request, task.id))?.status).toBe("done");
  });

  test("a permission answered from the Inbox", async ({ page }) => {
    await openApp(page, "/board", { sample: false });
    await page.keyboard.press("n");
    const dialog = page.getByRole("dialog", { name: "New task" });
    await dialog.getByLabel("What should the agent do?").fill("permission: Edit the readme");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("inbox-count")).toContainText("1", { timeout: 15_000 });

    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: /Inbox/ })
      .click();
    const row = page.getByTestId("inbox-row");
    await expect(row).toContainText("Edit the readme");
    await row.getByRole("button", { name: "Allow once" }).click();
    await expect(page.getByText("Nothing needs you.")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("inbox-count")).toHaveCount(0);
  });

  test("a delete the core refuses, then Delete anyway", async ({ page, request }) => {
    const task = await taskTitled(request, "permission: Edit the readme");
    await expect
      .poll(async () => (await getTask(request, task.id))?.status, { timeout: 15_000 })
      .toBe("review");
    const worktreePath = (await getTask(request, task.id))?.worktreePath;
    if (!worktreePath) throw new Error("the task has no worktree");
    writeFileSync(join(worktreePath, "notes.txt"), "Not committed anywhere\n");

    await openApp(page, "/board", { sample: false });
    const card = column(page, "review").getByTestId("task-card");
    await card.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const confirm = page.getByTestId("delete-task-dialog");
    await confirm.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(confirm.getByRole("heading", { name: "Delete anyway?" })).toBeVisible();
    await expect(confirm).toContainText(/\d+ changed files?/);
    await expect(confirm).toContainText("notes.txt");
    await confirm.getByRole("button", { name: "Delete anyway" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(card).toHaveCount(0);
    expect(await getTask(request, task.id)).toBeUndefined();
  });
});
