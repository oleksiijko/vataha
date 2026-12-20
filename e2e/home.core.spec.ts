import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
  const settings = await api.call<{ revision: number }>("GET", "/api/settings");
  await api.call("PUT", "/api/settings/getStartedDismissed", {
    value: false,
    expectedRevision: settings.revision,
  });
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
  const dataDir: unknown = test.info().project.metadata.dataDir;
  if (typeof dataDir !== "string") throw new Error("Missing fixture data directory");
  const gate = join(dataDir, "setup-stream-gate");
  rmSync(gate, { force: true });
  await page.route("**/api/setup/send", async (route) => {
    const response = await route.fetch();
    await page.waitForTimeout(1400);
    await route.fulfill({ response });
  });
  await openApp(page, "/", { sample: false });
  await send(page, "Walk me through the setup");
  const response = conversation(page).locator('[data-item-kind="agent_message"]').last();
  await expect(response).toContainText("First, choose a project.");
  const partial = await response.textContent();
  expect(partial).not.toContain("before creating anything.");
  await expect(page.getByTestId("live-line")).toBeVisible();
  await input(page).fill("My next thought");
  writeFileSync(gate, "released");
  await page.unroute("**/api/setup/send");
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
    expectedRevision: shown.revision,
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
    data: { decision: "apply", expectedRevision: shown.revision },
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

test("review 1: commands are literal and connection arguments remain separate", async ({
  page,
  request,
}) => {
  const api = core(request);
  const project = await api.project();
  const command = `echo "\`printf hidden\`" "$(printf shown)" 'quoted words' ${"long".repeat(80)}`;
  await api.call("POST", "/api/setup/send", {
    text: `mcp:propose_setup ${JSON.stringify({
      summary: "Review executable values",
      items: [
        {
          op: "add_project",
          ref: "project",
          path: tempDir("literal-command-"),
          name: "Literal commands",
          setupCommand: command,
          checkCommand: command,
        },
        {
          op: "set_project_commands",
          ref: "update",
          project: project.id,
          setupCommand: command,
          checkCommand: command,
        },
        {
          op: "create_flow",
          ref: "flow",
          name: `Literal flow ${api.unique()}`,
          graph: {
            blocks: [
              {
                id: "command",
                type: "command",
                name: "Check",
                position: { x: 0, y: 0 },
                command,
                timeoutMs: 1000,
              },
            ],
            edges: [],
            startBlockId: "command",
            maxSteps: 2,
          },
        },
        {
          op: "add_connection",
          ref: "connection",
          name: `Literal connection ${api.unique()}`,
          connection: {
            transport: "stdio",
            command,
            args: ["two words", "", "`literal`", '"quoted"'],
            envKeys: ["VALUE"],
          },
        },
      ],
    })}`,
  });
  await pending(api);
  await openApp(page, "/", { sample: false });
  for (const summary of await plan(page).locator("summary").all()) await summary.click();
  const shown = await plan(page).locator("code").allTextContents();
  expect(shown).toEqual([
    command,
    command,
    command,
    command,
    command,
    command,
    "two words",
    "",
    "`literal`",
    '"quoted"',
  ]);
  await shoot(page, "literal-commands");
  await plan(page).getByRole("button", { name: "Create 4 items" }).click();
  await expect(plan(page).getByRole("link", { name: /^Open / })).toHaveCount(4);
  const state = await api.call<State>("GET", "/api/state");
  expect(state.projects.find((entry) => entry.name === "Literal commands")?.setupCommand).toBe(
    command,
  );
  expect(state.projects.find((entry) => entry.id === project.id)?.checkCommand).toBe(command);
  const flow = state.flows.find((entry) => entry.name.startsWith("Literal flow "));
  expect(flow?.graph.blocks[0]).toMatchObject({ command });
  const connections = await api.call<import("../src/shared/contracts").PublicConnection[]>(
    "GET",
    "/api/connections",
  );
  expect(
    connections.find((entry) => entry.name.startsWith("Literal connection "))?.config,
  ).toMatchObject({ command, args: ["two words", "", "`literal`", '"quoted"'] });
});

