import {
  type APIRequestContext,
  expect,
  type Locator,
  type Page,
  test,
  type WebSocketRoute,
} from "@playwright/test";
import {
  type Agent,
  agentSchema,
  type Flow,
  flowRunSchema,
  flowSchema,
  itemsPageSchema,
  type Project,
  projectSchema,
  roomWithMembersSchema,
  serverFrameSchema,
  taskSchema,
} from "../src/shared/contracts";
import { core, shoot } from "./crew";
import { openApp } from "./support";

async function project(request: APIRequestContext, name = "Floor test project") {
  const found = projectSchema
    .array()
    .parse(await core(request).call("GET", "/api/projects"))
    .find((entry) => entry.name === name);
  if (!found) throw new Error(`Missing project ${name}`);
  return found;
}

async function visit(page: Page, scope: Project, path = "/floor") {
  await page.addInitScript((id) => localStorage.setItem("vataha.project", id), scope.id);
  await openApp(page, path, { sample: false });
  await expect(page.getByTestId("floor-page")).toBeVisible();
}

async function agent(request: APIRequestContext, name: string, autonomy: "ask" | "free" = "free") {
  const api = core(request);
  return agentSchema.parse(
    await api.call("POST", "/api/agents", {
      name: `${name} ${api.unique()}`,
      engineId: "fake",
      autonomy,
    }),
  );
}

async function task(
  request: APIRequestContext,
  scope: Project,
  worker: Agent,
  title: string,
  prompt = "reply: Ready to review",
) {
  return taskSchema.parse(
    await core(request).call("POST", "/api/tasks", {
      projectId: scope.id,
      agentId: worker.id,
      title,
      prompt,
      isolation: "worktree",
    }),
  );
}

const dot = (page: Page, worker: Agent) =>
  page.locator(`[data-floor-dot="${worker.id}"] [data-task-card]`);

async function dragTo(page: Page, from: Locator, to: Locator) {
  await from.scrollIntoViewIfNeeded();
  const start = await from.boundingBox();
  const end = await to.boundingBox();
  if (!start || !end) throw new Error("Missing drag endpoints");
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 });
  await page.mouse.up();
}

test.beforeEach(async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const scope = await project(request);
  const tasks = taskSchema.array().parse(await core(request).call("GET", "/api/tasks"));
  for (const task of tasks.filter(
    (entry) => entry.projectId === scope.id && entry.parentTaskId === null,
  ))
    await core(request).call("DELETE", `/api/tasks/${task.id}?force=true`);
});

test("live states, the shared hover card and chat sheet, menu, and keyboard", async ({
  page,
  request,
}) => {
  const scope = await project(request);
  const ada = await agent(request, "Ada");
  const bo = await agent(request, "Bohdan", "ask");
  const a = await task(
    request,
    scope,
    ada,
    "Check the API",
    "reply: Checking the API\ndelay: 120000",
  );
  const b = await task(request, scope, bo, "Review the schema", "permission: Edit the schema");
  await core(request).call("POST", "/api/rooms", { name: "API change", taskIds: [a.id, b.id] });
  await visit(page, scope);
  await expect(page.getByTestId("floor-todo")).toHaveCount(2);
  const glyph = dot(page, ada).getByTestId("agent-dot");
  await expect(glyph).toHaveCSS("width", "16px");
  await expect(glyph.locator("..")).toHaveCSS("width", "56px");
  await expect(glyph.locator("..")).toHaveCSS("height", "40px");
  await expect(glyph.locator("..")).toHaveCSS("border-radius", "8px");
  await dot(page, ada).hover();
  await expect(page.locator('[data-slot="hover-card-content"]')).toContainText("Checking the API");
  await shoot(page, "hover", undefined, () => dot(page, ada).hover());
  await dot(page, ada).focus();
  await page.keyboard.press("ArrowRight");
  await expect(dot(page, bo)).toBeFocused();
  await page.keyboard.press("Enter");
  const chat = page.getByRole("dialog", { name: "Task chat" });
  await expect(chat.getByRole("heading", { name: b.title })).toBeVisible();
  await shoot(page, "task-sheet");
  await page.keyboard.press("Escape");
  await expect(dot(page, bo)).toBeFocused();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "Start", exact: true })).toBeVisible();
  await shoot(page, "task-menu", undefined, async () => {
    await page.keyboard.press("Escape");
    await dot(page, bo).focus();
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menuitem", { name: "Start", exact: true })).toBeVisible();
  });
  await page.keyboard.press("Escape");
  await core(request).call("POST", `/api/tasks/${a.id}/start`);
  await expect(page.locator(`[data-floor-dot="${ada.id}"]`)).toHaveAttribute(
    "data-status",
    "working",
  );
  await expect(dot(page, ada).getByTestId("agent-dot")).toHaveAttribute("data-pulsing", "true");
  await core(request).call("POST", `/api/tasks/${b.id}/start`);
  await expect(page.getByTestId("floor-flag")).toContainText("Needs an answer");
  await page.getByRole("radio", { name: "Floor", exact: true }).focus();
  await page.mouse.move(12, 400);
  await expect(page.locator('[data-slot="hover-card-content"]')).toHaveCount(0);
  if (process.env.VATAHA_SHOTS_DIR)
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 10_000 });
  await shoot(page, "live-working-needs-you");
  await dot(page, bo).click();
  await expect(chat.getByRole("button", { name: "Allow once" })).toBeVisible();
  await chat.getByRole("button", { name: "Allow once" }).click();
  await core(request).status(b.id, "review");
  await chat.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("list", { name: "Tasks in review" })).toContainText(b.title);
  await dot(page, bo).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mark done" }).click();
  await expect(page.locator(`[data-floor-dot="${bo.id}"]`)).toHaveAttribute("data-status", "done");
  await expect(page.getByTestId("floor-flag")).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Tasks in review" })).toHaveCount(0);
  await dot(page, bo).click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Open/ }).click();
  await expect(chat).toBeVisible();
  await chat.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  await page
    .getByRole("dialog", { name: "Delete this task?" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(chat).toHaveCount(0);
  await expect(page).toHaveURL(/\/floor$/);
  await expect(dot(page, ada)).toBeFocused();
  await core(request).call("POST", `/api/tasks/${a.id}/stop`);
});

