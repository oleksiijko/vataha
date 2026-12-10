import { expect, test, type WebSocketRoute } from "@playwright/test";
import { openApp, SAMPLE } from "./support";

test("the sidebar says when the core cannot be reached, and stops once it can", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let coreDown = false;
  const open: WebSocketRoute[] = [];
  // Every live connection passes through here, so "the core stopped" can be staged:
  // drop the open socket and refuse new ones until the core is "back".
  await page.routeWebSocket("**/ws", (ws) => {
    if (coreDown) {
      ws.close({ code: 1006 });
      return;
    }
    ws.connectToServer();
    open.push(ws);
  });

  await openApp(page, "/board");
  const indicator = page.getByTestId("connection-indicator");
  await expect.poll(() => open.length).toBeGreaterThan(0);
  await expect(indicator).toHaveCount(0);

  coreDown = true;
  for (const ws of open.splice(0)) await ws.close({ code: 1006 });
  await expect(indicator).toBeVisible();
  await expect(indicator).toHaveAccessibleName(/reconnecting/);
  await expect(indicator).toContainText("Can't reach Vataha");

  coreDown = false;
  await expect(indicator).toHaveCount(0, { timeout: 15_000 });
});

test("a change made before the live connection opened is still shown", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const task = SAMPLE.tasks.find((t) => t.title === "Add pagination to the audit log");
  if (!task) throw new Error("no sample task");
  // The core's state, then the same task checked and in review: the change happens after
  // the page read the state and before its live connection is ready, so no frame carries it.
  const checked = {
    ...SAMPLE,
    tasks: SAMPLE.tasks.map((t) =>
      t.id === task.id ? { ...t, status: "review" as const, activity: null } : t,
    ),
  };
  let reads = 0;
  let firstAnswered: () => void = () => {};
  const answered = new Promise<void>((resolve) => {
    firstAnswered = resolve;
  });
  await page.route("**/api/state", async (route) => {
    reads += 1;
    await route.fulfill({ json: reads === 1 ? SAMPLE : checked });
    if (reads === 1) firstAnswered();
  });
  await page.routeWebSocket("**/ws", (ws) => {
    ws.onMessage(async () => {
      await answered;
      ws.send(JSON.stringify({ t: "ready" }));
    });
  });
  await openApp(page, "/board", { sample: false });
  const review = page.getByTestId("board").locator('[data-board-column="review"]');
  await expect(review.getByTestId("task-card").filter({ hasText: task.title })).toBeVisible();
});