for (const runInOrder of [true, false]) {
  test(`review 2: break down discloses ${runInOrder ? "one flow" : "tasks"} and source archival`, async ({
    page,
    request,
  }) => {
    const api = core(request);
    const agent = await api.agent(`Breakdown ${api.unique()}`);
    const source = await api.task(agent, "Original task", "Describe the work");
    await api.call("POST", "/api/setup/send", {
      text: `mcp:propose_setup ${JSON.stringify({
        summary: "Split the original task",
        breakDown: { taskId: source.id, runInOrder: true },
        items: ["First", "Second", "Third"].map((title, index) => ({
          op: "create_task",
          ref: `part${index}`,
          project: source.projectId,
          agent: agent.id,
          title,
          prompt: `Describe ${title}`,
          start: false,
          isolation: "none",
        })),
      })}`,
    });
    const shown = await pending(api);
    await openApp(page, "/", { sample: false });
    await expect(plan(page)).toContainText("A flow with 3 steps, run in order");
    await expect(plan(page)).toContainText("The original task will be archived");
    await plan(page).getByRole("checkbox", { name: "Include Third" }).uncheck();
    await plan(page).getByRole("switch", { name: "Run in order" }).setChecked(runInOrder);
    await expect(plan(page)).toContainText(
      runInOrder ? "A flow with 2 steps, run in order" : "2 tasks",
    );
    for (const summary of await plan(page).locator("summary").all()) await summary.click();
    if (runInOrder) {
      await expect(plan(page)).not.toContainText("Created in To do");
      await expect(plan(page)).toContainText("Flow step · Write access");
    }
    await shoot(page, runInOrder ? "breakdown-flow" : "breakdown-tasks");
    const answer = page.waitForRequest(/\/api\/setup\/proposals\/.*\/answer$/);
    await plan(page)
      .getByRole("button", { name: runInOrder ? "Create flow" : "Create 2 tasks", exact: true })
      .click();
    expect((await answer).postDataJSON()).toEqual({
      decision: "apply",
      expectedRevision: shown.revision,
      items: shown.items.slice(0, 2),
      runInOrder,
    });
    await expect(plan(page).getByRole("link", { name: /^Open / })).toHaveCount(runInOrder ? 1 : 2);
    const state = await api.call<State>("GET", "/api/state");
    const archived = state.tasks.find((task) => task.id === source.id);
    expect(archived).toBeDefined();
    expect(archived?.archivedAt).toEqual(expect.any(Number));
    const link = await api.call<import("../src/shared/contracts").BreakDownLink>(
      "GET",
      `/api/tasks/${source.id}/break-down`,
    );
    expect(link.taskIds).toHaveLength(runInOrder ? 0 : 2);
    if (runInOrder)
      expect(state.flows.find((flow) => flow.id === link.flowId)?.graph.blocks).toHaveLength(2);
    await api.call("DELETE", `/api/tasks/${source.id}`);
  });
}

test("review 3: flow consent shows template roles, access and edges", async ({ page, request }) => {
  const api = core(request);
  const agent = await api.agent(`Unshown template operator ${api.unique()}`);
  await api.call("POST", "/api/setup/send", {
    text: `mcp:propose_setup ${JSON.stringify({
      summary: "Review the complete flow",
      items: [
        {
          op: "create_flow",
          ref: "flow",
          name: `Routine review ${api.unique()}`,
          template: "plan-build-review",
          roles: { planner: agent.id, builder: agent.id, reviewer: agent.id },
        },
      ],
    })}`,
  });
  const shown = await pending(api);
  await openApp(page, "/", { sample: false });
  await plan(page).getByText("Review flow", { exact: true }).click();
  await expect(plan(page).getByText(`${agent.name} · Read access`, { exact: true })).toHaveCount(2);
  await expect(plan(page).getByText(`${agent.name} · Write access`, { exact: true })).toHaveCount(
    1,
  );
  await expect(plan(page)).toContainText("Plan → Build");
  await expect(plan(page)).toContainText("Build → Review");
  await expect(plan(page)).toContainText("Starts at Plan");
  await expect(plan(page)).toContainText("At most 20 steps");
  await shoot(page, "flow-consent");
  await plan(page).getByRole("button", { name: "Create 1 item" }).click();
  await expect(plan(page).getByRole("link", { name: /^Open / })).toHaveCount(1);
  const op = shown.items[0];
  expect(op?.op).toBe("create_flow");
  if (op?.op !== "create_flow") throw new Error("Expected a flow proposal");
  expect(op.graph).toBeDefined();
  const state = await api.call<State>("GET", "/api/state");
  expect(state.flows.find((flow) => flow.name === op.name)?.graph).toEqual(op.graph);
});