test("quiet work stops pulsing after 60 seconds, and messages use real room mentions", async ({
  page,
  request,
}) => {
  await page.clock.install();
  const scope = await project(request);
  const sender = await agent(request, "Sender");
  const receiver = await agent(request, "Receiver");
  const a = await task(
    request,
    scope,
    sender,
    "Coordinate changes",
    `delay: 3000\nmcp:room_post ${JSON.stringify({ text: "Please check the schema", to: [receiver.name.replaceAll(" ", "-")] })}\ndelay: 120000`,
  );
  const b = await task(request, scope, receiver, "Check the schema");
  const room = roomWithMembersSchema.parse(
    await core(request).call("POST", "/api/rooms", { name: "Schema", taskIds: [a.id, b.id] }),
  );
  await visit(page, scope);
  await core(request).call("POST", `/api/tasks/${a.id}/start`);
  const line = page.getByTestId("floor-message");
  await expect(line).toHaveCount(1, { timeout: 15_000 });
  await expect(line).toHaveCSS("stroke-width", "1px");
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
  await shoot(page, "room-message");
  await page.clock.resume();
  await page.clock.fastForward(2100);
  await expect(line).toHaveCount(0);
  await page.clock.fastForward(61_000);
  await expect(dot(page, sender).getByTestId("agent-dot")).toHaveAttribute("data-pulsing", "false");
  await dot(page, sender).hover();
  await expect(page.locator('[data-slot="hover-card-content"]')).toContainText("quiet for 1m");
  await shoot(page, "quiet", undefined, () => dot(page, sender).hover());
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setSystemTime(new Date());
  const member = room.members.find((member) => member.taskId === b.id);
  await core(request).call("POST", `/api/rooms/${room.id}/messages`, {
    text: `@${member?.handle} another check`,
  });
  await expect(line).toHaveCount(1);
  await expect(line).toHaveCSS("animation-name", "none");
  await page.clock.fastForward(2100);
  await expect(line).toHaveCount(0);
  await core(request).call("POST", `/api/tasks/${a.id}/stop`);
});

test("the core's tip opens its exact Advisor row", async ({ page, request }) => {
  await visit(page, await project(request, "Floor history"));
  const marker = page.getByTestId("floor-tip").first();
  await expect(marker).toBeVisible();
  await expect(marker.locator("svg")).toHaveCSS("width", "16px");
  await marker.hover();
  await expect(page.getByRole("tooltip")).toBeVisible();
  await shoot(page, "tip", undefined, () => marker.hover());
  await marker.click();
  await expect(page).toHaveURL(/\/advisor\?tip=/);
  await expect(page.locator('li[id^="advisor-tip-"]:focus')).toHaveCount(1);
  await shoot(page, "advisor-target");
});

test("review stacks show the newest three and keep every task reachable", async ({
  page,
  request,
}) => {
  const scope = await project(request);
  const reviewer = await agent(request, "Reviewer");
  for (const title of ["First review", "Second review", "Third review", "Newest review"]) {
    const entry = await task(request, scope, reviewer, title);
    await core(request).start(entry);
  }
  await visit(page, scope);
  const stack = page.getByRole("list", { name: "Tasks in review", exact: true });
  await expect(stack.getByRole("link")).toHaveText([
    "Newest review",
    "Third review",
    "Second review",
  ]);
  await shoot(page, "review-stack");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Show all 4 tasks in review" }).click();
  const all = page.getByRole("list", { name: "All tasks in review" });
  await expect(all.getByRole("button")).toHaveCount(4);
  const popupFits = async () => {
    await expect
      .poll(async () => {
        const box = await page.locator('[data-slot="popover-content"]').boundingBox();
        const width = page.viewportSize()?.width ?? 0;
        return !!box && box.x >= 0 && box.x + box.width <= width;
      })
      .toBe(true);
  };
  await popupFits();
  await shoot(page, "review-list", undefined, popupFits);
  await all.getByRole("button", { name: "Review First review", exact: true }).click();
  const chat = page.getByRole("dialog", { name: "Task chat" });
  await expect(chat.getByRole("heading", { name: "First review" })).toBeVisible();
  await chat.getByRole("button", { name: "Mark done", exact: true }).click();
  await chat.getByRole("button", { name: "Back", exact: true }).click();
  await expect(chat).toHaveCount(0);
  await expect(dot(page, reviewer)).toBeFocused();
});

