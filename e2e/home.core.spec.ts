import { expect, type Page, test } from "@playwright/test";
import type { ProposalItem, SetupView, State } from "../src/shared/contracts";
import { core, shoot } from "./crew";
import { openApp, tempDir, token } from "./support";

test.describe.configure({ mode: "default" });
const input = (page: Page) => page.getByRole("textbox", { name: "Message the setup assistant" });
const plan = (page: Page) => page.locator('[data-item-kind="proposal"]').last();
const conversation = (page: Page) =>
  page.getByRole("region", { name: "Conversation", exact: true });

async function send(page: Page, text: string) {
  await input(page).fill(text);
  await input(page).press("Enter");
  await expect(input(page)).toHaveValue("");
}

async function pending(api: ReturnType<typeof core>): Promise<ProposalItem> {
  let result: ProposalItem | undefined;
  await expect
    .poll(async () => {
      const view = await api.call<SetupView>("GET", "/api/setup");
      result = view.items.find(
        (item): item is ProposalItem => item.kind === "proposal" && item.status === "pending",
      );
      return Boolean(result);
    })
    .toBe(true);
  if (!result) throw new Error("The fake assistant did not propose a plan");
  return result;
}

test.beforeEach(async ({ request }) => {
  const api = core(request);
  const fresh = await api.call<SetupView>("POST", "/api/setup/reset");
  expect(fresh.session?.engineId).toBe("fake");
  await api.call("PUT", "/api/settings/getStartedDismissed", { value: false });
  const state = await api.call<State>("GET", "/api/state");
  for (const task of state.tasks) await api.call("DELETE", `/api/tasks/${task.id}`);
  for (const project of state.projects) await api.call("DELETE", `/api/projects/${project.id}`);
});