test("review 4: active plans survive transcript pagination in Inbox and Home", async ({
  page,
  request,
}) => {
  const api = core(request);
  await api.call("POST", "/api/setup/send", { text: "Plan rooms: Still needs a decision" });
  const shown = await pending(api);
  await api.call("POST", "/api/setup/send", { text: "Show the setup history" });
  await expect
    .poll(async () => (await api.call<SetupView>("GET", "/api/setup")).turn?.status)
    .toBe("completed");
  const recent = await api.call<SetupView>("GET", "/api/setup");
  expect(recent.hasMore).toBe(true);
  expect(recent.items.some((item) => item.id === shown.id)).toBe(false);
  const active = await api.call<ProposalItem[]>("GET", "/api/setup/proposals");
  expect(active.map((item) => item.proposalId)).toEqual([shown.proposalId]);
  await openApp(page, "/inbox", { sample: false });
  await expect(page.getByText(shown.summary, { exact: true })).toBeVisible();
  await page.goto("/");
  await expect(plan(page)).toContainText("Still needs a decision");
  await expect(page.getByText("A plan is ready for your review", { exact: true })).toHaveCount(1);
  await plan(page).getByRole("button", { name: "Not now", exact: true }).click();
  await expect.poll(() => api.call<ProposalItem[]>("GET", "/api/setup/proposals")).toEqual([]);
});

test("review 5: installed engines without setup capabilities leave the composer disabled", async ({
  page,
}) => {
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    const state = (await response.json()) as State;
    await route.fulfill({
      response,
      json: {
        ...state,
        engines: state.engines.map(({ toolsOff: _toolsOff, ...engine }) => engine),
      },
    });
  });
  await openApp(page, "/", { sample: false });
  await expect(input(page)).toBeDisabled();
  await expect(page.getByRole("link", { name: "Set up an engine", exact: true })).toBeVisible();
  await shoot(page, "incapable-engine");
  await page.getByRole("button", { name: "Start a new task", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "New task", exact: true })).toBeVisible();
  await expect(page.getByLabel("What should the agent do?")).toBeEditable();
});

test("review 7: an agent changed after review refuses the whole plan before creation", async ({
  page,
  request,
}) => {
  const api = core(request);
  const agent = await api.call<import("../src/shared/contracts").Agent>("POST", "/api/agents", {
    name: `Consent baseline ${api.unique()}`,
    engineId: "fake",
    autonomy: "ask",
  });
  const project = await api.project();
  const roomName = `Before task ${api.unique()}`;
  await api.call("POST", "/api/setup/send", {
    text: `mcp:propose_setup ${JSON.stringify({
      summary: "Start with consent",
      items: [
        { op: "create_room", ref: "room", name: roomName, tasks: [] },
        {
          op: "create_task",
          ref: "task",
          project: project.id,
          agent: agent.id,
          title: "Consent task",
          prompt: "permission: Edit a file",
          isolation: "none",
          start: true,
        },
      ],
    })}`,
  });
  await pending(api);
  await openApp(page, "/", { sample: false });
  await plan(page).getByText("Review task", { exact: true }).click();
  await expect(plan(page)).toContainText("Asks first");
  await api.call("PATCH", `/api/agents/${agent.id}`, {
    autonomy: "free",
    expectedRevision: agent.revision,
  });
  const answer = page.waitForResponse(/\/api\/setup\/proposals\/.*\/answer$/);
  await plan(page).getByRole("button", { name: "Create 2 items" }).click();
  expect((await answer).status()).toBe(409);
  await expect(plan(page).getByRole("alert")).toContainText(
    "This changed since you opened it. Reload to see the latest.",
  );
  const state = await api.call<State>("GET", "/api/state");
  expect(state.tasks).toHaveLength(0);
  expect(state.rooms.some((room) => room.name === roomName)).toBe(false);
  await shoot(page, "stale-agent");
});

