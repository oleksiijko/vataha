import { expect, type Page, test } from "@playwright/test";
import type { State, Task } from "../src/shared/contracts";
import { sampleState } from "../src/web/app/preview/sample-data";
import { openApp } from "./support";

const fresh = (patch: Partial<State> = {}): State => ({ ...sampleState(Date.now()), ...patch });
const column = (page: Page, status: Task["status"]) =>
  page.getByTestId("board").locator(`[data-board-column="${status}"]`);
const cards = (page: Page, status: Task["status"]) => column(page, status).getByTestId("task-card");

function taskTitled(state: State, title: string): Task {
  const task = state.tasks.find((t) => t.title === title);
  if (!task) throw new Error(`no task "${title}"`);
  return task;
}

test.describe("board", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("shows the project's tasks by status", async ({ page }) => {
    await openApp(page, "/board", { state: fresh() });
    await expect(page.getByRole("heading", { level: 1, name: "Board" })).toBeVisible();
    await expect(cards(page, "todo")).toHaveCount(1);
    await expect(cards(page, "working")).toHaveCount(2);
    await expect(cards(page, "needs_you")).toHaveCount(6);
    await expect(cards(page, "review")).toHaveCount(2);
    await expect(cards(page, "done")).toHaveCount(1);

    // Working: the live line replaces the agent row.
    const working = cards(page, "working").filter({ hasText: "Add pagination" });
    await expect(working).toContainText("Editing audit.ts");
    // Needs you: what it waits for, in plain words.
    const permission = cards(page, "needs_you").filter({ hasText: "Approve running" });
    await expect(permission).toContainText("Needs an answer");
    await expect(permission).toContainText("Run bun run migrate --env staging");
    // A card links to its task.
    await permission.click();
    await expect(page).toHaveURL(/\/tasks\/tsk/);
  });

  test("filters by text and by agent", async ({ page }) => {
    const state = fresh();
    await openApp(page, "/board", { state });
    const all = page.getByTestId("task-card");
    await expect(all).toHaveCount(12);

    const filter = page.getByRole("searchbox", { name: "Filter tasks" });
    await filter.fill("flaky checkout");
    await expect(all).toHaveCount(1);
    await expect(page.getByText("1 of 12")).toBeVisible();
    await filter.fill("nothing like this");
    await expect(all).toHaveCount(0);
    await expect(page.getByText("No tasks match")).toBeVisible();
    await filter.press("Escape");
    await expect(filter).toHaveValue("");
    await expect(all).toHaveCount(12);

    const ada = state.agents.find((agent) => agent.name === "Ada");
    const adaTasks = state.tasks.filter((t) => t.agentId === ada?.id).length;
    await page.getByRole("combobox", { name: "Filter by agent" }).click();
    await page.getByRole("option", { name: "Ada" }).click();
    await expect(all).toHaveCount(adaTasks);
    await page.getByRole("button", { name: "Clear" }).click();
    await expect(all).toHaveCount(12);
  });

  test("the card menu and arrow keys work from the keyboard", async ({ page }) => {
    await openApp(page, "/board", { state: fresh() });
    const first = cards(page, "needs_you").first();
    await first.focus();
    await page.keyboard.press("ArrowDown");
    await expect(cards(page, "needs_you").nth(1)).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(cards(page, "working").nth(1)).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(cards(page, "needs_you").nth(1)).toBeFocused();

    await page.keyboard.press("Shift+F10");
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Open" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Stop" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Delete" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(cards(page, "needs_you").nth(1)).toBeFocused();
  });

  test("actions from the menu reach the core and move the card", async ({ page }) => {
    const state = fresh();
    const todo = taskTitled(state, "Draft the Q3 roadmap");
    await page.route(`**/api/tasks/${todo.id}/start`, (route) =>
      route.fulfill({
        status: 202,
        json: { ...todo, status: "working", activity: "Reading the brief", updatedAt: Date.now() },
      }),
    );
    await openApp(page, "/board", { state });
    await cards(page, "todo").first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Start" }).click();
    await expect(cards(page, "working").filter({ hasText: "Draft the Q3 roadmap" })).toContainText(
      "Reading the brief",
    );
  });

  test("a refused action says why", async ({ page }) => {
    const state = fresh();
    const review = taskTitled(state, "Write onboarding copy");
    await page.route(`**/api/tasks/${review.id}/done`, (route) =>
      route.fulfill({ status: 409, json: { error: "Stop the task before marking it done." } }),
    );
    await openApp(page, "/board", { state });
    await cards(page, "review")
      .filter({ hasText: "Write onboarding copy" })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Mark done" }).click();
    await expect(page.getByText("Could not mark the task done")).toBeVisible();
    await expect(page.getByText("Stop the task before marking it done.")).toBeVisible();
  });

  test("delete asks first, and a refusal offers Delete anyway", async ({ page }) => {
    const state = fresh();
    const review = taskTitled(state, "Upgrade the test runner");
    const forced: boolean[] = [];
    await page.route(`**/api/tasks/${review.id}**`, (route) => {
      if (route.request().method() !== "DELETE") return route.fallback();
      const force = new URL(route.request().url()).searchParams.get("force") === "true";
      forced.push(force);
      if (force) return route.fulfill({ status: 204 });
      return route.fulfill({
        status: 409,
        json: {
          error: "The task's copy holds work that is not in the project.",
          unmergedCommits: [
            { sha: "a1b2c3d4e5f6", subject: "Bump the runner" },
            { sha: "b2c3d4e5f6a1", subject: "Fix two tests" },
          ],
          uncommittedFiles: ["package.json", "bun.lock", "tests/setup.ts"],
        },
      });
    });
    await openApp(page, "/board", { state });
    const card = cards(page, "review").filter({ hasText: "Upgrade the test runner" });
    await card.focus();
    await page.keyboard.press("Delete");

    const dialog = page.getByTestId("delete-task-dialog");
    await expect(dialog.getByRole("heading", { name: "Delete this task?" })).toBeVisible();
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(dialog.getByRole("heading", { name: "Delete anyway?" })).toBeVisible();
    await expect(dialog).toContainText("2 commits and 3 changed files");
    await expect(dialog).toContainText("Bump the runner");
    await expect(dialog).toContainText("tests/setup.ts");

    // Keeping the task returns focus to its card.
    await dialog.getByRole("button", { name: "Keep the task" }).click();
    await expect(card).toBeFocused();

    await page.keyboard.press("Delete");
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await dialog.getByRole("button", { name: "Delete anyway" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(card).toHaveCount(0);
    expect(forced).toEqual([false, false, true]);
  });

  test("below 1280 px Done and an empty To do fold into rails", async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 800 });
    const state = fresh();
    state.tasks = state.tasks.filter((t) => t.status !== "todo");
    await openApp(page, "/board", { state });
    const doneRail = page.getByRole("button", { name: "Show Done, 1 task" });
    await expect(doneRail).toBeVisible();
    await expect(page.getByRole("button", { name: "Show To do, 0 tasks" })).toBeVisible();
    await expect(cards(page, "done")).toHaveCount(0);
    await doneRail.click();
    await expect(cards(page, "done")).toHaveCount(1);
    // The board never scrolls sideways.
    const scrolls = await page
      .getByTestId("board")
      .evaluate((board) => board.scrollWidth > board.clientWidth);
    expect(scrolls).toBe(false);
  });

  test("with no project the board leads to Add project", async ({ page }) => {
    await openApp(page, "/board", { state: fresh({ projects: [], tasks: [] }) });
    await expect(page.getByRole("heading", { name: "Add a project first" })).toBeVisible();
    await page.getByRole("button", { name: "Add project" }).click();
    await expect(page.getByRole("dialog", { name: "Add project" })).toBeVisible();
  });

  test("with no agent the board leads to Agents", async ({ page }) => {
    await openApp(page, "/board", { state: fresh({ agents: [], tasks: [] }) });
    await expect(page.getByRole("heading", { name: "Create an agent first" })).toBeVisible();
    await page.getByRole("link", { name: "Go to Agents" }).click();
    await expect(page).toHaveURL("/agents");
  });

  test("with nothing on it the board offers New task", async ({ page }) => {
    await openApp(page, "/board", { state: fresh({ tasks: [] }) });
    await expect(page.getByRole("heading", { name: "No tasks yet" })).toBeVisible();
    await page.getByRole("button", { name: /New task/ }).click();
    await expect(page.getByRole("dialog", { name: "New task" })).toBeVisible();
  });
});

