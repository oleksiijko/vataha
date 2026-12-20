import { expect, test } from "@playwright/test";
import { clientFrameSchema } from "../src/shared/contracts";
import { shoot } from "./crew";
import { openApp, SAMPLE } from "./support";
import { baseTask, openTask } from "./task-fixtures";

test("new task drafts stay in their tab and cleared text never returns", async ({
  page,
  context,
}) => {
  await openApp(page, "/board");
  await page.getByRole("button", { name: /^New task/ }).click();
  const prompt = page
    .getByRole("dialog", { name: "New task", exact: true })
    .getByRole("textbox", { name: "What should the agent do?" });
  await prompt.fill("Private draft in A");
  await shoot(page, "review-new-task-draft");
  const other = await context.newPage();
  await openApp(other, "/board");
  await other.getByRole("button", { name: /^New task/ }).click();
  const otherPrompt = other
    .getByRole("dialog", { name: "New task", exact: true })
    .getByRole("textbox", { name: "What should the agent do?" });
  await expect(otherPrompt).toHaveValue("");
  await otherPrompt.fill("Independent draft in B");
  await page.reload();
  await page.getByRole("button", { name: /^New task/ }).click();
  await expect(prompt).toHaveValue("Private draft in A");
  await prompt.fill("");
  await page.keyboard.press("Escape");
  await other.keyboard.press("Escape");
  await other.getByRole("button", { name: /^New task/ }).click();
  await expect(otherPrompt).toHaveValue("Independent draft in B");
  await otherPrompt.fill("");
  await other.reload();
  await other.getByRole("button", { name: /^New task/ }).click();
  await expect(otherPrompt).toHaveValue("");
  await page.getByRole("button", { name: /^New task/ }).click();
  await expect(prompt).toHaveValue("");
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("vataha.new-task-draft")))
    .toBeNull();
});

test("Find refreshes cached results and context on reopen and item changes", async ({ page }) => {
  let socket: import("@playwright/test").WebSocketRoute | undefined;
  await page.routeWebSocket("**/ws", (ws) => {
    socket = ws;
    ws.onMessage((message) => {
      const frame = clientFrameSchema.parse(JSON.parse(String(message)));
      if (frame.t === "auth") ws.send(JSON.stringify({ t: "ready" }));
      if (frame.t === "watch.task") ws.send(JSON.stringify({ ...frame, t: "task.watched" }));
    });
  });
  const item: import("../src/shared/contracts").Item = {
    id: "itm000000099",
    sessionId: "ses000000099",
    turnId: null,
    seq: 1,
    kind: "agent_message",
    text: "Original message",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  const task = await openTask(page, { items: [item] });
  let matches: { itemId: string; seq: number; snippet: string }[] = [];
  await page.route(`**/api/tasks/${task.id}/search?**`, (route) =>
    route.fulfill({ json: { matches, nextBefore: null } }),
  );
  await page.route(`**/api/tasks/${task.id}/items/${item.id}/context`, (route) =>
    route.fulfill({ json: { items: [item], hasMore: false, hasLater: false } }),
  );
  const find = page.getByRole("searchbox", { name: "Find in conversation" });
  const openFind = async () => {
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Find in conversation" }).click();
    await find.fill("needle");
  };
  await openFind();
  await expect(page.getByText("No matching messages", { exact: true })).toBeVisible();
  await find.press("Escape");
  item.text = "needle arrived";
  matches = [{ itemId: item.id, seq: 1, snippet: item.text }];
  await openFind();
  await expect(page.getByText("1 of 1 messages", { exact: true })).toBeVisible();
  await expect(page.locator('[data-search-target="true"]')).toContainText("needle arrived");
  await find.press("Escape");
  item.text = "needle context refreshed on reopen";
  await openFind();
  await expect(page.locator('[data-search-target="true"]')).toContainText("refreshed on reopen");
  item.text = "needle context updated live";
  item.updatedAt++;
  matches = [{ itemId: item.id, seq: 1, snippet: item.text }];
  socket?.send(
    JSON.stringify({ t: "task.event", taskId: task.id, event: { t: "item.upsert", item } }),
  );
  await expect(page.locator('[data-search-target="true"]')).toContainText("updated live");
  await expect(page.getByTestId("search-snippet")).toContainText("updated live");
  await page.getByRole("button", { name: "Hide details" }).click();
  await shoot(page, "review-history-search");
  item.text = "no longer matches";
  item.updatedAt++;
  matches = [];
  socket?.send(
    JSON.stringify({ t: "task.event", taskId: task.id, event: { t: "item.upsert", item } }),
  );
  await expect(page.getByText("No matching messages", { exact: true })).toBeVisible();
});

test("occupied restore shows recovery instructions and the saved path as code", async ({
  page,
}) => {
  const task = baseTask({
    archivedAt: Date.now(),
    worktreePath: "/saved/project with `quotes`/worktrees/task",
  });
  await page.route(`**/api/tasks/${task.id}/restore`, (route) =>
    route.fulfill({
      status: 409,
      json: {
        error:
          "The saved folder is occupied by other files. Move those files or recover the original folder, then try restoring again.",
      },
    }),
  );
  await openApp(page, "/board/archived", { state: { ...SAMPLE, tasks: [...SAMPLE.tasks, task] } });
  const row = page.locator(`li[data-focus-row="${task.id}"]`);
  await row.getByRole("button", { name: "Restore task" }).click();
  await expect(row.getByRole("alert")).toContainText(
    "Move those files or recover the original folder",
  );
  await expect(row.getByRole("alert").locator("code")).toHaveText(task.worktreePath ?? "");
  await shoot(page, "review-occupied-restore");
});