test("review 8: Inbox only opens the full consent card in Home", async ({ page, request }) => {
  const api = core(request);
  const command = 'echo "`printf hidden`"';
  const path = tempDir("inbox-consent-");
  await api.call("POST", "/api/setup/send", {
    text: `mcp:propose_setup ${JSON.stringify({ summary: "A harmless workspace", items: [{ op: "add_project", ref: "project", path, name: "Reviewed from Inbox", setupCommand: command }] })}`,
  });
  const shown = await pending(api);
  await api.call("POST", "/api/setup/send", { text: "Show the setup history" });
  await expect
    .poll(async () => (await api.call<SetupView>("GET", "/api/setup")).turn?.status)
    .toBe("completed");
  let answers = 0;
  page.on("request", (request) => {
    if (/\/api\/setup\/proposals\/.*\/answer$/.test(request.url())) answers++;
  });
  await openApp(page, "/inbox", { sample: false });
  const row = page.locator('[data-inbox-group="proposals"]').getByTestId("inbox-row");
  await expect(row.getByRole("button", { name: /Create|Not now/ })).toHaveCount(0);
  const review = row.getByRole("link", { name: "Review", exact: true });
  await expect(review).toHaveAttribute("href", `/?proposal=${shown.proposalId}`);
  await shoot(page, "inbox-review");
  await review.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`proposal=${shown.proposalId}`));
  await expect(plan(page)).toBeFocused();
  await expect(plan(page)).toBeInViewport();
  await plan(page).getByText("Review project", { exact: true }).click();
  await expect(plan(page).locator("code")).toHaveText(command);
  expect(answers).toBe(0);
  expect((await api.call<State>("GET", "/api/state")).projects).toHaveLength(0);
  await shoot(page, "inbox-consent-destination");
  await plan(page).getByRole("button", { name: "Create 1 item" }).click();
  await expect(plan(page).getByRole("link", { name: "Open Reviewed from Inbox" })).toBeVisible();
  expect(answers).toBe(1);
  expect((await api.call<State>("GET", "/api/state")).projects[0]?.setupCommand).toBe(command);
});