async function flowFixture(request: APIRequestContext) {
  const api = core(request);
  const a = await agent(request, "Author");
  const b = await agent(request, "Reviewer");
  const flow = flowSchema.parse(
    await api.call("POST", "/api/flows", {
      name: `Floor flow ${api.unique()}`,
      graph: {
        blocks: [
          {
            id: "build",
            name: "Build",
            type: "agent",
            agentId: a.id,
            access: "write",
            instructions: 'mcp:finish {"summary":"Built"}',
            position: { x: 0, y: 0 },
          },
          {
            id: "review",
            name: "Review",
            type: "agent",
            agentId: a.id,
            access: "read",
            instructions: 'mcp:finish {"summary":"Reviewed"}',
            position: { x: 320, y: 0 },
          },
        ],
        edges: [],
        startBlockId: "build",
        maxSteps: 20,
      },
    }),
  );
  return { a, b, flow };
}

async function currentFlow(request: APIRequestContext, flow: Flow) {
  const found = flowSchema
    .array()
    .parse(await core(request).call("GET", "/api/flows"))
    .find((entry) => entry.id === flow.id);
  if (!found) throw new Error("Missing flow");
  return found;
}

test("Arrange drop, keyboard assignment, connection, and Run use the real routes", async ({
  page,
  request,
}) => {
  const { a, b, flow } = await flowFixture(request);
  await visit(page, await project(request), `/floor?flow=${flow.id}`);
  const tray = page.getByRole("toolbar", { name: "Agents to arrange" });
  await tray.getByRole("button").first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(tray.getByRole("button").nth(1)).toBeFocused();
  const room = page.locator('[data-floor-room="review"]');
  await dragTo(page, page.getByRole("button", { name: `Place ${b.name}`, exact: true }), room);
  await expect(room).toContainText(b.name);
  expect((await currentFlow(request, flow)).revision).toBe(flow.revision + 1);
  await page.getByRole("button", { name: `Place ${a.name}`, exact: true }).focus();
  await page.keyboard.press("Enter");
  let dialog = page.getByRole("dialog", { name: `Place ${a.name}` });
  await dialog.getByRole("combobox", { name: "Room" }).click();
  await page.getByRole("option", { name: "Review", exact: true }).click();
  await shoot(page, "place-dialog");
  await dialog.getByRole("button", { name: "Place agent" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(room).toContainText(a.name);
  const door = page.getByRole("button", { name: "Connect from Build" });
  await expect(door).toHaveCSS("width", "12px");
  await page.locator('[data-floor-room="build"]').hover();
  await dragTo(page, door, room);
  dialog = page.getByRole("dialog", { name: "Connect from Build" });
  await expect(dialog).toBeVisible();
  await shoot(page, "connect-dialog");
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByTestId("floor-connection")).toHaveCount(1);
  expect((await currentFlow(request, flow)).graph.edges[0]).toMatchObject({
    from: "build",
    to: "review",
  });
  await page.getByRole("heading", { name: new RegExp(flow.name) }).click();
  await page.mouse.move(12, 400);
  await shoot(page, "arrange");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  dialog = page.getByRole("dialog", { name: `Run ${flow.name}` });
  await dialog.getByLabel("Goal").fill("Check this flow");
  await shoot(page, "run-dialog");
  await dialog.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page).toHaveURL(/\/flow-runs\/[^/]+$/);
  await expect(page.getByRole("heading", { name: flow.name, exact: true })).toBeVisible();
});