test("empty Home, suggestions, both entry links, and a draft across reload", async ({ page }) => {
  await openApp(page, "/", { sample: false });
  await expect(page.getByRole("heading", { name: "What should the crew do?" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Get started" })).toContainText("1 of 3");
  await shoot(page, "empty");
  for (const name of ["Set up a project", "Break down a goal", "Build a flow"]) {
    await input(page).fill("");
    await page.getByRole("button", { name, exact: true }).click();
    await expect(input(page)).not.toHaveValue("");
    await expect(input(page)).toBeFocused();
  }
  await input(page).fill("Keep this unsent draft");
  await page.reload();
  await expect(input(page)).toHaveValue("Keep this unsent draft");
  await page.goto("/?prompt=Create%20a%20flow%20that%20");
  await expect(input(page)).toHaveValue("Keep this unsent draft\nCreate a flow that ");
  await expect(page).toHaveURL(/\/$/);
  await page.reload();
  await expect(input(page)).toHaveValue("Keep this unsent draft\nCreate a flow that ");
  await page.goto("/?describe=Review%20the%20result");
  await expect(input(page)).toHaveValue(
    "Keep this unsent draft\nCreate a flow that \nReview the result",
  );
  await shoot(page, "draft");
});

test("send streams real deltas, retains new typing, and groups tool work", async ({ page }) => {
  await openApp(page, "/", { sample: false });
  await send(page, "Walk me through the setup");
  const response = conversation(page).locator('[data-item-kind="agent_message"]').last();
  await expect(response).toContainText("First, choose a project.");
  const partial = await response.textContent();
  expect(partial).not.toContain("before creating anything.");
  await expect(page.getByTestId("live-line")).toBeVisible();
  await input(page).fill("My next thought");
  await expect(response).toContainText("before creating anything.");
  await expect(page.getByTestId("live-line")).toHaveCount(0);
  await expect(response).toHaveText(
    "First, choose a project. Then give an agent a small task with a clear check. Review the plan before creating anything.",
  );
  await expect(input(page)).toHaveValue("My next thought");
  await shoot(page, "conversation");
  await send(page, `Plan rooms: Research ${Date.now()}; Review ${Date.now()}`);
  await expect(plan(page).getByRole("button", { name: "Create 2 items" })).toBeVisible();
  await expect(conversation(page).locator('[data-block="work"]')).toBeVisible();
  await expect(conversation(page).locator("pre")).toHaveCount(0);
  await expect(conversation(page)).not.toContainText("mcp:");
  await shoot(page, "plan");
});

test("checked rows create real objects, unchecked rows do not, and results Open", async ({
  page,
  request,
}) => {
  const api = core(request);
  const path = tempDir("home-crew-");
  await openApp(page, "/", { sample: false });
  await send(page, `Set up a crew in ${path}`);
  await expect(plan(page).getByRole("checkbox")).toHaveCount(5);
  const shown = await pending(api);
  const room = shown.items.find((item) => item.op === "create_room");
  if (room?.op !== "create_room") throw new Error("No room in the fixture");
  await plan(page)
    .getByRole("checkbox", { name: `Include ${room.name}` })
    .uncheck();
  await expect(plan(page).getByRole("button", { name: "Create 4 items" })).toBeVisible();
  await shoot(page, "selected-plan");
  const answer = page.waitForRequest(/\/api\/setup\/proposals\/.*\/answer$/);
  await plan(page).getByRole("button", { name: "Create 4 items" }).click();
  const posted = await answer;
  expect(posted.url()).toContain(shown.proposalId);
  expect(posted.postDataJSON()).toEqual({
    decision: "apply",
    items: shown.items.filter((item) => item.ref !== room.ref),
  });
  await expect(plan(page).getByRole("link", { name: /^Open / })).toHaveCount(4);
  const state = await api.call<State>("GET", "/api/state");
  expect(state.rooms.some((entry) => entry.name === room.name)).toBe(false);
  expect(
    state.projects.some(
      (entry) =>
        entry.path === path ||
        entry.path.replace(/^\/private/, "") === path.replace(/^\/private/, ""),
    ),
  ).toBe(true);
  expect(state.tasks).toHaveLength(1);
  await expect(page.getByRole("region", { name: "Get started" })).toHaveCount(0);
  await shoot(page, "created");
  await plan(page)
    .getByRole("link", { name: /^Open Review the setup/ })
    .click();
  await expect(page).toHaveURL(/\/tasks\//);
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeVisible();
});

test("Not now creates nothing and cannot be answered twice", async ({ page, request }) => {
  const api = core(request);
  const name = `Later ${Date.now()}`;
  await openApp(page, "/", { sample: false });
  await send(page, `Plan rooms: ${name}`);
  const shown = await pending(api);
  await plan(page).getByRole("button", { name: "Not now", exact: true }).click();
  await expect(plan(page)).toContainText("Nothing created");
  expect(
    (await api.call<State>("GET", "/api/state")).rooms.some((room) => room.name === name),
  ).toBe(false);
  const response = await request.post(`/api/setup/proposals/${shown.proposalId}/answer`, {
    headers: { Authorization: `Bearer ${token()}` },
    data: { decision: "apply" },
  });
  expect(response.status()).toBe(409);
  await shoot(page, "dismissed");
});

test("stale consent receives 409 and refreshes the replaced card without retrying", async ({
  page,
  request,
}) => {
  const api = core(request);
  let hold = false;
  await page.routeWebSocket(/\/ws$/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => {
      if (!hold) socket.send(message);
    });
  });
  await openApp(page, "/", { sample: false });
  const stamp = Date.now();
  await send(page, `Plan rooms: Old ${stamp}`);
  const old = await pending(api);
  hold = true;
  await api.call("POST", "/api/setup/send", { text: `Plan rooms: New ${stamp}` });
  await expect
    .poll(async () =>
      (await api.call<SetupView>("GET", "/api/setup")).items.some(
        (item) =>
          item.kind === "proposal" &&
          item.status === "pending" &&
          item.proposalId !== old.proposalId,
      ),
    )
    .toBe(true);
  const response = page.waitForResponse(/\/proposals\/.*\/answer$/);
  await plan(page).getByRole("button", { name: "Create 1 item", exact: true }).click();
  expect((await response).status()).toBe(409);
  await expect(page.getByRole("alert").filter({ hasText: "This plan was replaced" })).toBeVisible();
  await expect(plan(page).getByRole("checkbox", { name: `Include New ${stamp}` })).toBeVisible();
  const state = await api.call<State>("GET", "/api/state");
  expect(
    state.rooms.some((room) => room.name === `Old ${stamp}` || room.name === `New ${stamp}`),
  ).toBe(false);
  await shoot(page, "stale-plan");
});

test("a double click sends one answer and creates one object", async ({ page, request }) => {
  const api = core(request);
  await openApp(page, "/", { sample: false });
  const name = `Once ${Date.now()}`;
  await send(page, `Plan rooms: ${name}`);
  await expect(
    plan(page).getByRole("button", { name: "Create 1 item", exact: true }),
  ).toBeVisible();
  let requests = 0;
  await page.route("**/api/setup/proposals/*/answer", async (route) => {
    requests += 1;
    await new Promise((resolve) => setTimeout(resolve, 250));
    await route.continue();
  });
  await plan(page).getByRole("button", { name: "Create 1 item", exact: true }).dblclick();
  await expect(plan(page).getByRole("link", { name: `Open ${name}` })).toBeVisible();
  expect(requests).toBe(1);
  expect(
    (await api.call<State>("GET", "/api/state")).rooms.filter((room) => room.name === name),
  ).toHaveLength(1);
});

test("Get started follows projects and tasks, and dismissal persists in user settings", async ({
  page,
  request,
}) => {
  const api = core(request);
  await openApp(page, "/", { sample: false });
  const card = page.getByRole("region", { name: "Get started" });
  await expect(card).toContainText("1 of 3");
  await card.getByRole("button", { name: "Add a project" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await api.project();
  await expect(card).toContainText("2 of 3");
  await shoot(page, "get-started-progress");
  await card.getByRole("button", { name: "Dismiss Get started" }).click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(card).toHaveCount(0);
  expect(await api.call("GET", "/api/settings")).toMatchObject({ getStartedDismissed: true });
});

test("reset explains its loss, cancels the plan, keeps created objects and clears the draft", async ({
  page,
  request,
}) => {
  const api = core(request);
  const project = await api.project();
  await openApp(page, "/", { sample: false });
  await send(page, `Plan rooms: Reset ${Date.now()}`);
  const shown = await pending(api);
  await input(page).fill("This draft will go");
  await page.getByRole("button", { name: "Start over", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Items already created stay");
  await shoot(page, "reset-confirmation");
  await page.keyboard.press("Escape");
  await expect(input(page)).toHaveValue("This draft will go");
  await page.getByRole("button", { name: "Start over", exact: true }).click();
  await dialog.getByRole("button", { name: "Start over", exact: true }).click();
  await expect(page.getByRole("heading", { name: "What should the crew do?" })).toBeVisible();
  await expect(input(page)).toHaveValue("");
  await expect(input(page)).toBeFocused();
  const reset = await api.call<SetupView>("GET", "/api/setup");
  expect(reset.items).toEqual([]);
  expect(reset.session?.id).not.toBe(shown.sessionId);
  expect(
    (await api.call<State>("GET", "/api/state")).projects.some((entry) => entry.id === project.id),
  ).toBe(true);
  await page.reload();
  await expect(input(page)).toHaveValue("");
});

test("keyboard only, multiline entry, checkboxes and Open work at 390 px in both themes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/", { sample: false });
  const chip = page.getByRole("button", { name: "Build a flow", exact: true });
  for (
    let n = 0;
    n < 40 && !(await chip.evaluate((element) => element === document.activeElement));
    n++
  )
    await page.keyboard.press("Tab");
  await expect(chip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(input(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+A");
  const name = `Keys ${Date.now()}`;
  await page.keyboard.type(`Plan rooms: ${name}; Optional ${name}`);
  await page.keyboard.press("Shift+Enter");
  await expect(input(page)).toHaveValue(`Plan rooms: ${name}; Optional ${name}\n`);
  await page.keyboard.press("Enter");
  const check = plan(page).getByRole("checkbox", { name: `Include Optional ${name}` });
  await expect(check).toBeVisible();
  for (
    let n = 0;
    n < 50 && !(await check.evaluate((element) => element === document.activeElement));
    n++
  )
    await page.keyboard.press("Shift+Tab");
  await expect(check).toBeFocused();
  await page.keyboard.press("Space");
  await expect(check).not.toBeChecked();
  const create = plan(page).getByRole("button", { name: "Create 1 item", exact: true });
  for (
    let n = 0;
    n < 12 && !(await create.evaluate((element) => element === document.activeElement));
    n++
  )
    await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  const open = plan(page).getByRole("link", { name: `Open ${name}` });
  await expect(open).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
  await shoot(page, "keyboard-result");
  for (
    let n = 0;
    n < 45 && !(await open.evaluate((element) => element === document.activeElement));
    n++
  )
    await page.keyboard.press("Tab");
  await expect(open).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/rooms\//);
});

test("load failures, send refusals, and notices stay actionable", async ({ page }) => {
  let fail = true;
  await page.route("**/api/setup", (route) =>
    fail ? route.fulfill({ status: 503, json: { error: "A test outage" } }) : route.continue(),
  );
  await openApp(page, "/", { sample: false });
  await expect(page.getByRole("heading", { name: "Home could not be loaded" })).toBeVisible();
  await shoot(page, "load-error");
  fail = false;
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(input(page)).toBeVisible();
  await page.route("**/api/setup/send", (route) =>
    route.fulfill({
      status: 409,
      json: { error: "Only an engine with its own tools turned off can run this chat." },
    }),
  );
  await input(page).fill("Please help me");
  await input(page).press("Enter");
  await expect(page.getByRole("alert")).toContainText(
    "Only an engine with its own tools turned off can run this chat.",
  );
  await expect(input(page)).toHaveValue("Please help me");
  await shoot(page, "send-refusal");
  await page.unroute("**/api/setup/send");
  await send(page, "Check the setup status");
  await expect(conversation(page)).toContainText("Your plan is safe to review.");
  await shoot(page, "notice");
});

test("loading has a visible state, and a reset from another tab replaces history", async ({
  page,
  request,
}) => {
  let release: () => void = () => {
    throw new Error("Loading fixture not ready");
  };
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/setup", async (route) => {
    await waiting;
    await route.continue();
  });
  await openApp(page, "/", { sample: false });
  try {
    await expect(page.getByRole("status", { name: "Loading the conversation" })).toBeVisible();
    await shoot(page, "loading");
  } finally {
    release();
  }
  await expect(input(page)).toBeVisible();
  await send(page, "Walk me through the setup");
  await expect(conversation(page)).toContainText("before creating anything.");
  await core(request).call("POST", "/api/setup/reset");
  await expect(page.getByRole("heading", { name: "What should the crew do?" })).toBeVisible();
  await send(page, "Plan rooms: After a reset");
  await expect(plan(page).getByRole("checkbox", { name: "Include After a reset" })).toBeVisible();
});

test("a refused row selection keeps its choices and shows the core sentence", async ({ page }) => {
  await openApp(page, "/", { sample: false });
  await send(page, `Set up a crew in ${tempDir("home-dependencies-")}`);
  await expect(plan(page).getByRole("checkbox")).toHaveCount(5);
  const project = plan(page).getByRole("checkbox", { name: /^Include Atlas/ });
  await project.uncheck();
  const response = page.waitForResponse(/\/proposals\/.*\/answer$/);
  await plan(page).getByRole("button", { name: "Create 4 items" }).click();
  const refused = await response;
  expect(refused.status()).toBe(400);
  const body: unknown = await refused.json();
  if (!body || typeof body !== "object" || !("error" in body) || typeof body.error !== "string")
    throw new Error("No core refusal");
  await expect(plan(page).getByRole("alert")).toHaveText(body.error);
  await expect(project).not.toBeChecked();
  await plan(page).getByText("Review task", { exact: true }).click();
  await expect(plan(page)).toContainText("Project: Atlas");
  await shoot(page, "selection-refused");
  await project.check();
  await plan(page).getByRole("button", { name: "Create 5 items" }).click();
  await expect(plan(page).getByRole("link", { name: /^Open / })).toHaveCount(5);
});

test("history follows streaming until scrolled up, then Jump to latest resumes it", async ({
  page,
}) => {
  await openApp(page, "/", { sample: false });
  await send(page, "Show the setup history");
  await expect(conversation(page)).toContainText("Step 60:");
  await page.reload();
  await expect(conversation(page)).toContainText("Step 60:");
  const older = page.waitForResponse((response) => response.url().includes("/api/setup?before="));
  await conversation(page).focus();
  await page.keyboard.press("Home");
  expect((await older).status()).toBe(200);
  await expect(page.getByRole("button", { name: "Jump to latest", exact: true })).toBeVisible();
  await shoot(page, "history");
  await page.getByRole("button", { name: "Jump to latest", exact: true }).click();
  await expect(page.getByRole("button", { name: "Jump to latest", exact: true })).toHaveCount(0);
  await expect(conversation(page).locator('[data-item-kind="agent_message"]').last()).toBeVisible();
});

test("a partial plan failure preserves created results and explains skipped rows", async ({
  page,
  request,
}) => {
  await openApp(page, "/", { sample: false });
  await send(page, `Set up an isolated crew in ${tempDir("home-not-git-")}`);
  await expect(plan(page).getByRole("checkbox")).toHaveCount(5);
  await plan(page).getByRole("button", { name: "Create 5 items" }).click();
  await expect(plan(page)).toContainText("Stopped at the item that failed");
  await expect(plan(page).getByRole("link", { name: /^Open / })).toHaveCount(2);
  await expect(plan(page).getByRole("alert")).toContainText("is not a git repository");
  await expect(plan(page).getByText("Skipped", { exact: true })).toHaveCount(2);
  const state = await core(request).call<State>("GET", "/api/state");
  expect(state.projects).toHaveLength(1);
  expect(state.tasks).toHaveLength(0);
  await shoot(page, "partial-failure");
});
