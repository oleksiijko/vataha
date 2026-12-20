import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import { projectSchema, stateSchema } from "../src/shared/contracts";
import { issueImportSchema } from "../src/shared/issue";
import { core, shoot } from "./crew";
import { git, openApp, tempDir } from "./support";
import { baseTask } from "./task-fixtures";

test("a GitHub issue prefills an editable task and retains its provenance", async ({
  page,
  request,
}) => {
  const api = core(request);
  const project = await api.project();
  const agent = await api.agent(`Issue helper ${api.unique()}`);
  const state = stateSchema.parse(await api.call("GET", "/api/state"));
  const url = "https://github.com/acme/app/issues/7";
  const imported = issueImportSchema.parse({
    id: "iss000000001",
    projectId: project.id,
    projectRevision: 0,
    url,
    title: "Fix the button",
    prompt: "Issue: reproduce the broken button.",
    taskType: "bug",
    thread: {
      issue: {
        id: 7,
        number: 7,
        title: "Fix the button",
        body: "Reproduce the broken button.",
        user: null,
        created_at: "2026-12-01",
        html_url: url,
        labels: ["bug"],
      },
      comments: [],
    },
  });
  await page.route("**/api/issues/import", async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ projectId: project.id, url });
    await route.fulfill({ json: imported });
  });
  let created: unknown;
  await page.route("**/api/tasks", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    created = route.request().postDataJSON();
    await route.fulfill({
      status: 201,
      json: baseTask({
        projectId: project.id,
        agentId: agent.id,
        title: "Fix the keyboard button",
        prompt: imported.prompt,
        issueUrl: url,
        issueNumber: 7,
        taskType: "bug",
        status: "todo",
        roomId: null,
        worktreePath: null,
        branch: null,
      }),
    });
  });
  await openApp(page, "/board", {
    state: { ...state, projects: [project], agents: [agent], tasks: [] },
  });
  await page.getByRole("button", { name: /^New task/ }).click();
  const dialog = page.getByRole("dialog", { name: "New task" });
  await dialog.getByText("Import from an issue", { exact: true }).click();
  const issueUrl = dialog.getByRole("textbox", { name: "Issue URL · optional", exact: true });
  await issueUrl.fill(url);
  await issueUrl.clear();
  await expect(issueUrl).toBeVisible();
  await issueUrl.fill(url);
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(
    "Fix the button",
  );
  await expect(dialog.getByRole("combobox", { name: "Type", exact: true })).toHaveText("Bug");
  await expect(dialog.getByRole("textbox", { name: "What should the agent do?" })).toHaveValue(
    imported.prompt,
  );
  await dialog.getByRole("textbox", { name: "Title", exact: true }).fill("Fix the keyboard button");
  await dialog.getByRole("switch", { name: "Start now" }).uncheck();
  await dialog.getByRole("button", { name: /^Create task/ }).click();
  await expect(dialog).toHaveCount(0);
  expect(created).toMatchObject({
    issueImportId: imported.id,
    projectId: project.id,
    title: "Fix the keyboard button",
    taskType: "bug",
    prompt: imported.prompt,
  });
  await expect(
    page.getByTestId("task-card").filter({ hasText: "Fix the keyboard button" }),
  ).toBeVisible();
});

test("a provider limit resumes automatically after its reported delay", async ({
  page,
  request,
}) => {
  const api = core(request);
  const agent = await api.agent(`Recovery helper ${api.unique()}`);
  const task = await api.task(
    agent,
    "Recover from a usage limit",
    "fail: usage limit retry after 2 seconds",
  );
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByText(/Auto-resume in/)).toBeVisible();
  await expect(page.getByText(/Engine reset time/)).toBeVisible();
  await expect(page.getByText("Auto-resume fired (1/3).", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark done", exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel auto-resume" })).toHaveCount(0);
  expect((await api.getTask(task.id)).autoResume).toBeNull();
});

// Reuse the view sweep for the populated state reached by each feature's interaction.
test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus)
    await shoot(page, `feature-${info.title.replace(/[^a-z0-9]+/gi, "-")}-${info.project.name}`);
});

function repository() {
  const folder = tempDir("workspace-browser-");
  git(folder, "init", "-q", "-b", "main");
  writeFileSync(join(folder, "readme.txt"), "Initial content\n");
  git(folder, "add", ".");
  git(folder, "commit", "-qm", "Initial commit");
  return folder;
}

test("base branch selection is kept in the created task", async ({ page, request }) => {
  const api = core(request);
  const folder = repository();
  git(folder, "branch", "release");
  const project = projectSchema.parse(await api.call("POST", "/api/projects", { path: folder }));
  const agent = await api.agent(`Branch helper ${api.unique()}`);
  const state = stateSchema.parse(await api.call("GET", "/api/state"));
  await openApp(page, "/board", {
    state: { ...state, projects: [project], agents: [agent], tasks: [] },
  });
  await page.getByRole("button", { name: /^New task/ }).click();
  const dialog = page.getByRole("dialog", { name: "New task" });
  await dialog.getByText("Branch and issue", { exact: true }).click();
  const reuse = dialog.getByRole("switch", { name: "Reuse an existing branch" });
  await reuse.check();
  await reuse.uncheck();
  await expect(reuse).toBeVisible();
  await dialog.getByRole("combobox", { name: "Branch to start from" }).click();
  await page.getByRole("option", { name: "release", exact: true }).click();
  await dialog.getByRole("textbox", { name: /What should/ }).fill("reply: Branch selected");
  await dialog.getByRole("switch", { name: /Start/ }).uncheck();
  await dialog.getByRole("button", { name: /^Create task/ }).click();
  await expect(dialog).toHaveCount(0);
  const tasks = stateSchema.parse(await api.call("GET", "/api/state")).tasks;
  const task = tasks.find((task) => task.projectId === project.id);
  if (!task) throw new Error("Created task is missing");
  expect(task.baseRef).toBe("release");
  expect(task.status).toBe("todo");
});

test("branch naming saves the template and shows its example", async ({ page, request }) => {
  const api = core(request);
  const project = projectSchema.parse(
    await api.call("POST", "/api/projects", { path: repository() }),
  );
  await openApp(page, `/projects/${project.id}?view=settings`, { sample: false });
  await page.getByRole("textbox", { name: "Naming template" }).fill("fix/{slug}-{id}");
  await expect(page.getByRole("status").filter({ hasText: "fix/fix-login-a1b2c3" })).toBeVisible();
  await page.getByRole("button", { name: "Save branch names" }).click();
  await expect(page.getByRole("button", { name: "Save branch names" })).toBeDisabled();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Naming template" })).toHaveValue(
    "fix/{slug}-{id}",
  );
});

test("clone creates a project from a local repository", async ({ page, request }) => {
  const source = repository();
  const destination = join(tempDir("clone-browser-"), "copy");
  await openApp(page, "/settings?section=projects", { sample: false });
  await page.getByRole("button", { name: "Add project", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add project" });
  await dialog.getByRole("button", { name: "Clone repository", exact: true }).click();
  await dialog.getByRole("textbox", { name: "Repository URL" }).fill(pathToFileURL(source).href);
  await dialog.getByRole("textbox", { name: "New folder" }).fill(destination);
  await dialog
    .locator("form")
    .getByRole("button", { name: "Clone repository", exact: true })
    .click();
  await dialog.getByRole("button", { name: "Open project", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const projects = projectSchema.array().parse(await core(request).call("GET", "/api/projects"));
  expect(projects.some((project) => project.path === realpathSync(destination))).toBe(true);
  expect(git(destination, "show", "HEAD:readme.txt")).toBe("Initial content");
});
