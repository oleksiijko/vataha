import { expect, type Page, test } from "@playwright/test";
import type { Item, ItemOfKind, RoomWithMembers, State, Task } from "../src/shared/contracts";
import { sampleState } from "../src/web/app/preview/sample-data";
import { openApp } from "./support";

const fresh = (patch: Partial<State> = {}): State => ({ ...sampleState(Date.now()), ...patch });
const groups = (page: Page) => page.locator("[data-inbox-group]");
const rows = (page: Page) => page.getByTestId("inbox-row");

function taskWith(state: State, kind: NonNullable<Task["attention"]>["kind"]): Task {
  const task = state.tasks.find((t) => t.attention?.kind === kind);
  if (!task) throw new Error(`no ${kind} task`);
  return task;
}

const base = (taskSession: string, seq: number) => ({
  id: `itm${String(seq).padStart(9, "0")}`,
  sessionId: taskSession,
  turnId: null,
  seq,
  createdAt: Date.now(),
  updatedAt: Date.now(),
});

/** Serves a task's items and stops the real core from answering for it. */
async function serveItems(page: Page, task: Task, items: Item[]) {
  await page.route(`**/api/tasks/${task.id}/items**`, (route) =>
    route.fulfill({ json: { items, hasMore: false } }),
  );
}

