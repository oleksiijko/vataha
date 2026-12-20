import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  type APIRequestContext,
  expect,
  type Page,
  test,
  type WebSocketRoute,
} from "@playwright/test";
import {
  itemsPageSchema,
  projectSchema,
  stateSchema,
  taskReadStateSchema,
  taskSchema,
} from "../src/shared/contracts";
import { openApp, tempDir, token } from "./support";

const auth = () => ({ Authorization: `Bearer ${token()}` });
const TITLE = "Trace the pagination decision";
async function state(request: APIRequestContext) {
  const response = await request.get("/api/state", { headers: auth() });
  expect(response.ok()).toBe(true);
  return stateSchema.parse(await response.json());
}
async function findTask(request: APIRequestContext, title = TITLE) {
  const task = (await state(request)).tasks.find((task) => task.title === title);
  if (!task) throw new Error(`Missing fixture task: ${title}`);
  return task;
}
async function shot(page: Page, name: string) {
  const folder = process.env.VATAHA_HISTORY_SHOTS;
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  await page.screenshot({
    path: join(folder, `${name}.png`),
    fullPage: true,
    animations: "disabled",
  });
}
async function findKey(page: Page) {
  const mac = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));
  await page.keyboard.press(mac ? "Meta+f" : "Control+f");
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test.describe.configure({ mode: "serial" });
for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 1024, 390]) {
    test(`${theme} ${width}: board, archived search, complete history, triage and persisted draft`, async ({
      page,
      request,
    }) => {
      await page.setViewportSize({
        width,
        height: width === 390 ? 844 : width === 1024 ? 700 : 900,
      });
      const task = await findTask(request);
      await request.post(`/api/tasks/${task.id}/seen`, {
        headers: auth(),
        data: { throughSeq: task.readState.outputSeq, expectedRevision: task.readState.revision },
      });
      const seen = await findTask(request);
      const marked = await request.post(`/api/tasks/${task.id}/unread`, {
        headers: auth(),
        data: { expectedRevision: seen.readState.revision },
      });
      expect(marked.ok()).toBe(true);
      await openApp(page, "/board", { sample: false, theme });
      if (width === 390) await page.getByRole("radio", { name: /^Review/ }).click();
      const card = page.locator(`[data-task-card="${task.id}"]`);
      await expect(card.locator('[title="New messages"]')).toHaveCount(1);
      await findKey(page);
      await expect(page.getByRole("searchbox", { name: "Filter tasks" })).toBeFocused();
      await noOverflow(page);
      await shot(page, `board-${theme}-${width}`);
      if (width === 1440) {
        await card.hover();
        await expect(page.getByText("New messages", { exact: true }).last()).toBeVisible();
        await shot(page, `task-hover-${theme}-${width}`);
      }
      await page.getByRole("button", { name: "Project menu", exact: true }).click();
      await page.getByRole("menuitem", { name: "Archived tasks" }).click();
      await expect(page.getByRole("heading", { name: "Archived", exact: true })).toBeVisible();
      await findKey(page);
      const archivedSearch = page.getByRole("searchbox", { name: "Search archived tasks" });
      await expect(archivedSearch).toBeFocused();
      await archivedSearch.fill("cursor");
      await expect(page.getByRole("link", { name: /Previous cursor design/ })).toBeVisible();
      await noOverflow(page);
      await shot(page, `archived-${theme}-${width}`);
      await archivedSearch.fill("nothing matches this");
      await expect(page.getByText("No matching tasks", { exact: true })).toBeVisible();
      await shot(page, `archived-empty-${theme}-${width}`);
      await page.goto(`/tasks/${task.id}`);
      await expect(page.getByRole("region", { name: "Conversation" })).toBeVisible();
      await expect
        .poll(async () => (await findTask(request)).readState.seenSeq)
        .toBe(task.readState.outputSeq);
      await findKey(page);
      const search = page.getByRole("searchbox", { name: "Find in conversation" });
      await expect(search).toBeFocused();
      await search.fill("Historical needle");
      await expect(page.getByText("1 of 3 messages", { exact: true })).toBeVisible();
      await expect(page.locator('[data-search-target="true"]')).toContainText(
        "previous page available",
      );
      await page.getByRole("button", { name: "Next result", exact: true }).click();
      await expect(page.locator('[data-search-target="true"]')).toContainText(
        "include the final row",
      );
      await page.getByRole("button", { name: "Next result", exact: true }).click();
      await expect(page.locator('[data-search-match="true"]')).toContainText(
        "preserve cursor ordering",
      );
      await noOverflow(page);
      expect(
        await page
          .getByRole("button", { name: "Back", exact: true })
          .evaluate((element) => element.getBoundingClientRect().top),
      ).toBeGreaterThanOrEqual(0);
      await shot(page, `history-search-${theme}-${width}`);
      await page.getByRole("button", { name: "Previous result", exact: true }).click();
      await expect(page.locator('[data-search-target="true"]')).toContainText(
        "include the final row",
      );
      await search.fill("nothing matches this");
      await expect(page.getByText("No matching messages", { exact: true })).toBeVisible();
      await shot(page, `history-empty-${theme}-${width}`);
      await search.press("Escape");
      await expect(search).toHaveCount(0);
      await page.goto("/inbox");
      const row = page
        .getByTestId("inbox-row")
        .filter({ hasText: "Retry the rate-limited review" });
      await expect(row).toContainText(
        "The engine reached a rate limit. Wait a moment, then retry.",
      );
      await expect(row.getByRole("link", { name: "Open", exact: true })).toBeVisible();
      await expect(row.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
      await noOverflow(page);
      await shot(page, `inbox-${theme}-${width}`);
      await page.goto("/board");
      await page.getByRole("button", { name: /^New task/ }).click();
      const dialog = page.getByRole("dialog", { name: "New task", exact: true });
      const prompt = dialog.getByRole("textbox", { name: "What should the agent do?" });
      await prompt.fill(`Draft retained in ${theme} at ${width}`);
      await findKey(page);
      await expect(prompt).toBeFocused();
      await shot(page, `new-task-draft-${theme}-${width}`);
      await page.reload();
      await page.getByRole("button", { name: /^New task/ }).click();
      await expect(dialog.getByRole("textbox", { name: "What should the agent do?" })).toHaveValue(
        `Draft retained in ${theme} at ${width}`,
      );
    });
  }
}