test("Arrange prevents competing writes and leaves a failed move available to retry", async ({
  page,
  request,
}) => {
  const { b, flow } = await flowFixture(request);
  await visit(page, await project(request), `/floor?flow=${flow.id}`);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  await page.route(`**/api/flows/${flow.id}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    requests++;
    await held;
    await route.fulfill({ status: 503, json: { error: "Could not save the flow. Try again." } });
  });
  const place = page.getByRole("button", { name: `Place ${b.name}`, exact: true });
  const room = page.locator('[data-floor-room="review"]');
  await dragTo(page, place, room);
  await expect(place).toHaveAttribute("aria-disabled", "true");
  await place.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(requests).toBe(1);
  release();
  await expect(page.getByRole("alert").first()).toContainText("Could not save the flow");
  expect((await currentFlow(request, flow)).revision).toBe(flow.revision);
  await shoot(page, "arrange-error");
  await page.unroute(`**/api/flows/${flow.id}`);
  await page.setViewportSize({ width: 390, height: 844 });
  await place.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: `Place ${b.name}` });
  await dialog.getByRole("combobox", { name: "Room" }).click();
  await page.getByRole("option", { name: "Review", exact: true }).click();
  await dialog.getByRole("button", { name: "Place agent" }).click();
  await expect(room).toContainText(b.name);
  expect((await currentFlow(request, flow)).revision).toBe(flow.revision + 1);
});

test("a stale drop and connection return 409, reload, and never overwrite a newer graph", async ({
  page,
  request,
}) => {
  const { b, flow } = await flowFixture(request);
  let blockUpdates = false;
  await page.routeWebSocket(/\/ws$/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((data) => {
      const frame: unknown = JSON.parse(String(data));
      if (
        blockUpdates &&
        typeof frame === "object" &&
        frame !== null &&
        "t" in frame &&
        frame.t === "flow.updated"
      )
        return;
      socket.send(data);
    });
  });
  await visit(page, await project(request), `/floor?flow=${flow.id}`);
  blockUpdates = true;
  const newer = flowSchema.parse(
    await core(request).call("PATCH", `/api/flows/${flow.id}`, {
      name: "Changed elsewhere",
      expectedRevision: flow.revision,
    }),
  );
  const response = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" && response.url().endsWith(`/api/flows/${flow.id}`),
  );
  await dragTo(
    page,
    page.getByRole("button", { name: `Place ${b.name}`, exact: true }),
    page.locator('[data-floor-room="review"]'),
  );
  expect((await response).status()).toBe(409);
  await expect(page.getByRole("heading", { name: /Changed elsewhere/ })).toBeVisible();
  await expect(page.getByRole("alert").first()).toContainText("This changed since you opened it");
  expect((await currentFlow(request, flow)).graph).toEqual(flow.graph);
  await shoot(page, "arrange-conflict");
  await page.getByRole("button", { name: "Connect from Build" }).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Connect from Build" });
  await dialog.getByRole("combobox", { name: "Room" }).click();
  await page.getByRole("option", { name: "Review", exact: true }).click();
  await core(request).call("PATCH", `/api/flows/${flow.id}`, {
    name: "Changed twice",
    expectedRevision: newer.revision,
  });
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Room" })).toContainText("Review");
  await expect(
    page.getByRole("heading", { name: /Changed twice/, includeHidden: true }),
  ).toBeVisible();
  expect((await currentFlow(request, flow)).graph.edges).toHaveLength(0);
});

test("long agent, block and flow names stay inside their phone dialogs", async ({
  page,
  request,
}) => {
  const { b, flow } = await flowFixture(request);
  const worker = agentSchema.parse(
    await core(request).call("PATCH", `/api/agents/${b.id}`, {
      name: `Reviewer${"x".repeat(70)}`,
    }),
  );
  const name = `Review${"y".repeat(70)}`;
  const renamed = flowSchema.parse(
    await core(request).call("PATCH", `/api/flows/${flow.id}`, {
      expectedRevision: flow.revision,
      name: `Flow${"z".repeat(70)}`,
      graph: {
        ...flow.graph,
        blocks: flow.graph.blocks.map((block) =>
          block.id === "review" ? { ...block, name } : block,
        ),
      },
    }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await visit(page, await project(request), `/floor?flow=${flow.id}`);
  await page.getByRole("button", { name: `Place ${worker.name}`, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: `Place ${worker.name}` });
  await dialog.getByRole("combobox", { name: "Room" }).click();
  const options = page.getByRole("listbox");
  const box = await options.boundingBox();
  expect(box?.x).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
  await page.getByRole("option", { name, exact: true }).click();
  await expect(options).toHaveCount(0);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shoot(page, "long-place-dialog");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const run = page.getByRole("dialog", { name: `Run ${renamed.name}` });
  expect(await run.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shoot(page, "long-run-dialog");
});

test("empty, loading and error states recover; Board remembers the Floor", async ({
  page,
  request,
}) => {
  const scope = await project(request);
  await visit(page, scope);
  await expect(page.getByRole("heading", { name: "Nobody is working" })).toBeVisible();
  await shoot(page, "empty");
  await page.getByRole("button", { name: "New task", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "New task" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("radio", { name: "Board", exact: true }).click();
  await page.getByRole("radio", { name: "Floor", exact: true }).click();
  await page.goto("/board");
  await expect(page).toHaveURL(/\/floor$/);
  await page.getByRole("radio", { name: "Board", exact: true }).click();
  await expect(page).toHaveURL(/\/board$/);
  await shoot(page, "board-switch");
  await page.getByRole("radio", { name: "Floor", exact: true }).click();
  await expect(page).toHaveURL(/\/floor$/);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/state", async (route) => {
    await held;
    await route.fulfill({ status: 503, json: { error: "Temporarily unavailable" } });
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByRole("status", { name: "Loading the Floor" })).toBeVisible();
  await shoot(page, "loading");
  release();
  await expect(page.getByRole("heading", { name: "Could not load the Floor" })).toBeVisible();
  await shoot(page, "error");
  await page.unroute("**/api/state");
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Nobody is working" })).toBeVisible();
});

test("an empty flow and a missing flow have useful exits", async ({ page, request }) => {
  const flow = flowSchema.parse(
    await core(request).call("POST", "/api/flows", {
      name: `Empty floor ${core(request).unique()}`,
      graph: { blocks: [], edges: [], startBlockId: "", maxSteps: 20 },
    }),
  );
  await visit(page, await project(request), `/floor?flow=${flow.id}`);
  await expect(page.getByRole("heading", { name: "No blocks to arrange" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
  await shoot(page, "arrange-empty");
  await page.goto("/floor?flow=missing");
  await expect(page.getByRole("heading", { name: "Flow not found" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to Flows" })).toHaveAttribute("href", "/flows");
  await shoot(page, "flow-missing");
});

test("background dragging pans and a real two-finger gesture zooms at 390 px", async ({
  page,
  request,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium",
    "Playwright's native multi-touch input requires Chromium's CDP.",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await visit(page, await project(request, "Floor performance"));
  const zoom = page.getByRole("status", { name: "Zoom" });
  const before = Number.parseFloat((await zoom.textContent()) ?? "");
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        { x: 190, y: 690, id: 1 },
        { x: 250, y: 690, id: 2 },
      ],
    });
    for (let step = 1; step <= 5; step++)
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          { x: 190 - step * 12, y: 690, id: 1 },
          { x: 250 + step * 12, y: 690, id: 2 },
        ],
      });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect
      .poll(async () => Number.parseFloat((await zoom.textContent()) ?? ""))
      .toBeGreaterThan(before);
  } finally {
    await cdp.detach();
  }
  await page.getByRole("button", { name: "Zoom in" }).click({ clickCount: 4 });
  const viewport = page.getByTestId("floor-viewport");
  await viewport.evaluate((el) => {
    el.scrollLeft = 0;
    el.scrollTop = 0;
  });
  const box = await viewport.boundingBox();
  if (!box) throw new Error("Missing Floor viewport");
  await page.mouse.move(box.x + 250, box.y + 4);
  await page.mouse.down();
  await page.mouse.move(box.x + 80, box.y + 4, { steps: 12 });
  await page.mouse.up();
  expect(await viewport.evaluate((el) => el.scrollLeft)).toBeGreaterThan(100);
  const first = page.locator("[data-floor-dot] a").first();
  await first.focus();
  await first.hover();
  const hover = page.locator('[data-slot="hover-card-content"]');
  await expect(hover).toBeVisible();
  const card = await hover.boundingBox();
  expect(card?.x).toBeGreaterThanOrEqual(0);
  expect((card?.x ?? 0) + (card?.width ?? 0)).toBeLessThanOrEqual(390);
});

test("50 agents in 10 rooms stay reachable at 390 px and do not regress frame time while panning", async ({
  page,
  request,
}) => {
  await visit(page, await project(request, "Floor performance"));
  await expect(page.locator("[data-floor-dot]")).toHaveCount(50);
  await expect(page.locator("[data-floor-room]")).toHaveCount(10);
  await shoot(page, "fifty-agents");
  const measure = (pan: boolean) =>
    page.evaluate(async (pan) => {
      const el = document.querySelector<HTMLElement>('[data-testid="floor-viewport"]');
      if (!el) throw new Error("No viewport");
      const times: number[] = [];
      let last = performance.now();
      for (let frame = 0; frame < 90; frame++) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const now = performance.now();
        if (frame > 5) times.push(now - last);
        last = now;
        if (pan) {
          el.scrollLeft = frame % 2 ? 80 : 0;
          el.scrollTop = frame % 2 ? 40 : 0;
        }
      }
      times.sort((a, b) => a - b);
      return times[Math.floor(times.length * 0.95)] ?? 0;
    }, pan);
  await page.getByRole("button", { name: "Zoom in" }).click({ clickCount: 4 });
  const idle = await measure(false);
  const moving = await measure(true);
  console.info(`Floor frame time: p95 idle ${idle.toFixed(1)} ms; pan ${moving.toFixed(1)} ms`);
  test.info().annotations.push({
    type: "frame-time",
    description: `p95 idle ${idle.toFixed(1)} ms; pan ${moving.toFixed(1)} ms`,
  });
  expect(moving).toBeLessThan(Math.max(34, idle * 1.5));
  for (const width of [1024, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.keyboard.press("f");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.getByRole("button", { name: "Zoom in" }).click({ clickCount: 4 });
    const first = page.locator("[data-floor-dot] a").first();
    await first.focus();
    for (let step = 0; step < 12; step++) await page.keyboard.press("ArrowRight");
    await expect(page.locator("[data-floor-dot] a:focus")).toHaveCount(1);
    await page.keyboard.press("Meta+-");
    await page.keyboard.press("f");
  }
  const viewport = page.getByTestId("floor-viewport");
  await viewport.dispatchEvent("wheel", { deltaY: -70, ctrlKey: true, clientX: 180, clientY: 300 });
  await expect(page.getByRole("status", { name: "Zoom" })).not.toHaveText("100%");
  await shoot(page, "fifty-agents-zoomed", undefined, async () => {
    const zoom = page.getByRole("status", { name: "Zoom" });
    while (Number.parseFloat((await zoom.textContent()) ?? "") < 100)
      await page.getByRole("button", { name: "Zoom in" }).click();
    await page.locator("[data-floor-dot] a").first().scrollIntoViewIfNeeded();
    await page.mouse.move(12, 400);
  });
});

test("review 1: a flow waiting for approval appears beside You and opens its run", async ({
  page,
  request,
}) => {
  const scope = await project(request);
  const flow = flowSchema.parse(
    await core(request).call("POST", "/api/flows", {
      name: `Approval ${core(request).unique()}`,
      graph: {
        blocks: [
          {
            id: "approval",
            name: "Approval",
            type: "gate",
            prompt: "Ship this?",
            position: { x: 0, y: 0 },
          },
        ],
        edges: [],
        startBlockId: "approval",
        maxSteps: 20,
      },
    }),
  );
  const run = flowRunSchema.parse(
    await core(request).call("POST", `/api/flows/${flow.id}/run`, {
      projectId: scope.id,
      goal: "Wait for approval",
    }),
  );
  await core(request).status(run.taskId, "needs_you");
  await visit(page, scope);
  await expect(page.getByText("Nobody is working", { exact: true })).toHaveCount(0);
  await expect(page.locator("[data-floor-dot]")).toHaveCount(0);
  const attention = page.getByRole("list", { name: "Flows needing you" });
  await expect(attention).toContainText("Ship this?");
  await expect(attention).toContainText("Waiting for approval");
  const link = attention.getByRole("link");
  await expect(link).toHaveAttribute("href", `/flow-runs/${run.id}`);
  await shoot(page, "flow-attention");
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/flow-runs/${run.id}$`));
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
});

