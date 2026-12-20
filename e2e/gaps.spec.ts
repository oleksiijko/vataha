import { expect, test } from "@playwright/test";
import { itemFactory } from "../src/web/app/preview/sample-transcript";
import { crewMessages, crewState, openCrew, serveMessages, shoot } from "./crew";
import { openApp, SAMPLE } from "./support";
import { openTask } from "./task-fixtures";

test("dragging an idle card to Done sends its revision and moves it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = structuredClone(SAMPLE);
  const task = state.tasks.find((task) => task.title === "Upgrade the test runner");
  if (!task) throw new Error("Missing review task");
  task.roomId = null;
  let body: unknown;
  await page.route(`**/api/tasks/${task.id}/done`, async (route) => {
    body = route.request().postDataJSON();
    await route.fulfill({ json: { ...task, status: "done", revision: task.revision + 1 } });
  });
  await openApp(page, "/board", { state });
  const card = page.locator(`[data-task-card="${task.id}"]`);
  await expect(card).toHaveAttribute("draggable", "true");
  await card.dragTo(page.locator('[data-board-column="done"]'));
  await expect.poll(() => body).toEqual({ expectedRevision: task.revision });
  await expect(
    page.locator('[data-board-column="done"]').locator(`[data-task-card="${task.id}"]`),
  ).toBeVisible();
  await expect(
    page.locator('[data-board-column="review"]').locator(`[data-task-card="${task.id}"]`),
  ).toHaveCount(0);
});

test("removing a room member keeps past messages", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = crewState();
  const room = state.rooms[0];
  const member = room?.members[0];
  if (!room || !member) throw new Error("Missing room member");
  await serveMessages(page, crewMessages(state));
  let removed: unknown;
  await page.route(`**/api/rooms/${room.id}/members/${member.taskId}`, async (route) => {
    expect(route.request().method()).toBe("DELETE");
    removed = route.request().postDataJSON();
    await route.fulfill({
      json: { ...room, revision: room.revision + 1, members: room.members.slice(1) },
    });
  });
  await openCrew(page, `/rooms/${room.id}`, { state });
  // Firefox's role query crashes on bulk DOM reads; use the same labelled section.
  const messages = page.locator('section[aria-label^="Messages in "]');
  await expect(messages.locator("[data-message-id]").first()).toBeVisible();
  const before = await messages.locator("[data-message-id]").evaluateAll((rows) =>
    rows.map((row) => ({
      id: row.getAttribute("data-message-id"),
      text: row.querySelector("p")?.textContent,
    })),
  );
  await page.getByRole("button", { name: `Remove @${member.handle} from the room` }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Remove member", exact: true })
    .click();
  await expect.poll(() => removed).toEqual({ expectedRevision: room.revision });
  await expect(
    page
      .getByRole("complementary", { name: "Members" })
      .locator(`[data-member="${member.handle}"]`),
  ).toHaveCount(0);
  await expect
    .poll(() =>
      messages.locator("[data-message-id]").evaluateAll((rows) =>
        rows.map((row) => ({
          id: row.getAttribute("data-message-id"),
          text: row.querySelector("p")?.textContent,
        })),
      ),
    )
    .toEqual(before);
});

test("proposal edits and reordering are submitted together", async ({ page }) => {
  const item = itemFactory(Date.now());
  const proposal = item("proposal", {
    proposalId: "pro000000001",
    revision: 3,
    summary: "Add two agents",
    status: "pending",
    results: null,
    items: [
      {
        op: "create_agent",
        ref: "first",
        name: "First helper",
        engineId: "claude-code",
        autonomy: "ask",
      },
      {
        op: "create_agent",
        ref: "second",
        name: "Second helper",
        engineId: "claude-code",
        autonomy: "ask",
      },
    ],
  });
  let answer: unknown;
  await page.route("**/api/setup/proposals/*/answer", async (route) => {
    answer = route.request().postDataJSON();
    await route.fulfill({ json: { ok: true, proposal: { ...proposal, status: "applied" } } });
  });
  await openTask(page, { items: [proposal] });
  const card = page.locator('[data-item-kind="proposal"]');
  const first = card.getByRole("listitem").first();
  await first.getByText("Edit agent", { exact: true }).click();
  await first.getByRole("textbox", { name: "Name", exact: true }).fill("Review helper");
  await card.getByRole("button", { name: "Move Second helper up" }).click();
  await expect(card.getByRole("listitem").first()).toContainText("Second helper");
  await card.getByRole("button", { name: "Create 2 items" }).click();
  await expect
    .poll(() => answer)
    .toEqual({
      decision: "apply",
      expectedRevision: 3,
      items: [proposal.items[1], { ...proposal.items[0], name: "Review helper" }],
    });
  await expect(card).toContainText("Created");
});

// Reuse the view sweep for the populated state reached by each feature's interaction.
test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus)
    await shoot(page, `feature-${info.title.replace(/[^a-z0-9]+/gi, "-")}-${info.project.name}`);
});