test.describe("new task dialog", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("opens from N, the board and the palette", async ({ page }) => {
    await page.route("**/api/projects/*/branches", (route) =>
      route.fulfill({ json: { branches: ["main"], current: "main" } }),
    );
    await openApp(page, "/inbox", { state: fresh() });
    const dialog = page.getByRole("dialog", { name: "New task" });
    await page.keyboard.press("n");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("What should the agent do?")).toBeFocused();
    await expect(dialog.getByLabel("What should the agent do?")).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("new task");
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");

    await page.goto("/board");
    await page.getByRole("button", { name: /New task/ }).click();
    await expect(dialog).toBeVisible();
  });

  test("shows the core's refusals next to the field", async ({ page }) => {
    const state = fresh();
    await page.route("**/api/projects/*/branches", (route) =>
      route.fulfill({ json: { branches: ["main"], current: "main" } }),
    );
    const bodies: unknown[] = [];
    await page.route("**/api/tasks", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      bodies.push(route.request().postDataJSON());
      return route.fulfill({
        status: 400,
        json: {
          error:
            'Acme web is not a git repository, so the task cannot get its own worktree. Use isolation "none".',
        },
      });
    });
    await openApp(page, "/board", { state });
    await page.keyboard.press("n");
    const dialog = page.getByRole("dialog", { name: "New task" });
    await dialog.getByRole("button", { name: /Start task/ }).click();
    await expect(dialog.getByText("Write what the agent should do.")).toBeVisible();
    await expect(dialog.getByLabel("What should the agent do?")).toBeFocused();

    await dialog.getByLabel("What should the agent do?").fill("Tidy the README");
    await page.keyboard.press("Enter");
    await expect(dialog.getByText(/not a git repository/)).toBeVisible();
    await expect(dialog.getByRole("switch", { name: "Work in a separate copy" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(bodies[0]).toMatchObject({
      prompt: "Tidy the README",
      projectId: state.projects[0]?.id,
      isolation: "worktree",
    });
  });

  test("Enter creates and starts, ⌘Enter only creates", async ({ page }) => {
    const state = fresh({ tasks: [] });
    const project = state.projects[0];
    const agent = state.agents[0];
    if (!project || !agent) throw new Error("sample has no project or agent");
    await page.route("**/api/projects/*/branches", (route) =>
      route.fulfill({ json: { branches: [], current: null } }),
    );
    let n = 0;
    const created: Task[] = [];
    await page.route("**/api/tasks", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const body = route.request().postDataJSON() as { prompt: string; isolation?: string };
      const task: Task = {
        ...sampleState().tasks[0],
        id: `tsk00000009${n++}`,
        projectId: project.id,
        agentId: agent.id,
        title: body.prompt,
        prompt: body.prompt,
        status: "todo",
        attention: null,
        isolation: body.isolation === "none" ? "none" : "worktree",
        position: n,
        updatedAt: Date.now(),
      } as Task;
      created.push(task);
      return route.fulfill({ status: 201, json: task });
    });
    const started: string[] = [];
    await page.route("**/api/tasks/*/start", (route) => {
      const taskId = route.request().url().split("/").at(-2) ?? "";
      started.push(taskId);
      const task = created.find((t) => t.id === taskId);
      return route.fulfill({
        status: 202,
        json: { ...task, status: "working", activity: "Starting", updatedAt: Date.now() },
      });
    });
    await openApp(page, "/board", { state });
    await page.keyboard.press("n");
    const dialog = page.getByRole("dialog", { name: "New task" });
    // Not a git repository: isolation is off and says why.
    await expect(dialog.getByRole("switch", { name: "Work in a separate copy" })).toBeDisabled();
    await expect(dialog.getByText("This folder is not a git repository")).toBeVisible();

    await dialog.getByLabel("What should the agent do?").fill("First task");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(cards(page, "working")).toContainText("First task");

    await page.keyboard.press("n");
    await dialog.getByLabel("What should the agent do?").fill("Second task");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(dialog).toHaveCount(0);
    await expect(cards(page, "todo")).toContainText("Second task");
    expect(started).toEqual([created[0]?.id]);
    expect(created.map((t) => t.isolation)).toEqual(["none", "none"]);
  });

  test("without an agent it says so and links to Agents", async ({ page }) => {
    await openApp(page, "/board", { state: fresh({ agents: [] }) });
    await page.keyboard.press("n");
    const dialog = page.getByRole("dialog", { name: "New task" });
    await expect(dialog.getByText("No agent yet")).toBeVisible();
    const submit = dialog.getByRole("button", { name: /Start task/ });
    await expect(submit).toHaveAttribute("aria-disabled", "true");
    await submit.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Create an agent first");
    await dialog.getByRole("link", { name: "Go to Agents" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL("/agents");
  });

  test("without a project it leads to Add project and comes back with it", async ({ page }) => {
    const state = fresh({ projects: [], tasks: [] });
    const project = {
      id: "prj000000777",
      name: "fresh-app",
      path: "/Users/sample/fresh-app",
      setupCommand: null,
      checkCommand: null,
      createdAt: Date.now(),
    };
    await page.route("**/api/projects", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({ status: 201, json: project })
        : route.fallback(),
    );
    await page.route("**/api/projects/*/branches", (route) =>
      route.fulfill({ json: { branches: ["main"], current: "main" } }),
    );
    await openApp(page, "/inbox", { state });
    await page.keyboard.press("n");
    const dialog = page.getByRole("dialog", { name: "New task" });
    await expect(dialog.getByText("No project yet")).toBeVisible();
    await dialog.getByRole("button", { name: "Add project" }).click();
    const add = page.getByRole("dialog", { name: "Add project" });
    await add.getByLabel("Folder").fill(project.path);
    await add.getByRole("button", { name: "Add project" }).click();
    await expect(add).toHaveCount(0);
    await expect(dialog.getByRole("combobox", { name: "Project" })).toHaveText("fresh-app");
  });
});

test.describe("add project dialog", () => {
  test("opens from the project switcher and explains the core's refusals", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const refusals = [
      { status: 400, error: "checkCommand: Use one line" },
      { status: 400, error: "There is no folder at /Users/sample/gone." },
      { status: 409, error: 'This folder is already the project "Acme web".' },
    ];
    await page.route("**/api/projects", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const next = refusals.shift();
      return route.fulfill({ status: next?.status ?? 500, json: { error: next?.error ?? "" } });
    });
    await openApp(page, "/board", { state: fresh() });
    await page.getByRole("button", { name: /^Project:/ }).click();
    await page.getByRole("menuitem", { name: "Add project" }).click();
    const dialog = page.getByRole("dialog", { name: "Add project" });
    const folder = dialog.getByLabel("Folder");
    await expect(folder).toBeFocused();

    await dialog.getByRole("button", { name: "Add project" }).click();
    await expect(dialog.getByText(/Paste the full path of a folder/)).toBeVisible();

    await folder.fill("/Users/sample/gone");
    await dialog.getByLabel("Check command").fill("bun test");
    await dialog.getByRole("button", { name: "Add project" }).click();
    const check = dialog.getByLabel("Check command");
    await expect(check).toHaveAttribute("aria-invalid", "true");
    await expect(check).toHaveAccessibleDescription("Use one line");

    await dialog.getByRole("button", { name: "Add project" }).click();
    await expect(folder).toHaveAccessibleDescription("There is no folder at /Users/sample/gone.");
    await expect(folder).toBeFocused();

    await dialog.getByRole("button", { name: "Add project" }).click();
    await expect(dialog.getByText('This folder is already the project "Acme web".')).toBeVisible();
  });
});