test("review 2: a 409 preserves the connection draft for an explicit retry", async ({
  page,
  request,
}) => {
  const { flow } = await flowFixture(request);
  await visit(page, await project(request), `/floor?flow=${flow.id}`);
  await page.getByRole("button", { name: "Connect from Build" }).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Connect from Build" });
  await dialog.getByRole("combobox", { name: "Room" }).click();
  await page.getByRole("option", { name: "Review", exact: true }).click();
  await dialog.getByLabel("Way on").fill("checks passed after security audit");
  await core(request).call("PATCH", `/api/flows/${flow.id}`, {
    expectedRevision: flow.revision,
    name: "Renamed elsewhere",
  });
  const response = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().endsWith(`/api/flows/${flow.id}`),
  );
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  expect((await response).status()).toBe(409);
  await expect(
    page.getByRole("heading", { name: /Renamed elsewhere/, includeHidden: true }),
  ).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Room" })).toContainText("Review");
  await expect(dialog.getByLabel("Way on")).toHaveValue("checks passed after security audit");
  expect((await currentFlow(request, flow)).graph.edges).toHaveLength(0);
  await shoot(page, "connection-draft-conflict");
  const retry = page.waitForRequest(
    (r) => r.method() === "PATCH" && r.url().endsWith(`/api/flows/${flow.id}`),
  );
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  expect((await retry).postDataJSON()).toMatchObject({ expectedRevision: flow.revision + 1 });
  await expect(dialog).toHaveCount(0);
  const saved = await currentFlow(request, flow);
  expect(saved.name).toBe("Renamed elsewhere");
  expect(saved.graph.edges).toMatchObject([
    { from: "build", to: "review", label: "checks passed after security audit" },
  ]);
});