test("unread survives reload, metadata changes preserve it, and stale unread is rejected", async ({
  page,
  request,
}) => {
  const task = await findTask(request);
  const res = await request.post(`/api/tasks/${task.id}/unread`, {
    headers: auth(),
    data: { expectedRevision: task.readState.revision },
  });
  expect(res.ok()).toBe(true);
  const read = taskReadStateSchema.parse(await res.json());
  const delayedSeen = await request.post(`/api/tasks/${task.id}/seen`, {
    headers: auth(),
    data: { throughSeq: task.readState.outputSeq, expectedRevision: task.readState.revision },
  });
  expect(taskReadStateSchema.parse(await delayedSeen.json())).toEqual(read);
  await request.patch(`/api/tasks/${task.id}`, {
    headers: auth(),
    data: { position: task.position + 1 },
  });
  expect((await findTask(request)).readState).toEqual(read);
  await openApp(page, "/board", { sample: false });
  const card = page.locator(`[data-task-card="${task.id}"]`);
  await expect(card.locator('[title="New messages"]')).toHaveCount(1);
  await page.reload();
  await expect(card.locator('[title="New messages"]')).toHaveCount(1);
  await card.click();
  await expect.poll(async () => (await findTask(request)).readState.seenSeq).toBe(read.outputSeq);
  const stale = await request.post(`/api/tasks/${task.id}/unread`, {
    headers: auth(),
    data: { expectedRevision: read.revision },
  });
  expect(stale.status()).toBe(409);
  await page.goto("/board");
  await card.focus();
  await card.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Mark as unread", exact: true }).click();
  await expect(card.locator('[title="New messages"]')).toHaveCount(1);
});