test.describe("inbox", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("lists what waits, most urgent first, and matches the sidebar count", async ({ page }) => {
    const state = fresh();
    const review = state.tasks.find((t) => t.title === "Upgrade the test runner");
    if (review) review.checks = { status: "failed", summary: "2 tests still fail", rounds: 3 };
    await openApp(page, "/inbox", { state });
    await expect(groups(page)).toHaveCount(5);
    await expect(groups(page).getByRole("heading")).toHaveText([
      /Questions and permissions/,
      /Failed or interrupted/,
      /Waiting for approval/,
      /Paused rooms/,
      /Checks failed/,
    ]);
    await expect(rows(page)).toHaveCount(7);
    await expect(page.getByTestId("inbox-count")).toContainText("7");
    await expect(page).toHaveTitle("(7) Vataha");

    const failed = rows(page).filter({ hasText: "Fix flaky checkout test" });
    await expect(failed.getByRole("button", { name: "Retry" })).toBeVisible();
    const interrupted = rows(page).filter({ hasText: "Rename the billing module" });
    await expect(interrupted.getByRole("button", { name: "Continue" })).toBeVisible();
    const checks = rows(page).filter({ hasText: "Upgrade the test runner" });
    await expect(checks).toContainText("2 tests still fail");
    await expect(checks.getByRole("button", { name: "Mark done" })).toBeVisible();
    // Every row links to its task.
    await failed.getByRole("link", { name: "Fix flaky checkout test" }).click();
    await expect(page).toHaveURL(/\/tasks\/tsk/);
  });

  test("answers a permission in place", async ({ page }) => {
    const state = fresh();
    const task = taskWith(state, "permission");
    const call: ItemOfKind<"tool_call"> = {
      ...base("ses000000001", 1),
      kind: "tool_call",
      toolCallId: "call-1",
      title: "Run bun run migrate --env staging",
      toolKind: "execute",
      status: "pending",
      content: [],
      locations: [],
    } as ItemOfKind<"tool_call">;
    const permission: ItemOfKind<"permission"> = {
      ...base("ses000000001", 2),
      kind: "permission",
      requestId: "req-1",
      toolCallId: "call-1",
      options: [
        { id: "allow-once", name: "Allow once", kind: "allow_once" },
        { id: "allow-always", name: "Always allow", kind: "allow_always" },
        { id: "reject", name: "Reject", kind: "reject_once" },
      ],
      status: "pending",
      selectedOptionId: null,
    };
    await serveItems(page, task, [call, permission]);
    const answers: unknown[] = [];
    await page.route("**/api/permissions/req-1/answer", (route) => {
      answers.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    });
    await openApp(page, "/inbox", { state });
    const row = rows(page).filter({ hasText: task.title });
    await expect(row).toContainText("Asks to Run bun run migrate --env staging");
    await row.getByRole("button", { name: "Allow once" }).click();
    await expect.poll(() => answers).toEqual([{ optionId: "allow-once" }]);
  });

  test("answers a question with an option or in words", async ({ page }) => {
    const state = fresh();
    const task = taskWith(state, "question");
    const question: ItemOfKind<"question"> = {
      ...base("ses000000002", 1),
      kind: "question",
      requestId: "req-2",
      text: "ISO 8601 or the user's locale?",
      options: ["ISO 8601", "Locale"],
      status: "pending",
      answer: null,
    };
    await serveItems(page, task, [question]);
    const answers: unknown[] = [];
    await page.route("**/api/questions/req-2/answer", (route) => {
      answers.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    });
    await openApp(page, "/inbox", { state });
    const row = rows(page).filter({ hasText: task.title });
    await expect(row).toContainText("ISO 8601 or the user's locale?");
    await expect(row.getByRole("button", { name: "Send" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await row.getByRole("textbox", { name: "Your answer" }).fill("ISO, but show local time");
    await row.getByRole("button", { name: "Send" }).click();
    await row.getByRole("button", { name: "Locale" }).click();
    await expect
      .poll(() => answers)
      .toEqual([{ answer: "ISO, but show local time" }, { answer: "Locale" }]);
  });

  test("a paused room is one row, resumed in place", async ({ page }) => {
    const state = fresh();
    const held = taskWith(state, "room_paused");
    const room: RoomWithMembers = {
      id: "rom000000009",
      name: "API change",
      paused: true,
      pauseReason: "Paused after 12 messages.",
      createdAt: Date.now() - 60_000,
      members: [
        {
          roomId: "rom000000009",
          taskId: held.id,
          handle: "api",
          joinedAt: 0,
          lastReadMessageId: 0,
        },
      ],
    };
    state.rooms = [room];
    await page.route(`**/api/rooms/${room.id}/resume`, (route) =>
      route.fulfill({ json: { ...room, paused: false, pauseReason: null } }),
    );
    await openApp(page, "/inbox", { state });
    const roomRows = page.locator('[data-inbox-group="rooms"]').getByTestId("inbox-row");
    await expect(roomRows).toHaveCount(1);
    await expect(roomRows).toContainText("Paused after 12 messages. 1 task waits for it.");
    await expect(roomRows.getByRole("link", { name: "Open room" })).toHaveAttribute(
      "href",
      `/rooms/${room.id}`,
    );
    await roomRows.getByRole("button", { name: "Resume" }).click();
    // The room is no longer paused; its task's own row stays until the core clears it.
    await expect(roomRows.getByRole("link", { name: "API change", exact: true })).toHaveCount(0);
    await expect(roomRows).toHaveCount(1);
    await expect(roomRows).toContainText(held.title);
  });

  test("a setup proposal is accepted or declined in place", async ({ page }) => {
    const proposal: ItemOfKind<"proposal"> = {
      ...base("ses000000003", 4),
      kind: "proposal",
      proposalId: "prp000000001",
      summary: "Set up the web crew",
      items: [
        { op: "create_agent", ref: "reviewer", name: "Reviewer", engineId: "claude" },
        { op: "create_agent", ref: "builder", name: "Builder", engineId: "codex" },
        { op: "create_task", ref: "first", project: "prj000000001", prompt: "Add a health check" },
      ],
      status: "pending",
      results: null,
    } as ItemOfKind<"proposal">;
    await page.route("**/api/setup", (route) =>
      route.fulfill({
        json: { session: null, items: [proposal] },
      }),
    );
    const answers: unknown[] = [];
    await page.route("**/api/setup/proposals/*/answer", (route) => {
      answers.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    });
    await openApp(page, "/inbox", { state: fresh() });
    const row = page.locator('[data-inbox-group="proposals"]').getByTestId("inbox-row");
    await expect(row).toContainText("Set up the web crew");
    await expect(row).toContainText("The setup assistant proposes 2 agents and 1 task.");
    await row.getByRole("button", { name: "Create all 3" }).click();
    await row.getByRole("button", { name: "Not now" }).click();
    await expect
      .poll(() => answers)
      .toEqual([
        { decision: "accept", refs: ["reviewer", "builder", "first"] },
        { decision: "decline" },
      ]);
  });

  test("when nothing waits it says so in one line", async ({ page }) => {
    const state = fresh();
    state.tasks = state.tasks.filter((t) => t.status !== "needs_you");
    await openApp(page, "/inbox", { state });
    await expect(page.getByText("Nothing needs you.")).toBeVisible();
    await expect(page.getByTestId("inbox-count")).toHaveCount(0);
  });

  test("a task that leaves needs-you leaves the inbox and the count", async ({ page }) => {
    const state = fresh();
    const failed = taskWith(state, "failed");
    await page.route(`**/api/tasks/${failed.id}/continue`, (route) =>
      route.fulfill({
        status: 202,
        json: { ...failed, status: "working", attention: null, updatedAt: Date.now() },
      }),
    );
    await openApp(page, "/inbox", { state });
    await expect(page.getByTestId("inbox-count")).toContainText("6");
    await rows(page)
      .filter({ hasText: failed.title })
      .getByRole("button", { name: "Retry" })
      .click();
    await expect(rows(page)).toHaveCount(5);
    await expect(page.getByTestId("inbox-count")).toContainText("5");
  });
});