test("review 3: connections expose source, destination and label on hover and focus", async ({
  page,
  request,
}) => {
  const { flow } = await flowFixture(request);
  await core(request).call("PATCH", `/api/flows/${flow.id}`, {
    expectedRevision: flow.revision,
    graph: {
      ...flow.graph,
      edges: [{ id: "build-review", from: "build", to: "review", label: "security approved" }],
    },
  });
  await visit(page, await project(request), `/floor?flow=${flow.id}`);
  const connections = page.getByRole("list", { name: "Connections", exact: true });
  await expect(connections).toBeVisible();
  expect(await connections.ariaSnapshot()).toContain("Build → Review: security approved");
  const edge = connections.getByRole("link", { name: "Build → Review: security approved" });
  await edge.hover();
  await expect(page.getByRole("tooltip")).toContainText("Build → Review: security approved");
  await page.mouse.move(0, 0);
  await edge.focus();
  await expect(page.getByRole("tooltip")).toContainText("security approved");
  await shoot(page, "connection-focus", undefined, () => edge.focus());
});

test("review 4: pinch starting on desks zooms without opening a task", async ({
  page,
  request,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Native two-contact input uses Chromium CDP");
  const scope = await project(request);
  const a = await agent(request, "Touch A");
  const b = await agent(request, "Touch B");
  await task(request, scope, a, "Touch A");
  await task(request, scope, b, "Touch B");
  await page.setViewportSize({ width: 390, height: 844 });
  await visit(page, scope);
  const first = await dot(page, a).boundingBox();
  const second = await dot(page, b).boundingBox();
  if (!first || !second) throw new Error("Missing desk bounds");
  const points = [first, second]
    .sort((a, b) => a.x - b.x)
    .map((box, id) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2, id: id + 1 }));
  const zoom = page.getByRole("status", { name: "Zoom" });
  const before = Number.parseFloat((await zoom.textContent()) ?? "");
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points });
    for (let step = 1; step <= 4; step++)
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: points.map((point, index) => ({
          ...point,
          x: point.x + (index ? 1 : -1) * step * 6,
        })),
      });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect
      .poll(async () => Number.parseFloat((await zoom.textContent()) ?? ""))
      .toBeGreaterThan(before);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page).toHaveURL(/\/floor$/);
    // A new tap still works after the pinch's synthetic activation was suppressed.
    const target = await dot(page, a).boundingBox();
    if (!target) throw new Error("Missing desk after zoom");
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: target.x + target.width / 2, y: target.y + target.height / 2, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.getByRole("dialog", { name: "Task chat" })).toBeVisible();
  } finally {
    await cdp.detach();
  }
});

