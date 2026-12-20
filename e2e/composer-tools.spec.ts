import { expect, test } from "@playwright/test";
import { itemFactory } from "../src/web/app/preview/sample-transcript";
import { shoot } from "./crew";
import { openTask, TASK_ID } from "./task-fixtures";

const message = (page: import("@playwright/test").Page) =>
  page.getByRole("combobox", { name: "Message", exact: true });

test.beforeEach(async ({ page }) => {
  await page.route(`**/api/tasks/${TASK_ID}/commands`, (route) =>
    route.fulfill({ json: [{ name: "review", description: "Review the current changes" }] }),
  );
});

test("saved prompts can be saved and inserted without sending", async ({ page }) => {
  await openTask(page);
  await message(page).fill("Review the changed files carefully.");
  await page.getByRole("button", { name: "Prompts", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Saved prompts" });
  await dialog.getByRole("button", { name: "Save a prompt" }).click();
  await dialog
    .getByRole("textbox", { name: "Name", exact: true })
    .fill(`Review ${test.info().testId}`);
  await dialog.getByRole("button", { name: "Save prompt", exact: true }).click();
  const row = dialog.locator("div.rounded-md").filter({ hasText: `Review ${test.info().testId}` });
  await expect(row).toContainText("Review the changed files carefully.");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await message(page).fill("");
  await page.getByRole("button", { name: "Prompts", exact: true }).click();
  await row.getByRole("button", { name: "Insert", exact: true }).click();
  await expect(message(page)).toHaveValue("Review the changed files carefully.");
  await expect(message(page)).toBeFocused();
  await expect(page.locator('[data-item-kind="user_message"]')).toHaveCount(0);
});

test("slash commands complete from the keyboard into the draft", async ({ page }) => {
  await openTask(page);
  await message(page).fill("/rev");
  await expect(page.getByRole("option", { name: /review/ })).toBeVisible();
  await message(page).press("Enter");
  await expect(message(page)).toHaveValue("/review ");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(page.locator('[data-item-kind="user_message"]')).toHaveCount(0);
});

test("skills picker inserts a reported skill", async ({ page }) => {
  await page.route("**/api/engines/*/skills**", (route) =>
    route.fulfill({
      json: {
        supported: true,
        skills: [{ name: "audit", description: "Audit the changes", source: "project" }],
        warnings: [],
      },
    }),
  );
  await page.route("**/api/connections", (route) => route.fulfill({ json: [] }));
  await openTask(page);
  await page.getByRole("button", { name: "Skills & commands", exact: true }).click();
  await page.getByRole("textbox", { name: "Find a skill or command" }).fill("audit");
  await page.getByRole("button", { name: "audit Skill Audit the changes" }).click();
  await expect(message(page)).toHaveValue("Use the audit skill. ");
  await expect(message(page)).toBeFocused();
});

test("attachments upload bytes and retain the reference in the draft", async ({ page }) => {
  let uploaded: unknown;
  await page.route(`**/api/tasks/${TASK_ID}/attachments`, async (route) => {
    uploaded = route.request().postDataJSON();
    await route.fulfill({ json: { path: ".vataha-attachments/abc/notes.txt", name: "notes.txt" } });
  });
  await openTask(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files", exact: true }).click();
  await (await chooser).setFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Keep the API stable."),
  });
  await expect(message(page)).toHaveValue(/@.*\.vataha-attachments\/abc\/notes.txt/);
  expect(uploaded).toEqual({
    name: "notes.txt",
    data: Buffer.from("Keep the API stable.").toString("base64"),
    expectedRevision: 0,
  });
  await page.getByRole("button", { name: "Remove notes.txt" }).click();
  await expect(message(page)).not.toHaveValue(/notes.txt/);
});

test("a refused send restores the draft once and preserves text typed in flight", async ({
  page,
}) => {
  const refusal = Promise.withResolvers<void>();
  const item = itemFactory(Date.now());
  await page.route(`**/api/tasks/${TASK_ID}/send`, async (route) => {
    await refusal.promise;
    await route.fulfill({
      status: 409,
      json: { error: "This task changed. Reload and try again." },
    });
  });
  await openTask(page, { items: [item("agent_message", { text: "Ready for another message" })] });
  await message(page).fill("Review the API");
  const sent = page.waitForRequest(`**/api/tasks/${TASK_ID}/send`);
  await message(page).press("Enter");
  await sent;
  await expect(message(page)).toHaveValue("");
  await message(page).fill("Keep this new note");
  refusal.resolve();
  await expect(message(page)).toHaveValue("Review the API\nKeep this new note");
  await expect(page.getByText("Could not send the message", { exact: true })).toBeVisible();
});

test("sent files open an authenticated preview and download", async ({ page }) => {
  const item = itemFactory(Date.now());
  await page.route(`**/api/tasks/${TASK_ID}/file?*`, (route) =>
    route.fulfill({ contentType: "text/plain", body: "Completed audit report." }),
  );
  await openTask(page, {
    items: [item("agent_message", { text: "[report.txt](report.txt)" })],
  });
  await page
    .getByRole("region", { name: "Conversation" })
    .getByRole("button", { name: "Open", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "report.txt" });
  await expect(dialog).toContainText("Completed audit report.");
  await expect(dialog.getByRole("link", { name: "Download file" })).toHaveAttribute(
    "download",
    "report.txt",
  );
  await expect(dialog.getByRole("link", { name: "Download file" })).toHaveAttribute(
    "href",
    /^blob:/,
  );
});

test("selected message text becomes a quote in the composer", async ({ page }) => {
  const item = itemFactory(Date.now());
  await openTask(page, {
    items: [item("agent_message", { text: "Review this sentence" })],
  });
  await page.getByText("Review this sentence", { exact: true }).click({ clickCount: 3 });
  await page.getByRole("button", { name: "Quote selection" }).click();
  await expect(message(page)).toHaveValue(/^> Review this sentence\s*$/);
  await expect(message(page)).toBeFocused();
});

test("sent history inserts earlier wording without sending", async ({ page }) => {
  await page.route(`**/api/tasks/${TASK_ID}/sent-history**`, (route) =>
    route.fulfill({
      json: {
        messages: [
          {
            id: "itm000000001",
            text: "Keep the exported API stable.",
            seq: 1,
            createdAt: Date.now(),
          },
        ],
        before: null,
      },
    }),
  );
  await openTask(page);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Sent messages" })
    .getByRole("button", { name: "Insert to resend" })
    .click();
  await expect(message(page)).toHaveValue("Keep the exported API stable.");
  await expect(message(page)).toBeFocused();
  await expect(page.locator('[data-item-kind="user_message"]')).toHaveCount(0);
});

test("Markdown images load local bytes and require consent for remote bytes", async ({ page }) => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQ1cAAAAASUVORK5CYII=",
    "base64",
  );
  let remoteReads = 0;
  await page.route(`**/api/tasks/${TASK_ID}/file?*`, (route) =>
    route.fulfill({ contentType: "image/png", body: png }),
  );
  await page.route("https://images.example.com/result.png", (route) => {
    remoteReads++;
    return route.fulfill({ contentType: "image/png", body: png });
  });
  const item = itemFactory(Date.now());
  await openTask(page, {
    items: [
      item("agent_message", {
        text: "![Local result](result.png)\n\n![Remote result](https://images.example.com/result.png)",
      }),
    ],
  });
  const local = page.getByRole("img", { name: "Local result" });
  await expect(local).toBeVisible();
  await expect.poll(() => local.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  expect(remoteReads).toBe(0);
  await page.getByRole("button", { name: "Load remote image: Remote result" }).click();
  const remote = page.getByRole("img", { name: "Remote result" });
  await expect.poll(() => remote.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  expect(remoteReads).toBe(1);
});

test("context compaction keeps its summary behind a disclosure", async ({ page }) => {
  const item = itemFactory(Date.now());
  await openTask(page, {
    items: [
      item("notice", {
        level: "info",
        text: "Context compacted",
        compaction: {
          id: "compact-1",
          status: "completed",
          summary: "Preserve the pagination contract.",
          error: null,
        },
      }),
    ],
  });
  await expect(page.getByText("Context compacted", { exact: true })).toBeVisible();
  await expect(page.getByText("Preserve the pagination contract.")).toBeHidden();
  await page.getByText("Compaction summary", { exact: true }).click();
  await expect(page.getByText("Preserve the pagination contract.")).toBeVisible();
});

test("plan approval submits the exact reviewed text and revision", async ({ page }) => {
  const item = itemFactory(Date.now());
  let answer: unknown;
  await page.route("**/api/permissions/plan-1/answer", async (route) => {
    answer = route.request().postDataJSON();
    await route.fulfill({ json: { ok: true } });
  });
  await openTask(page, {
    task: { status: "needs_you", attention: { kind: "permission", detail: "Approve the plan" } },
    items: [
      item("permission", {
        requestId: "plan-1",
        toolCallId: "exit-plan",
        status: "pending",
        selectedOptionId: null,
        options: [
          { id: "allow", name: "Allow once", kind: "allow_once" },
          { id: "deny", name: "Reject", kind: "reject_once" },
        ],
        planReview: { text: "Add cursor pagination, then test it.", revision: 7 },
      }),
    ],
  });
  await expect(page.getByRole("region", { name: "Permission request" })).toContainText(
    "Add cursor pagination, then test it.",
  );
  await page.getByRole("button", { name: /^Approve plan/ }).click();
  await expect
    .poll(() => answer)
    .toEqual({
      optionId: "allow",
      expectedRevision: 7,
      expectedPlanText: "Add cursor pagination, then test it.",
    });
});

test("subagent tabs isolate child messages and return to the main composer", async ({ page }) => {
  const item = itemFactory(Date.now());
  await openTask(page, {
    items: [
      item("agent_message", { text: "Main conversation answer" }),
      item("notice", {
        level: "info",
        text: "",
        subagent: { id: "child-1", title: "Audit helper" },
      }),
      item("agent_message", {
        text: "Child audit findings",
        nativeSessionId: "child-1",
      }),
    ],
  });
  await expect(page.getByText("Main conversation answer")).toBeVisible();
  await expect(page.getByText("Child audit findings")).toHaveCount(0);
  await page.getByRole("tab", { name: "Audit helper" }).click();
  await expect(page.getByText("Child audit findings")).toBeVisible();
  await expect(page.getByText("Main conversation answer")).toHaveCount(0);
  await expect(message(page)).toHaveCount(0);
  await page.getByRole("tab", { name: "Main", exact: true }).click();
  await expect(message(page)).toBeVisible();
});

// Reuse the view sweep for the populated state reached by each feature's interaction.
test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus)
    await shoot(page, `feature-${info.title.replace(/[^a-z0-9]+/gi, "-")}-${info.project.name}`);
});

