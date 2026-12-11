import { expect, type Page, test } from "@playwright/test";
import type { State, Task } from "../src/shared/contracts";
import { sampleState } from "../src/web/app/preview/sample-data";
import { shoot } from "./crew";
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

  test("a filter for an agent whose last task leaves resets to All agents", async ({ page }) => {
    const base = fresh();
    const [ada, bart] = base.agents;
    if (!ada || !bart) throw new Error("sample has fewer than two agents");
    const tasks = base.tasks.map((t, i) => ({ ...t, agentId: i === 0 ? bart.id : ada.id }));
    const last = tasks[0];
    if (!last) throw new Error("sample has no tasks");
    await page.route(`**/api/tasks/${last.id}/archive`, (route) =>
      route.fulfill({ json: { ...last, archivedAt: Date.now(), updatedAt: Date.now() } }),
    );
    await openApp(page, "/board", { state: { ...base, tasks } });
    const all = page.getByTestId("task-card");
    await page.getByRole("combobox", { name: "Filter by agent" }).click();
    await page.getByRole("option", { name: bart.name }).click();
    await expect(all).toHaveCount(1);

    await all.first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Archive" }).click();
    await expect(all).toHaveCount(tasks.length - 1);
    await expect(page.getByText("No tasks match")).toBeHidden();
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

    await expect(cards(page, "needs_you").nth(1)).toHaveAttribute(
      "aria-keyshortcuts",
      "Shift+F10 . Delete Backspace",
    );
    await page.keyboard.press("Shift+F10");
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Open" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Stop" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Delete" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(cards(page, "needs_you").nth(1)).toBeFocused();
  });

  test("focus stays on the board when a card moves or leaves", async ({ page }) => {
    const state = fresh();
    const copy = taskTitled(state, "Write onboarding copy");
    const runner = taskTitled(state, "Upgrade the test runner");
    await page.route(`**/api/tasks/${runner.id}/done`, (route) =>
      route.fulfill({ json: { ...runner, status: "done", updatedAt: Date.now() } }),
    );
    await page.route(`**/api/tasks/${copy.id}*`, (route) =>
      route.request().method() === "DELETE" ? route.fulfill({ status: 204 }) : route.fallback(),
    );
    await page.route(`**/api/tasks/${copy.id}/archive`, (route) =>
      route.fulfill({ json: { ...copy, archivedAt: Date.now() } }),
    );
    await openApp(page, "/board", { state });

    // Marked done, the card moves to Done and keeps focus.
    await cards(page, "review").filter({ hasText: runner.title }).focus();
    await page.keyboard.press(".");
    await page.getByRole("menuitem", { name: "Mark done" }).click();
    await expect(cards(page, "done").filter({ hasText: runner.title })).toBeFocused();

    // Deleted, focus goes to the card now in its place, not the page.
    const deleted = cards(page, "review").filter({ hasText: copy.title });
    await deleted.focus();
    const next = await page.evaluate((id) => {
      const all = [...document.querySelectorAll("[data-task-card]")];
      const at = all.findIndex((card) => card.getAttribute("data-task-card") === id);
      return all[at + 1]?.getAttribute("data-task-card") ?? null;
    }, copy.id);
    await page.keyboard.press("Delete");
    await page
      .getByTestId("delete-task-dialog")
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await expect(deleted).toHaveCount(0);
    await expect(page.locator(`[data-task-card="${next}"]`)).toBeFocused();
  });

  test("an action that cannot run stays in the menu and says why", async ({ page }) => {
    const done: string[] = [];
    await page.route("**/api/tasks/*/done", (route) => {
      done.push(route.request().url());
      return route.fallback();
    });
    await openApp(page, "/board", { state: fresh() });
    // Waiting in its turn: it can be stopped, not marked done.
    await cards(page, "needs_you").nth(1).focus();
    await page.keyboard.press(".");
    const item = page.getByRole("menu").getByRole("menuitem", { name: "Mark done" });
    await expect(item).toBeVisible();
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toHaveAccessibleDescription("Stop the task before marking it done");
    // Arrow keys go to the menu only once it holds focus.
    const inMenu = () => page.evaluate(() => !!document.activeElement?.closest("[role=menu]"));
    await expect.poll(inMenu).toBe(true);
    // One step at a time: wait for each ArrowDown to land before the next.
    const focusedText = () => page.evaluate(() => document.activeElement?.textContent ?? "");
    let seen = await focusedText();
    for (let i = 0; i < 6 && seen !== "Mark done"; i++) {
      await page.keyboard.press("ArrowDown");
      await expect.poll(focusedText).not.toBe(seen);
      seen = await focusedText();
    }
    await expect(item).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(item).toBeVisible();
    expect(done).toEqual([]);
  });

  test("each card has a Task actions button that opens the same menu", async ({ page }) => {
    await openApp(page, "/board", { state: fresh() });
    const card = cards(page, "review").filter({ hasText: "Write onboarding copy" });
    const button = column(page, "review")
      .getByRole("listitem")
      .filter({ hasText: "Write onboarding copy" })
      .getByRole("button", { name: "Task actions" });
    await expect(button).toHaveCSS("opacity", "0");
    await card.hover();
    await expect(button).toHaveCSS("opacity", "1");
    await button.click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Mark done" })).toBeVisible();
    // The open menu hides the page from the accessibility tree, so look the button up by label.
    await expect(
      column(page, "review").locator('[aria-label="Task actions"][aria-expanded="true"]'),
    ).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();

    // Not a Tab stop: the cards move with the arrow keys and "." opens the same menu.
    await page.mouse.move(0, 0);
    await card.focus();
    await expect(button).toHaveCSS("opacity", "1");
    await expect(button).toHaveAttribute("tabindex", "-1");
    await page.keyboard.press("Tab");
    await expect(button).not.toBeFocused();
    await expect(page.locator(":focus")).toHaveAttribute("data-testid", "task-card");
    // The tooltip the returned focus opened must be gone first: until it unmounts, Radix
    // treats the pointer as still travelling to it and ignores the one move hover() makes.
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await button.hover();
    await expect(page.getByRole("tooltip")).toHaveText(/^Task actions\s*\.$/);

    // The card itself still opens the task.
    await card.click({ position: { x: 24, y: 24 } });
    await expect(page).toHaveURL(/\/tasks\//);
  });

  test("without hover the Task actions button is always shown", async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      hasTouch: true,
    });
    const page = await context.newPage();
    await openApp(page, "/board", { state: fresh() });
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
    const buttons = page.getByTestId("board").getByRole("button", { name: "Task actions" });
    await expect(buttons.first()).toHaveCSS("opacity", "1");
    await context.close();
  });

  test("the hover card shows a branch only when the task has one", async ({ page }) => {
    const state = fresh();
    const todo = taskTitled(state, "Draft the Q3 roadmap");
    const failed = taskTitled(state, "Fix flaky checkout test");
    const withBranch = { ...failed, branch: "vataha/fix-flaky-checkout" };
    const tasks = state.tasks.map((t) => (t.id === failed.id ? withBranch : t));
    await openApp(page, "/board", { state: { ...state, tasks: [...tasks] } });
    const hoverCard = page.locator("[data-slot=hover-card-content]");

    await cards(page, "todo").filter({ hasText: todo.title }).hover();
    await expect(hoverCard).toContainText("Project");
    await expect(hoverCard).not.toContainText("Branch");
    await expect(hoverCard).not.toContainText("Made when it starts");

    await page.mouse.move(0, 0);
    await expect(hoverCard).toHaveCount(0);
    await cards(page, "needs_you").filter({ hasText: failed.title }).hover();
    await expect(hoverCard).toContainText("vataha/fix-flaky-checkout");
  });

  test("actions from the menu reach the core and move the card", async ({ page }) => {
    const state = fresh();
    const todo = taskTitled(state, "Draft the Q3 roadmap");
    await page.route(`**/api/tasks/${todo.id}/start`, (route) =>
      route.fulfill({
        status: 202,
        json: {
          ...todo,
          status: "working",
          activity: "Reading the brief",
          activityAt: Date.now(),
          updatedAt: Date.now(),
        },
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

  test("a crash in the core reads as one sentence, the raw text only behind Details", async ({
    page,
  }) => {
    const state = fresh();
    const failed = taskTitled(state, "Fix flaky checkout test");
    const review = taskTitled(state, "Upgrade the test runner");
    const crash = "SqliteError: database is locked (SQLITE_BUSY) at Statement.run (tasks.ts:211)";
    await page.route(`**/api/tasks/${failed.id}/continue`, (route) =>
      route.fulfill({ status: 500, contentType: "text/html", body: "<html>Internal</html>" }),
    );
    await page.route(`**/api/tasks/${review.id}*`, (route) =>
      route.request().method() === "DELETE"
        ? route.fulfill({ status: 500, json: { error: crash } })
        : route.fallback(),
    );
    await page.route("**/api/tasks", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({ status: 500, json: { error: crash } })
        : route.fallback(),
    );
    await openApp(page, "/board", { state });
    const calm = "Vataha hit an error. Try again; if it keeps happening, the terminal running";

    // A failed task's Retry names Retry, not Continue.
    await cards(page, "needs_you").filter({ hasText: failed.title }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Retry" }).click();
    const toast = page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "Could not retry the task" });
    await expect(toast).toContainText(calm);
    await expect(toast.getByText("Internal Server Error")).toBeHidden();
    await toast.getByText("Details").click();
    await expect(toast.getByText(/500/)).toBeVisible();

    await page.keyboard.press("n");
    const dialog = page.getByRole("dialog", { name: "New task" });
    await dialog.getByLabel("What should the agent do?").fill("Tidy the README");
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText(calm);
    await expect(dialog.getByText(/SQLITE_BUSY/)).toBeHidden();
    await dialog.locator("summary").filter({ hasText: "Details" }).click();
    await expect(dialog.getByText(/SQLITE_BUSY/)).toBeVisible();
    await page.keyboard.press("Escape");

    await cards(page, "review").filter({ hasText: review.title }).focus();
    await page.keyboard.press("Delete");
    const remove = page.getByTestId("delete-task-dialog");
    await remove.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(remove.getByRole("alert")).toContainText(calm);
    await expect(remove.getByText(/SQLITE_BUSY/)).toBeHidden();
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

  test("on a phone the selected column keeps a readable width without sideways scrolling", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openApp(page, "/board", { state: fresh() });
    await expect(page.getByRole("radio", { name: /^Needs you/ })).toBeChecked();
    await page.getByRole("radio", { name: /^To do/ }).click();
    await expect(page.getByRole("radio", { name: /^To do/ })).toBeChecked();
    await expect(page.locator("section[data-board-column]:visible")).toHaveCount(1);
    const todo = column(page, "todo");
    await expect(todo.getByText("Draft the Q3 roadmap")).toBeVisible();
    const width = await todo.evaluate((el) => el.getBoundingClientRect().width);
    expect(width).toBeGreaterThanOrEqual(180);
    const scrolls = await page
      .getByTestId("board")
      .evaluate((board) => board.scrollWidth > board.clientWidth);
    expect(scrolls).toBe(false);
  });

  test("while the state loads: five column placeholders, no 'No project'", async ({ page }) => {
    let release = () => {};
    const loaded = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state = fresh();
    await page.route("**/api/state", async (route) => {
      await loaded;
      await route.fulfill({ json: state });
    });
    await openApp(page, "/board", { sample: false });
    const loading = page.getByRole("main").getByRole("status", { name: "Loading" });
    await expect(loading.locator(":scope > div")).toHaveCount(5);
    await expect(page.getByRole("status", { name: "Loading projects" })).toBeVisible();
    await expect(page.getByText("No project")).toHaveCount(0);
    release();
    await expect(
      page.getByRole("button", { name: `Project: ${state.projects[0]?.name}` }),
    ).toBeVisible();
    await expect(page.getByTestId("board")).toBeVisible();
  });

  test("with no project the board leads to Add project", async ({ page }) => {
    await openApp(page, "/board", { state: fresh({ projects: [], tasks: [] }) });
    await expect(page.getByRole("heading", { name: "Add a project first" })).toBeVisible();
    await page.getByRole("button", { name: "Add project" }).click();
    await expect(page.getByRole("dialog", { name: "Add project" })).toBeVisible();
  });

  test("with no agent the board offers inline creation through New task", async ({ page }) => {
    await openApp(page, "/board", { state: fresh({ agents: [], tasks: [] }) });
    await expect(page.getByRole("heading", { name: "No tasks yet" })).toBeVisible();
    await page.getByRole("button", { name: /New task/ }).click();
    await page.getByLabel("Agent", { exact: true }).click();
    await page.getByRole("button", { name: "New agent…", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "New agent", exact: true })).toBeVisible();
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
    // Focus goes to the new card, and no toast repeats what the board shows.
    await expect(cards(page, "working").filter({ hasText: "First task" })).toBeFocused();
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);

    await page.keyboard.press("n");
    await expect(dialog.getByLabel("What should the agent do?")).toHaveValue("");
    await dialog.getByLabel("What should the agent do?").fill("Second task");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(dialog).toHaveCount(0);
    await expect(cards(page, "todo")).toContainText("Second task");
    expect(started).toEqual([created[0]?.id]);
    expect(created.map((t) => t.isolation)).toEqual(["none", "none"]);
  });

  test("closing keeps the draft until the task is created", async ({ page }) => {
    await openApp(page, "/board", { state: fresh() });
    const dialog = page.getByRole("dialog", { name: "New task" });
    const prompt = dialog.getByLabel("What should the agent do?");
    const long = "Refactor the billing module so invoices are made per account, with tests.";

    await page.keyboard.press("n");
    await prompt.fill(long);
    await dialog.getByRole("switch", { name: "Start now" }).click();
    await page.mouse.click(20, 450); // outside the dialog
    await expect(dialog).toHaveCount(0);

    await page.keyboard.press("n");
    await expect(prompt).toHaveValue(long);
    await expect(dialog.getByRole("switch", { name: "Start now" })).not.toBeChecked();
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "Inbox" }).first().click();
    await page.keyboard.press("n");
    await expect(prompt).toHaveValue(long);
  });

  test("a task created for another project says so with Open", async ({ page }) => {
    const state = fresh();
    const other = state.projects[1];
    if (!other) throw new Error("sample has one project");
    await page.route("**/api/projects/*/branches", (route) =>
      route.fulfill({ json: { branches: [], current: null } }),
    );
    await page.route("**/api/tasks", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const body = route.request().postDataJSON() as { prompt: string; projectId: string };
      return route.fulfill({
        status: 201,
        json: {
          ...state.tasks[0],
          id: "tsk000000077",
          projectId: body.projectId,
          title: body.prompt,
          prompt: body.prompt,
          status: "todo",
          attention: null,
        },
      });
    });
    await openApp(page, "/board", { state });
    await page.keyboard.press("n");
    const dialog = page.getByRole("dialog", { name: "New task" });
    await dialog.getByLabel("What should the agent do?").fill("Ship the mobile build");
    await dialog.getByRole("combobox", { name: "Project" }).click();
    await page.getByRole("option", { name: other.name }).click();
    await dialog.getByLabel("What should the agent do?").press("ControlOrMeta+Enter");
    await expect(dialog).toHaveCount(0);
    const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Task created" });
    await expect(toast).toContainText("Ship the mobile build");
    await toast.getByRole("button", { name: "Open" }).click();
    await expect(page).toHaveURL(/\/tasks\/tsk000000077$/);
  });

  test("without an agent it offers creation without discarding the task", async ({ page }) => {
    await openApp(page, "/board", { state: fresh({ agents: [] }) });
    await page.keyboard.press("n");
    const dialog = page.getByRole("dialog", { name: "New task" });
    await expect(dialog.getByLabel("Agent", { exact: true })).toContainText("Choose an agent");
    const submit = dialog.getByRole("button", { name: /Start task/ });
    await expect(submit).toHaveAttribute("aria-disabled", "true");
    await submit.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Create an agent first");
    await dialog.getByLabel("Agent", { exact: true }).click();
    await page.getByRole("button", { name: "New agent…", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "New agent", exact: true })).toBeVisible();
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

  test("a command copied with a trailing line break pastes as its one line", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openApp(page, "/board", { state: fresh() });
    await page.getByRole("button", { name: /^Project:/ }).click();
    await page.getByRole("menuitem", { name: "Add project" }).click();
    const dialog = page.getByRole("dialog", { name: "Add project" });
    for (const [label, copied, kept] of [
      ["Setup command", "bun install && cp ../.env .\n", "bun install && cp ../.env ."],
      ["Check command", "bun test\r\n\r\n", "bun test"],
    ] as const) {
      const field = dialog.getByLabel(label);
      await page.evaluate((text) => navigator.clipboard.writeText(text), copied);
      await field.focus();
      await page.keyboard.press("ControlOrMeta+v");
      await expect(field).toHaveValue(kept);
      await expect(field).not.toHaveAttribute("aria-invalid", "true");
    }
  });

  test("a pasted command with a line break is refused, never joined", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const posts: unknown[] = [];
    await page.route("**/api/projects", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      posts.push(route.request().postDataJSON());
      return route.fulfill({ status: 400, json: { error: "path: stop here" } });
    });
    await openApp(page, "/board", { state: fresh() });
    await page.getByRole("button", { name: /^Project:/ }).click();
    await page.getByRole("menuitem", { name: "Add project" }).click();
    const dialog = page.getByRole("dialog", { name: "Add project" });
    await dialog.getByLabel("Folder").fill("/Users/sample/app");

    for (const label of ["Setup command", "Check command"]) {
      const field = dialog.getByLabel(label);
      await page.evaluate(() => navigator.clipboard.writeText("bun install\ncp ../.env ."));
      await field.focus();
      await page.keyboard.press("ControlOrMeta+v");
      await expect(field).toHaveValue("");
      await expect(field).toHaveAccessibleDescription("Use one line — join the commands with &&");
      await expect(field).toHaveAttribute("aria-invalid", "true");
    }

    // One line pastes as it is, and typing clears the refusal.
    const setup = dialog.getByLabel("Setup command");
    await page.evaluate(() => navigator.clipboard.writeText("bun install && cp ../.env ."));
    await setup.focus();
    await page.keyboard.press("ControlOrMeta+v");
    await expect(setup).toHaveValue("bun install && cp ../.env .");
    await expect(setup).not.toHaveAttribute("aria-invalid", "true");
    await dialog.getByRole("button", { name: "Add project" }).click();
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0]).toMatchObject({ setupCommand: "bun install && cp ../.env ." });
    expect(posts[0]).not.toHaveProperty("checkCommand");
  });
});

test("review 8: the working Board hover keeps its original content and right placement", async ({
  page,
}) => {
  const state = fresh();
  const task = state.tasks.find((task) => task.status === "working" && task.parentTaskId === null);
  if (!task) throw new Error("No working fixture task");
  task.updatedAt = Date.now();
  task.activity = "Review activity from core";
  await page.addInitScript((id) => localStorage.setItem("vataha.project", id), task.projectId);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page, "/board", { state });
  await page.locator(`a[data-task-card="${task.id}"]`).hover();
  const hover = page.locator('[data-slot="hover-card-content"]');
  await expect(hover).toBeVisible();
  await expect(hover).toHaveAttribute("data-side", "right");
  await expect(hover).not.toContainText(task.activity);
  await expect(hover.locator("p").first()).toHaveText(
    task.prompt
      .split("\n")
      .filter((line) => line.trim())
      .slice(0, 4)
      .join("\n"),
  );
  await expect(hover.locator("dt").first()).toHaveText("Project");
  await shoot(page, "board-hover-regression", undefined, async () => {
    if (page.viewportSize()?.width === 390)
      await page.getByRole("radio", { name: /^Working/ }).click();
    await page.locator(`a[data-task-card="${task.id}"]`).hover();
  });
});