test("review 5: the run Floor keeps its snapshot and follows live block states", async ({
  page,
  request,
}) => {
  const scope = await project(request);
  const { flow } = await flowFixture(request);
  const frozen = flowSchema.parse(
    await core(request).call("PATCH", `/api/flows/${flow.id}`, {
      expectedRevision: flow.revision,
      graph: {
        ...flow.graph,
        blocks: [
          {
            id: "build",
            name: "Snapshot approval",
            type: "gate",
            prompt: "Release this snapshot?",
            position: { x: 0, y: 0 },
          },
          { ...flow.graph.blocks[1], instructions: "delay: 120000\nreply: Ready" },
        ],
        edges: [{ id: "next", from: "build", to: "review", label: "approved" }],
      },
    }),
  );
  const run = flowRunSchema.parse(
    await core(request).call("POST", `/api/flows/${flow.id}/run`, {
      projectId: scope.id,
      goal: "Frozen graph",
    }),
  );
  await core(request).status(run.taskId, "needs_you");
  await core(request).call("PATCH", `/api/flows/${flow.id}`, {
    expectedRevision: frozen.revision,
    graph: {
      ...frozen.graph,
      blocks: frozen.graph.blocks.map((b) => ({ ...b, name: `Edited ${b.name}` })),
    },
  });
  await page.addInitScript((id) => localStorage.setItem("vataha.project", id), scope.id);
  await openApp(page, `/flow-runs/${run.id}`, { sample: false });
  const switchLink = page
    .getByRole("group", { name: "Flow view" })
    .getByRole("link", { name: "Floor", exact: true });
  await expect(switchLink).toHaveAttribute("href", `/floor?run=${run.id}`);
  await switchLink.click();
  await expect(page.getByRole("heading", { name: "Snapshot approval", exact: true })).toBeVisible();
  await expect(page.getByText("Edited Snapshot approval", { exact: true })).toHaveCount(0);
  const approval = page.locator('[data-floor-room="build"]');
  await expect(approval).toContainText("Waiting for approval");
  await expect(page.getByRole("button", { name: /Connect from|Place |Arrange|^Run$/ })).toHaveCount(
    0,
  );
  await shoot(page, "run-floor-waiting");
  const view = await core(request).call<{ run: { revision: number } }>(
    "GET",
    `/api/flow-runs/${run.id}`,
  );
  await core(request).call("POST", `/api/flow-runs/${run.id}/approve`, {
    expectedRevision: view.run.revision,
  });
  await core(request).status(run.taskId, "working");
  await expect(page.locator('[data-floor-room="review"]')).toContainText("Working");
  await expect(approval).toContainText("Done");
  await expect(page.locator('[data-floor-room="review"] [data-task-card]')).toHaveCount(1);
  await shoot(page, "run-floor-working");
  const current = await core(request).call<{ run: { revision: number } }>(
    "GET",
    `/api/flow-runs/${run.id}`,
  );
  await core(request).call("POST", `/api/flow-runs/${run.id}/stop`, {
    expectedRevision: current.run.revision,
  });
  await expect(page.locator('[data-floor-room="review"]')).toContainText("Stopped");
  await expect(page.getByRole("link", { name: "Canvas", exact: true })).toHaveAttribute(
    "href",
    `/flow-runs/${run.id}`,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Fit the plan" })).toBeVisible();
});

test("review 6: only explicit view choices persist and project switches restore their preference", async ({
  page,
  request,
}) => {
  const a = await project(request);
  const b = await core(request).project();
  await page.addInitScript(
    ({ a, b }) => {
      localStorage.setItem(`vataha.board-view.${a}`, "board");
      localStorage.setItem(`vataha.board-view.${b}`, "board");
    },
    { a: a.id, b: b.id },
  );
  await visit(page, a);
  expect(await page.evaluate((id) => localStorage.getItem(`vataha.board-view.${id}`), a.id)).toBe(
    "board",
  );
  await page.getByRole("button", { name: `Project: ${a.name}`, exact: true }).click();
  await page.getByRole("menuitemradio", { name: b.name, exact: true }).click();
  await expect(page).toHaveURL(/\/board$/);
  await page.getByRole("radio", { name: "Floor", exact: true }).click();
  await expect(page).toHaveURL(/\/floor$/);
  expect(await page.evaluate((id) => localStorage.getItem(`vataha.board-view.${id}`), b.id)).toBe(
    "floor",
  );
  await page.getByRole("button", { name: `Project: ${b.name}`, exact: true }).click();
  await page.getByRole("menuitemradio", { name: a.name, exact: true }).click();
  await expect(page).toHaveURL(/\/board$/);
  await page.getByRole("button", { name: `Project: ${a.name}`, exact: true }).click();
  await page.getByRole("menuitemradio", { name: b.name, exact: true }).click();
  await expect(page).toHaveURL(/\/floor$/);
});

test("review 7: replayed and delayed room frames use the original message lifetime", async ({
  page,
  request,
}) => {
  const scope = await project(request);
  const a = await agent(request, "Message sender");
  const b = await agent(request, "Message target");
  const first = await task(request, scope, a, "Sender");
  const second = await task(request, scope, b, "Target");
  const room = roomWithMembersSchema.parse(
    await core(request).call("POST", "/api/rooms", {
      name: "Message lifetime",
      taskIds: [first.id, second.id],
    }),
  );
  let socket: WebSocketRoute | undefined;
  let saved: string | undefined;
  let hold = false;
  await page.routeWebSocket(/\/ws$/, (ws) => {
    socket = ws;
    const server = ws.connectToServer();
    server.onMessage((data) => {
      const frame = serverFrameSchema.parse(JSON.parse(String(data)));
      if (frame.t === "room.message") {
        saved = String(data);
        if (hold) return;
      }
      ws.send(data);
    });
  });
  await visit(page, scope);
  const handle = room.members.find((member) => member.taskId === second.id)?.handle;
  await core(request).call("POST", `/api/rooms/${room.id}/messages`, {
    text: `@${handle} inspect this`,
  });
  await expect(page.getByTestId("floor-message")).toHaveCount(1);
  await expect(page.getByTestId("floor-message")).toHaveCount(0, { timeout: 3000 });
  if (!socket || !saved) throw new Error("No captured message");
  socket.send(saved);
  await page.waitForTimeout(100);
  expect(await page.getByTestId("floor-message").count()).toBe(0);
  hold = true;
  saved = undefined;
  await core(request).call("POST", `/api/rooms/${room.id}/messages`, {
    text: `@${handle} delayed delivery`,
  });
  await expect.poll(() => saved !== undefined).toBe(true);
  await page.waitForTimeout(1250);
  if (!saved) throw new Error("No delayed message");
  socket.send(saved);
  await expect(page.getByTestId("floor-message")).toHaveCount(1);
  await expect(page.getByTestId("floor-message")).toHaveCount(0, { timeout: 1000 });
});

test("review 9: fresh fake-engine text after 61 seconds ends the quiet state", async ({
  page,
  request,
}) => {
  test.setTimeout(85_000);
  const scope = await project(request);
  const worker = await agent(request, "Active text");
  const t = await task(
    request,
    scope,
    worker,
    "Text after quiet",
    "reply: First text\ndelay: 61000\nreply: Fresh text after sixty seconds\ndelay: 120000",
  );
  await visit(page, scope);
  await core(request).call("POST", `/api/tasks/${t.id}/start`);
  try {
    await expect
      .poll(
        async () => {
          const data = itemsPageSchema.parse(
            await core(request).call("GET", `/api/tasks/${t.id}/items`),
          );
          return data.items.some(
            (item) =>
              item.kind === "agent_message" && item.text.includes("Fresh text after sixty seconds"),
          );
        },
        { timeout: 75_000, intervals: [1000] },
      )
      .toBe(true);
    await expect(dot(page, worker).getByTestId("agent-dot")).toHaveAttribute(
      "data-pulsing",
      "true",
    );
    const current = await core(request).getTask(t.id);
    expect(Date.now() - current.activityAt).toBeLessThan(5000);
    await dot(page, worker).hover();
    await expect(page.locator('[data-slot="hover-card-content"]')).not.toContainText("quiet for");
    await shoot(page, "fresh-text-activity", undefined, () => dot(page, worker).hover());
  } finally {
    await core(request).call("POST", `/api/tasks/${t.id}/stop`);
  }
});

test("review 10: a stale room frame cannot move its newer member into the open area", async ({
  page,
  request,
}) => {
  const scope = await project(request);
  const a = await agent(request, "Original member");
  const b = await agent(request, "New member");
  const first = await task(request, scope, a, "First");
  const second = await task(request, scope, b, "Second");
  const room = roomWithMembersSchema.parse(
    await core(request).call("POST", "/api/rooms", { name: "Ordered room", taskIds: [first.id] }),
  );
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/ws$/, (ws) => {
    socket = ws;
    ws.connectToServer();
  });
  await visit(page, scope);
  await core(request).call("POST", `/api/rooms/${room.id}/members`, {
    taskId: second.id,
    expectedRevision: room.revision,
  });
  const joined = page.locator(`[data-floor-room="${room.id}"] [data-floor-dot="${b.id}"]`);
  await expect(joined).toBeVisible();
  if (!socket) throw new Error("No connected socket");
  socket.send(JSON.stringify({ t: "room.updated", room }));
  await page.waitForTimeout(100);
  await expect(joined).toBeVisible();
  await expect(page.locator(`[data-floor-room="open"] [data-floor-dot="${b.id}"]`)).toHaveCount(0);
});