test("retrying a failed saved message list keeps the unsent text", async ({ page }) => {
  let unavailable = true;
  await openTask(page, {
    task: { status: "todo" },
    serveSavedMessages: (route) =>
      unavailable
        ? route.fulfill({ status: 503, json: { error: "Saved messages unavailable" } })
        : route.fulfill({ json: { revision: 0, messages: [] } }),
  });
  const saved = page.getByRole("region", { name: "Saved messages" });
  await expect(saved.getByRole("alert")).toBeVisible();
  await message(page).fill("Keep this draft");
  const save = page.getByRole("button", { name: "Save for later", exact: true });
  await expect(save).toBeDisabled();
  unavailable = false;
  await saved.getByRole("button", { name: "Try again" }).click();
  await expect(saved).not.toBeVisible();
  await expect(save).toBeEnabled();
  await expect(message(page)).toHaveValue("Keep this draft");
});

for (const theme of ["light", "dark"] as const) {
  test(`message delivery and saved drafts stay usable on narrow screens in ${theme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openTask(page, {
      theme,
      serveSavedMessages: (route) =>
        route.fulfill({
          json: {
            revision: 1,
            messages: [{ id: "sav000000001", text: `Verify ${"a".repeat(120)}`, createdAt: 12345 }],
          },
        }),
      task: { status: "todo", worktreePath: null, branch: null, checks: null, usage: null },
    });
    const composer = page.getByRole("region", { name: "Message composer" });
    const delivery = composer.getByRole("button", { name: "About message delivery" });
    const saved = page.getByRole("region", { name: "Saved messages" });
    await expect(saved.getByTestId("saved-message")).toBeVisible();
    await expect(saved.getByRole("button", { name: "Send saved message now" })).toBeDisabled();
    for (const width of [1440, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 700 });
      await delivery.click();
      await expect(page.getByText(/Saved messages never go out automatically/)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(delivery).toBeFocused();
      for (const area of [composer, saved]) {
        expect(await area.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      await expect(composer.getByRole("button", { name: "Save for later" })).toBeInViewport();
      await expect(composer.getByRole("button", { name: "Send message" })).toHaveCount(0);
    }
    await page.route(`**/api/tasks/${TASK_ID}/sent-history**`, (route) =>
      route.fulfill({ json: { messages: [], before: null } }),
    );
    const history = composer.getByRole("button", { name: "History", exact: true });
    await history.click();
    const dialog = page.getByRole("dialog", { name: "Sent messages" });
    await expect(dialog.getByText("No sent messages yet.")).toBeVisible();
    await expect(dialog).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(history).toBeFocused();
    await message(page).fill("/rev");
    const option = page.getByRole("option", { name: /review/ });
    await expect(option).toBeInViewport({ ratio: 1 });
    await option.click();
    await expect(message(page)).toHaveValue("/review ");
    await expect(message(page)).toBeFocused();
  });
}

test("reply and reuse insert visible text without replacing a draft or sending", async ({
  page,
}) => {
  const item = itemFactory(Date.now());
  await openTask(page, {
    items: [
      item("user_message", { text: "Check the layout", queued: false }),
      item("agent_message", { text: "First line\nSecond line @secret" }),
    ],
  });
  const box = message(page);
  await box.fill("My note");
  const conversation = page.getByRole("region", { name: "Conversation" });
  await conversation.getByRole("button", { name: "Reply with quote" }).click();
  await expect(box).toHaveValue("My note\n\n> First line\n> Second line ＠secret\n\n");
  await expect(box).toBeFocused();
  await box.fill("");
  await conversation.getByRole("button", { name: "Reuse message" }).click();
  await expect(box).toHaveValue("Check the layout");
  await expect(conversation.locator('[data-item-kind="user_message"]')).toHaveCount(1);
  await expect(conversation.getByRole("button", { name: "Copy message" })).toHaveCount(2);
});