test("restore locks repeated clicks, refuses missing branches, and refreshes stale revisions", async ({
  page,
  request,
}) => {
  await openApp(page, "/board/archived", { sample: false });
  const missing = page
    .locator("li[data-focus-row]")
    .filter({ hasText: "Recover a missing branch" });
  await missing.getByRole("button", { name: "Restore task", exact: true }).click();
  await expect(missing.getByRole("alert")).toContainText("branch is gone");
  await shot(page, "restore-refused-light-1280");
  const task = await findTask(request, "Retired audit experiment");
  const row = page.locator(`li[data-focus-row="${task.id}"]`);
  let calls = 0;
  let release: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/api/tasks/${task.id}/restore`, async (route) => {
    calls++;
    await held;
    await route.continue();
  });
  const restore = row.getByRole("button", { name: "Restore task", exact: true });
  try {
    // Dispatch both clicks before React commits busy, then exercise the disabled control.
    // Input dispatch and HTTP interception finish independently.
    await restore.evaluate((button) => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    });
    await expect(restore).toBeDisabled();
    await expect.poll(() => calls).toBe(1);
    await restore.dispatchEvent("click");
    expect(calls).toBe(1);
  } finally {
    release?.();
  }
  await expect(row).toHaveCount(0);
  expect(calls).toBe(1);
  expect((await findTask(request, task.title)).archivedAt).toBeNull();
  const stale = await request.post(`/api/tasks/${task.id}/restore`, {
    headers: auth(),
    data: { expectedRevision: task.revision },
  });
  expect(stale.status()).toBe(409);
  const noRevision = await request.post(`/api/tasks/${task.id}/restore`, {
    headers: auth(),
    data: {},
  });
  expect(noRevision.status()).toBe(400);
  const restored = await findTask(request, task.title);
  expect(
    (
      await request.post(`/api/tasks/${task.id}/archive`, {
        headers: auth(),
        data: { expectedRevision: restored.revision },
      })
    ).ok(),
  ).toBe(true);
});

test("history errors recover, query boundaries reject bad input, and menu Find stays scoped", async ({
  page,
  request,
}) => {
  const task = await findTask(request);
  expect(
    (await request.get(`/api/tasks/${task.id}/search?query=`, { headers: auth() })).status(),
  ).toBe(400);
  expect(
    (
      await request.get(`/api/tasks/${task.id}/search?query=a&limit=900`, { headers: auth() })
    ).status(),
  ).toBe(400);
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await findKey(page);
  await expect(page.getByRole("searchbox", { name: "Find in conversation" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: /Find in conversation/ }).click();
  const search = page.getByRole("searchbox", { name: "Find in conversation" });
  await expect(search).toBeFocused();
  await page.route(`**/api/tasks/${task.id}/search?**`, (route) =>
    route.fulfill({ status: 503, json: { error: "Temporary failure" } }),
  );
  await search.fill("Historical needle");
  await expect(page.getByText(/Could not search:/)).toBeVisible();
  await shot(page, "history-search-error-light-1280");
  await page.unroute(`**/api/tasks/${task.id}/search?**`);
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByText("1 of 3 messages", { exact: true })).toBeVisible();
  await search.fill("Review note");
  await expect(page.getByText("1 of 20+ messages", { exact: true })).toBeVisible();
  for (let n = 0; n < 20; n++) {
    await page.getByRole("button", { name: "Next result", exact: true }).click();
    await expect(page.getByText(new RegExp(`^${n + 2} of `))).toBeVisible();
  }
  await expect(page.getByText("21 of 40+ messages", { exact: true })).toBeVisible();
  let release: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/api/tasks/${task.id}/search?**&before=**`, async (route) => {
    await held;
    await route.continue();
  });
  for (let n = 0; n < 19; n++)
    await page.getByRole("button", { name: "Next result", exact: true }).click();
  await page.getByRole("button", { name: "Next result", exact: true }).click();
  await search.fill("Historical needle");
  await expect(page.getByText("1 of 3 messages", { exact: true })).toBeVisible();
  release?.();
  await expect(page.locator('[data-search-target="true"]')).toContainText(
    "previous page available",
  );
});