test("review 10: a room post keeps its draft after 409 and retries the shown revision", async ({
  page,
  request,
}) => {
  const scope = await project(request);
  const worker = await agent(request, "Room draft");
  const t = await task(request, scope, worker, "Room draft task");
  const room = roomWithMembersSchema.parse(
    await core(request).call("POST", "/api/rooms", { name: "Draft room", taskIds: [t.id] }),
  );
  await page.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((data) => {
      if (serverFrameSchema.parse(JSON.parse(String(data))).t !== "room.updated") ws.send(data);
    });
  });
  await visit(page, scope);
  await page.goto(`/rooms/${room.id}`);
  const composer = page.getByRole("combobox", { name: "Message Draft room" });
  await composer.fill("Keep this unsent message");
  const changed = roomWithMembersSchema.parse(
    await core(request).call("POST", `/api/rooms/${room.id}/pause`, {
      expectedRevision: room.revision,
    }),
  );
  const response = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith(`/api/rooms/${room.id}/messages`),
  );
  await page.getByRole("button", { name: "Send", exact: true }).click();
  expect((await response).status()).toBe(409);
  await expect(composer).toHaveValue("Keep this unsent message");
  await expect(page.getByRole("button", { name: "Resume the room" })).toBeVisible();
  await expect(
    page.getByText("This changed since you opened it. Reload to see the latest."),
  ).toBeVisible();
  await shoot(page, "room-draft-conflict");
  const retry = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith(`/api/rooms/${room.id}/messages`),
  );
  await page.getByRole("button", { name: "Send", exact: true }).click();
  expect((await retry).postDataJSON()).toMatchObject({
    expectedRevision: changed.revision,
    text: "Keep this unsent message",
  });
  await expect(composer).toHaveValue("");
  await expect(page.locator("[data-message-id]")).toContainText("Keep this unsent message");
});

test("run Floor loading and error states recover to the frozen plan", async ({ page, request }) => {
  const scope = await project(request);
  const { flow } = await flowFixture(request);
  const run = flowRunSchema.parse(
    await core(request).call("POST", `/api/flows/${flow.id}/run`, {
      projectId: scope.id,
      goal: "Loading run Floor",
    }),
  );
  // A live run frame also fills this query's cache. Keep this test's loading/error
  // lifecycle under HTTP control; live run updates are covered by the run Floor test.
  await page.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((data) => {
      const frame = serverFrameSchema.parse(JSON.parse(String(data)));
      if (frame.t !== "flow_run.updated" || frame.run.id !== run.id) ws.send(data);
    });
  });
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let fail = true;
  await page.route(`**/api/flow-runs/${run.id}`, async (route) => {
    await held;
    if (fail)
      await route.fulfill({ status: 503, json: { error: "The run store is locked. Try again." } });
    else await route.continue();
  });
  await visit(page, scope, `/floor?run=${run.id}`);
  await expect(page.getByRole("status", { name: "Loading", exact: true })).toBeVisible();
  await shoot(page, "run-floor-loading");
  release();
  await expect(page.getByRole("heading", { name: "The run could not be loaded" })).toBeVisible();
  await shoot(page, "run-floor-error");
  fail = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator('[data-floor-room="build"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "Arrange agents" })).toHaveCount(0);
});