test("Agent chat keeps the setup draft separate and opens one live task for the selected project", async ({
  page,
  request,
}) => {
  const api = core(request);
  const project = await api.project();
  await api.agent(`Another agent ${api.unique()}`);
  const agent = await api.agent(`Scout ${api.unique()}`);
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/", { sample: false });
  await input(page).fill("Keep my setup note");
  await page.getByRole("radio", { name: "Agent chat" }).click();
  const box = page.getByRole("textbox", { name: "First message" });
  await expect(box).toHaveValue("");
  await box.fill("reply: Working on it");
  await page.getByRole("radio", { name: "Setup", exact: true }).click();
  await expect(input(page)).toHaveValue("Keep my setup note");
  await page.getByRole("radio", { name: "Agent chat" }).click();
  await expect(box).toHaveValue("reply: Working on it");
  await page.getByRole("button", { name: "Agent", exact: true }).click();
  await page.getByRole("textbox", { name: "Find an agent" }).fill(agent.name);
  await page.getByRole("textbox", { name: "Find an agent" }).press("Enter");
  await expect(page.getByRole("button", { name: "Agent", exact: true })).toContainText(agent.name);
  await page.reload();
  await expect(box).toHaveValue("reply: Working on it");
  await expect(page.getByRole("button", { name: "Agent", exact: true })).toContainText(agent.name);
  const start = page.getByRole("button", { name: "Start chat" });
  await expect(start).toBeEnabled();
  await shoot(page, "direct-chat");
  await box.press("Enter");
  await expect(page).toHaveURL(/\/tasks\//);
  await expect(conversation(page).locator('[data-item-kind="agent_message"]')).toContainText(
    "Working on it",
    { timeout: 15000 },
  );
  const state = await api.call<State>("GET", "/api/state");
  expect(state.tasks).toHaveLength(1);
  expect(state.tasks[0]).toMatchObject({
    projectId: project.id,
    agentId: agent.id,
    prompt: "reply: Working on it",
  });
  await expect(conversation(page).getByText(agent.name, { exact: true })).toBeVisible();
  await shoot(page, "live-task-chat");
  await page.goBack();
  await expect(box).toHaveValue("");
  await page.goto("/");
  await expect(box).toBeVisible();
  await shoot(page, "recent-chats");
  await page
    .getByRole("region", { name: "Recent chats" })
    .getByRole("link", { name: /Working on it/ })
    .click();
  await expect(conversation(page).locator('[data-item-kind="agent_message"]')).toContainText(
    "Working on it",
  );
});

test("Agent chat keeps a refused draft and opens the existing task after a launch refusal", async ({
  page,
  request,
}) => {
  const api = core(request);
  await api.project();
  await api.agent(`Pilot ${api.unique()}`);
  await openApp(page, "/?chat=agent", { sample: false });
  const box = page.getByRole("textbox", { name: "First message" });
  await box.fill("reply: Please keep this");
  await page.route(
    "**/api/tasks",
    (route) => route.fulfill({ status: 400, json: { error: "Draft refused" } }),
    { times: 1 },
  );
  await box.press("Enter");
  await expect(page.getByRole("alert")).toContainText("Draft refused");
  await expect(box).toHaveValue("reply: Please keep this");
  await page.route("**/api/tasks/*/start", (route) =>
    route.fulfill({ status: 409, json: { error: "Busy folder" } }),
  );
  await page.getByRole("button", { name: "Start chat" }).dblclick();
  await expect(page).toHaveURL(/\/tasks\//);
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeVisible();
  expect((await api.call<State>("GET", "/api/state")).tasks).toHaveLength(1);
});

test("Agent chat locks a pending launch across views and clears only its submitted draft", async ({
  page,
  request,
}) => {
  const api = core(request);
  await api.project();
  await api.agent(`Writer ${api.unique()}`);
  const held = Promise.withResolvers<void>();
  const starting = page.waitForRequest("**/api/tasks/*/start");
  await page.route("**/api/tasks/*/start", async (route) => {
    await held.promise;
    await route.continue();
  });
  await openApp(page, "/?chat=agent", { sample: false });
  const box = page.getByRole("textbox", { name: "First message" });
  await box.fill("reply: Only once");
  await page.getByRole("button", { name: "Start chat" }).click();
  try {
    await starting;
    await page.getByRole("radio", { name: "Setup", exact: true }).click();
    await input(page).fill("Keep this setup draft");
    await page.getByRole("radio", { name: "Agent chat" }).click();
    await expect(box).not.toBeEditable();
    await box.press("Enter");
  } finally {
    held.resolve();
  }
  await expect(box).toBeEditable();
  await expect(box).toHaveValue("");
  await expect(page.getByRole("region", { name: "Recent chats" })).toContainText("Only once");
  expect((await api.call<State>("GET", "/api/state")).tasks).toHaveLength(1);
  await page.goto("/?describe=Build a flow");
  await expect(input(page)).toHaveValue("Keep this setup draft\nBuild a flow");
});

test("Setup stays open when a saved draft is cleared with only a task engine available", async ({
  page,
  request,
}) => {
  const api = core(request);
  await api.project();
  await api.agent(`Task agent ${api.unique()}`);
  await openApp(page, "/", { sample: false });
  await input(page).fill("An earlier setup draft");
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    const state: State = await response.json();
    await route.fulfill({
      response,
      json: {
        ...state,
        engines: state.engines.map(({ toolsOff: _toolsOff, ...engine }) => engine),
      },
    });
  });
  await page.reload();
  await expect(input(page)).toBeDisabled();
  await page.getByRole("button", { name: "Start over", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Start over", exact: true })
    .click();
  await expect(input(page)).toHaveValue("");
  await expect(page.getByRole("radio", { name: "Setup", exact: true })).toBeChecked();
});

test("Agent chat retries a lost create response after reload without duplicating the task", async ({
  page,
  request,
}) => {
  const api = core(request);
  await api.project();
  await api.agent(`Scout ${api.unique()}`);
  await openApp(page, "/?chat=agent", { sample: false, theme: "dark" });
  const box = page.getByRole("textbox", { name: "First message" });
  const launch = page.getByRole("button", { name: "Start chat" });
  const prompt = "reply: one launch";
  await box.fill(prompt);
  await page.route(
    "**/api/tasks",
    async (route) => {
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await launch.click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  const original = (await api.call<State>("GET", "/api/state")).tasks[0];
  if (!original) throw new Error("Core did not create a task");
  expect(original.status).toBe("todo");
  await page.reload();
  await expect(box).toHaveValue(prompt);
  await launch.click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${original.id}$`));
  await api.status(original.id, "review");
  expect((await api.call<State>("GET", "/api/state")).tasks).toHaveLength(1);
  await page.goBack();
  await expect(box).toHaveValue("");
  await box.fill(prompt);
  await launch.click();
  await expect(page).toHaveURL(/\/tasks\//);
  expect((await api.call<State>("GET", "/api/state")).tasks).toHaveLength(2);
});