test("a cached conversation stays unread if its refresh fails", async ({ page, request }) => {
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket("**/ws", (ws) => {
    socket = ws;
    ws.connectToServer();
  });
  const task = await findTask(request);
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await expect
    .poll(async () => (await findTask(request)).readState.seenSeq)
    .toBe(task.readState.outputSeq);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.locator(`[data-task-card="${task.id}"]`)).toBeVisible();
  const seen = await findTask(request);
  const marked = await request.post(`/api/tasks/${task.id}/unread`, {
    headers: auth(),
    data: { expectedRevision: seen.readState.revision },
  });
  expect(marked.ok()).toBe(true);
  await page.route(`**/api/tasks/${task.id}/items`, (route) =>
    route.fulfill({ status: 503, json: { error: "Unavailable" } }),
  );
  await page.locator(`[data-task-card="${task.id}"]`).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Could not refresh the chat" }),
  ).toBeVisible();
  const latest = itemsPageSchema
    .parse(await (await request.get(`/api/tasks/${task.id}/items`, { headers: auth() })).json())
    .items.at(-1);
  if (!latest || !socket) throw new Error("Missing cached item or live socket");
  // A live frame is not proof that the missing history was fetched successfully.
  socket.send(
    JSON.stringify({
      t: "task.event",
      taskId: task.id,
      event: { t: "item.upsert", item: { ...latest, text: "Live after failure" } },
    }),
  );
  await expect(page.getByText("Live after failure", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("alert").filter({ hasText: "Could not refresh the chat" }),
  ).toBeVisible();
  const unread = await findTask(request);
  expect(unread.readState.seenSeq).toBeLessThan(unread.readState.outputSeq);
  await page.unroute(`**/api/tasks/${task.id}/items`);
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect
    .poll(async () => (await findTask(request)).readState.seenSeq)
    .toBe(task.readState.outputSeq);
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 390]) {
    test(`${theme} ${width}: archive and result loading, failure and retry`, async ({
      page,
      request,
    }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      let releaseState: (() => void) | undefined;
      const heldState = new Promise<void>((resolve) => {
        releaseState = resolve;
      });
      await page.route("**/api/state", async (route) => {
        await heldState;
        await route.fulfill({ status: 503, json: { error: "Temporarily unavailable" } });
      });
      await openApp(page, "/board/archived", { sample: false, theme });
      await expect(page.locator('main [data-slot="skeleton"]').first()).toBeVisible();
      await shot(page, `archived-loading-${theme}-${width}`);
      releaseState?.();
      await expect(
        page.getByRole("heading", { name: "Could not load archived tasks" }),
      ).toBeVisible();
      await shot(page, `archived-error-${theme}-${width}`);
      await page.unroute("**/api/state");
      await page.getByRole("button", { name: "Try again", exact: true }).click();
      await expect(page.getByRole("link", { name: /Previous cursor design/ })).toBeVisible();
      const current = await state(request);
      await page.route("**/api/state", (route) =>
        route.fulfill({
          json: { ...current, tasks: current.tasks.filter((task) => task.archivedAt === null) },
        }),
      );
      await page.reload();
      await expect(page.getByRole("heading", { name: "No archived tasks" })).toBeVisible();
      await shot(page, `archived-none-${theme}-${width}`);
      await page.unroute("**/api/state");
      const task = await findTask(request);
      await page.goto(`/tasks/${task.id}`);
      await expect(page.getByRole("region", { name: "Conversation" })).toBeVisible();
      await findKey(page);
      let releaseContext: (() => void) | undefined;
      const heldContext = new Promise<void>((resolve) => {
        releaseContext = resolve;
      });
      await page.route(`**/api/tasks/${task.id}/items/*/context`, async (route) => {
        await heldContext;
        await route.fulfill({ status: 503, json: { error: "Temporarily unavailable" } });
      });
      await page.getByRole("searchbox", { name: "Find in conversation" }).fill("Historical needle");
      await expect(page.getByText("1 of 3 messages", { exact: true })).toBeVisible();
      await expect(page.locator('main [data-slot="skeleton"]').first()).toBeVisible();
      await shot(page, `history-context-loading-${theme}-${width}`);
      releaseContext?.();
      await expect(
        page.getByRole("heading", { name: "Could not load this message" }),
      ).toBeVisible();
      await shot(page, `history-context-error-${theme}-${width}`);
      await page.unroute(`**/api/tasks/${task.id}/items/*/context`);
      await page.getByRole("button", { name: "Try again", exact: true }).click();
      await expect(page.locator('[data-search-target="true"]')).toContainText(
        "previous page available",
      );
    });
  }
}

test("review: a real check startup failure opens Checks with safe recovery", async ({
  page,
  request,
}) => {
  const agent = (await state(request)).agents[0];
  if (!agent) throw new Error("Missing history agent");
  const folder = tempDir("history-checks-");
  const configured = await request.post("/api/projects", {
    headers: auth(),
    data: { path: folder, checkCommand: `"${process.execPath}" -e "process.exit(0)"` },
  });
  expect(configured.ok()).toBe(true);
  const project = projectSchema.parse(await configured.json());
  const created = await request.post("/api/tasks", {
    headers: auth(),
    data: {
      projectId: project.id,
      agentId: agent.id,
      prompt: "delay: 3000\nreply: Ready for checks",
    },
  });
  expect(created.ok()).toBe(true);
  const task = taskSchema.parse(await created.json());
  expect((await request.post(`/api/tasks/${task.id}/start`, { headers: auth() })).ok()).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await expect(page.locator('[data-item-kind="user_message"]')).toContainText("delay: 3000");
  rmSync(folder, { recursive: true });
  const recovery = page.getByTestId("checks-could-not-run");
  await expect(recovery).toContainText("fix the check command or folder", { timeout: 10_000 });
  const failed = (await state(request)).tasks.find((entry) => entry.id === task.id);
  expect(failed?.attention?.detail).toBe(
    "Checks could not run: Open the task for details, fix the check command or folder, then retry.",
  );
  expect(failed?.attention?.detail).not.toContain(folder);
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      if (width === 390) {
        await expect(recovery).toBeHidden();
        await page.getByRole("button", { name: "More actions", exact: true }).click();
        await page.getByRole("menuitem", { name: "Show details", exact: true }).click();
      }
      await expect(recovery).toBeVisible();
      await noOverflow(page);
      await shot(page, `review-checks-recovery-${theme}-${width}`);
      if (width === 390) await page.keyboard.press("Escape");
    }
  }
});
