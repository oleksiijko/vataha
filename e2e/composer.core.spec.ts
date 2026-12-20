import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { savedMessagesSchema } from "../src/shared/composer";
import { agentSchema, projectSchema, taskSchema } from "../src/shared/contracts";
import { openApp, tempDir, token } from "./support";

async function call(request: APIRequestContext, method: string, path: string, body?: unknown) {
  const response = await request.fetch(path, {
    method,
    headers: { Authorization: `Bearer ${token()}` },
    data: body,
  });
  if (!response.ok())
    throw new Error(`${method} ${path}: ${response.status()} ${await response.text()}`);
  return response.json();
}
async function fixture(request: APIRequestContext, prompt = "reply: Ready") {
  const folder = tempDir("composer-");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  mkdirSync(join(folder, "src"));
  mkdirSync(join(folder, "my docs"));
  writeFileSync(join(folder, "src", "a.ts"), "export const first = 1;\nexport const second = 2;\n");
  writeFileSync(join(folder, "my docs", "guide.md"), "Guide\n");
  writeFileSync(join(folder, "b.ts"), "export const before = true;\n");
  git("add", ".");
  git("-c", "user.email=e2e@example.com", "-c", "user.name=e2e", "commit", "-qm", "initial");
  const project = projectSchema.parse(
    await call(request, "POST", "/api/projects", { path: folder }),
  );
  const agent = agentSchema.parse(
    await call(request, "POST", "/api/agents", {
      name: `Composer ${Date.now()}`,
      engineId: "fake",
      autonomy: "ask",
    }),
  );
  const task = taskSchema.parse(
    await call(request, "POST", "/api/tasks", {
      projectId: project.id,
      agentId: agent.id,
      title: "Review the search results",
      prompt,
    }),
  );
  return { task, folder };
}
async function current(request: APIRequestContext, id: string) {
  const tasks: unknown = await call(request, "GET", "/api/tasks");
  if (!Array.isArray(tasks)) throw new Error("Expected tasks");
  const task = tasks.map((entry) => taskSchema.parse(entry)).find((entry) => entry.id === id);
  if (!task) throw new Error("Task is missing");
  return task;
}
async function start(request: APIRequestContext, id: string) {
  await call(request, "POST", `/api/tasks/${id}/start`);
  await expect.poll(async () => (await current(request, id)).status).toBe("review");
  return current(request, id);
}
const message = (page: Page) => page.getByRole("combobox", { name: "Message", exact: true });
const savedRows = (page: Page) => page.getByTestId("saved-message");

test("saved messages: pre-run Enter, edit, reorder, delete, stale edits, send and archive", async ({
  page,
  request,
  context,
}) => {
  const { task } = await fixture(request);
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  const composer = page.getByRole("region", { name: "Message composer" });
  await expect(composer.getByRole("button", { name: "Send message" })).toHaveCount(0);
  await expect(message(page)).toHaveAccessibleDescription("Start the task to send messages");
  await message(page).fill("reply: First saved");
  await message(page).press("Enter");
  await expect(savedRows(page)).toHaveCount(1);
  await expect(message(page)).toHaveValue("");
  await expect(
    savedRows(page).getByRole("button", { name: "Send saved message now" }),
  ).toBeDisabled();
  await expect(savedRows(page).getByRole("button", { name: /Move message/ })).toHaveCount(0);
  const saved = page.getByRole("region", { name: "Saved messages" });
  await expect(saved).toContainText("Send manually");
  await saved.locator("summary").click();
  await expect(savedRows(page)).not.toBeVisible();
  await saved.locator("summary").press("Enter");
  await expect(savedRows(page)).toBeVisible();
  await message(page).fill("reply: Second saved");
  await page.getByRole("button", { name: "Save for later", exact: true }).click();
  await expect(savedRows(page)).toHaveCount(2);
  await savedRows(page).nth(1).getByRole("button", { name: "Move message up" }).click();
  await expect(savedRows(page).first()).toContainText("Second saved");
  await savedRows(page)
    .first()
    .getByRole("button", { name: "Edit saved message", exact: true })
    .click();
  const edit = page.getByRole("combobox", { name: "Edit saved message", exact: true });
  await edit.fill("reply: Local edit");
  const otherPage = await context.newPage();
  await openApp(otherPage, `/tasks/${task.id}`, { sample: false });
  await savedRows(otherPage)
    .first()
    .getByRole("button", { name: "Edit saved message", exact: true })
    .click();
  await otherPage.getByRole("combobox", { name: "Edit saved message" }).fill("reply: Remote edit");
  await otherPage.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(savedRows(otherPage).first()).toContainText("Remote edit");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("changed since");
  await expect(edit).toHaveValue("reply: Local edit");
  await page.getByRole("button", { name: "Keep edit against latest" }).click();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(savedRows(page).first()).toContainText("Local edit");
  await otherPage.close();
  await savedRows(page).nth(1).getByRole("button", { name: "Delete saved message" }).click();
  await expect(savedRows(page)).toHaveCount(1);
  await start(request, task.id);
  await expect(composer.getByRole("button", { name: "Send message" })).toBeVisible();
  await expect(savedRows(page)).toHaveCount(1);
  await savedRows(page).first().getByRole("button", { name: "Send saved message now" }).click();
  await expect(savedRows(page)).toHaveCount(0);
  await expect(
    page.locator('[data-item-kind="agent_message"]').filter({ hasText: "Local edit" }),
  ).toBeVisible();
  await message(page).fill("Keep this for tomorrow");
  await page.getByRole("button", { name: "Save for later", exact: true }).click();
  await expect(savedRows(page)).toHaveCount(1);
  await call(request, "POST", `/api/tasks/${task.id}/archive`);
  await expect(savedRows(page)).toContainText("Keep this for tomorrow");
  await expect(savedRows(page).getByRole("button")).toHaveCount(0);
});

test("references: base tree, keyboard descent, highlight, quiet warning and dispatch expansion", async ({
  page,
  request,
}) => {
  const { task, folder } = await fixture(request, 'reply: @"my docs/guide.md"');
  writeFileSync(join(folder, "only-live.ts"), "not in the base");
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await message(page).fill("@my");
  await expect(page.getByRole("option", { name: "my docs/", exact: true })).toBeVisible();
  await message(page).press("Shift+Enter");
  await expect(message(page)).toHaveValue("@my\n");
  await expect(savedRows(page)).toHaveCount(0);
  await message(page).fill("@my");
  await expect(page.getByRole("option", { name: "my docs/", exact: true })).toBeVisible();
  await message(page).press("Tab");
  await expect(message(page)).toHaveValue('@"my docs/');
  await message(page).press("ArrowDown");
  await message(page).press("Enter");
  await expect(message(page)).toHaveValue('@"my docs/guide.md" ');
  await expect(page.locator("mark.bg-info-tint")).toHaveCount(1);
  await expect(savedRows(page)).toHaveCount(0);
  await message(page).fill("@only-live.ts");
  await expect(page.getByText("1 unresolved reference — sent as typed.")).toBeVisible();
  const running = await start(request, task.id);
  const agentMessages = page.locator('[data-item-kind="agent_message"]');
  await expect(agentMessages).toContainText(
    join(running.worktreePath ?? "", "my docs", "guide.md"),
  );
  expect((await current(request, task.id)).prompt).toBe('reply: @"my docs/guide.md"');
  writeFileSync(join(running.worktreePath ?? "", "new.ts"), "new");
  await message(page).blur();
  await message(page).fill("@new");
  await message(page).focus();
  await expect(page.getByRole("option", { name: "new.ts", exact: true })).toBeVisible();
  await message(page).press("Escape");
  await expect(message(page)).toHaveAttribute("aria-expanded", "false");
  await message(page).fill("reply: @new.ts and @missing");
  await message(page).press("Escape");
  await message(page).press("Enter");
  await expect(agentMessages.last()).toContainText(
    `${join(running.worktreePath ?? "", "new.ts")} and @missing`,
  );
});

test("pending permissions and questions keep composing available and Enter saves", async ({
  page,
  request,
}) => {
  const { task } = await fixture(
    request,
    'permission: src/a.ts\nmcp:ask_user {"question":"Which path?","options":["A","B"]}\nreply: Finished',
  );
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await call(request, "POST", `/api/tasks/${task.id}/start`);
  await expect(page.getByRole("region", { name: "Permission request" })).toBeVisible();
  await message(page).fill("After permission");
  await message(page).press("Enter");
  await expect(savedRows(page)).toHaveCount(1);
  await expect(
    savedRows(page).getByRole("button", { name: "Send saved message now" }),
  ).toHaveAttribute("aria-disabled", "true");
  const pendingSaved = savedMessagesSchema.parse(
    await call(request, "GET", `/api/tasks/${task.id}/saved-messages`),
  );
  const refused = await request.post(`/api/tasks/${task.id}/saved-messages`, {
    headers: { Authorization: `Bearer ${token()}` },
    data: {
      action: "send",
      id: pendingSaved.messages[0]?.id,
      expectedRevision: pendingSaved.revision,
    },
  });
  expect(refused.status()).toBe(409);
  expect(
    savedMessagesSchema.parse(await call(request, "GET", `/api/tasks/${task.id}/saved-messages`)),
  ).toEqual(pendingSaved);

  await page.getByRole("button", { name: /Allow once/ }).click();
  await expect(page.getByRole("region", { name: "Question", exact: true })).toBeVisible();
  await message(page).fill("After the answer");
  await message(page).press("Enter");
  await expect(savedRows(page)).toHaveCount(2);
  await page.getByRole("textbox", { name: "Your answer" }).fill("A");
  await page.getByRole("button", { name: "Send answer", exact: true }).click();
  await expect(
    page.locator('[data-item-kind="agent_message"]').filter({ hasText: "Finished" }),
  ).toBeVisible();
});

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 390]) {
    test(`diff selection, send/save and screenshots ${theme} ${width}`, async ({
      page,
      request,
    }, info) => {
      await page.setViewportSize({ width, height: 900 });
      const { task } = await fixture(request);
      const ready = await start(request, task.id);
      const tree = ready.worktreePath ?? "";
      writeFileSync(
        join(tree, "src", "a.ts"),
        'export const first = 10;\nexport const second = 20;\nexport const description = "' +
          "long line ".repeat(50) +
          '";\n',
      );
      writeFileSync(join(tree, "b.ts"), "export const before = false;\n");
      writeFileSync(join(tree, "untracked.ts"), "new\n");
      await openApp(page, `/tasks/${task.id}`, { sample: false, theme });
      const output = process.env.VATAHA_COMPOSER_SHOTS;
      if (output) mkdirSync(output, { recursive: true });
      const shot = async (name: string) =>
        page.screenshot({
          path: output
            ? join(output, `${name}-${width}-${theme}.png`)
            : info.outputPath(`${name}.png`),
          animations: "disabled",
        });
      await message(page).fill("Review @src");
      await expect(page.getByRole("option", { name: "src/", exact: true })).toBeVisible();
      await shot("references");
      await message(page).press("Tab");
      await message(page).press("ArrowDown");
      await message(page).press("Enter");
      await page.getByRole("button", { name: "Save for later", exact: true }).click();
      await expect(savedRows(page)).toHaveCount(1);
      await shot("saved-messages");
      const expand = page.getByRole("button", { name: "Expand diff" });
      if (width === 390) {
        await page.getByRole("button", { name: "More actions", exact: true }).click();
        await page.getByRole("menuitem", { name: "Show details", exact: true }).click();
      }
      await expect(page.getByTestId("git-counts")).toContainText("2 uncommitted · 1 untracked");
      await shot("changes");
      await expand.click();
      const review = page.getByRole("dialog").filter({
        has: page.getByRole("heading", { name: "Changes · Review the search results" }),
      });
      const lines = review.getByRole("button", { name: /^Select / });
      await lines.first().click();
      await lines.nth(4).click({ modifiers: ["Shift"] });
      await expect(review.getByText("5 selected lines")).toBeVisible();
      await review
        .getByRole("combobox", { name: "Message about selected lines" })
        .fill("Keep these changes small.");
      await shot("diff-selection");
      const widths = await review.evaluate((element) => ({
        width: element.clientWidth,
        pageWidth: document.documentElement.scrollWidth,
        viewport: innerWidth,
        overflow: Array.from(element.querySelectorAll("figure")).some(
          (figure) => figure.scrollWidth > figure.clientWidth,
        ),
      }));
      expect(widths.pageWidth).toBeLessThanOrEqual(widths.viewport);
      expect(widths.overflow).toBe(true);
      if (width === 1440) expect(widths.width).toBeGreaterThan(1200);
      await review.getByRole("button", { name: "Save for later", exact: true }).click();
      await expect(review.getByRole("region", { name: "Compose from selected lines" })).toHaveCount(
        0,
      );
      const collection = savedMessagesSchema.parse(
        await call(request, "GET", `/api/tasks/${task.id}/saved-messages`),
      );
      expect(collection.messages.at(-1)?.text).toContain("File: b.ts");
      expect(collection.messages.at(-1)?.text).toContain("File: src/a.ts");
      expect(collection.messages.at(-1)?.text).toContain("```diff");
      await lines.first().focus();
      await page.keyboard.press("Space");
      await review
        .getByRole("combobox", { name: "Message about selected lines" })
        .fill("reply: Diff sent");
      await review.getByRole("button", { name: "Send message", exact: true }).click();
      await expect(review.getByRole("region", { name: "Compose from selected lines" })).toHaveCount(
        0,
      );
      await page.keyboard.press("Escape");
      await expect(page.locator('[data-slot="dialog-content"]')).toHaveCount(0);
      await expect(
        page.locator('[data-item-kind="agent_message"]').filter({ hasText: "Diff sent" }),
      ).toBeVisible();
      await expect.poll(async () => (await current(request, task.id)).status).toBe("review");
      const details = page.getByRole("dialog", { name: "Task details", exact: true });
      if (width === 390) {
        await expect(details).toBeVisible();
        await details.getByRole("button", { name: "Close", exact: true }).click();
        await expect(page.locator('[data-slot="sheet-content"]')).toHaveCount(0);
      }
      await savedRows(page)
        .first()
        .getByRole("button", { name: "Edit saved message", exact: true })
        .click();
      await shot("saved-edit");
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await call(request, "POST", `/api/tasks/${task.id}/archive`);
      await expect(page.getByText("This task is archived. Its chat is read-only.")).toBeVisible();
      await shot("archived");
    });
  }

test("a late refusal after returning to a task preserves both drafts through reload", async ({
  page,
  request,
}) => {
  const { task } = await fixture(request);
  await start(request, task.id);
  await openApp(page, `/tasks/${task.id}`, { sample: false, theme: "light" });
  const box = message(page);
  const held = Promise.withResolvers<void>();
  const path = `**/api/tasks/${task.id}/send`;
  await page.route(path, async (route) => {
    await held.promise;
    await route.fulfill({ status: 409, json: { error: "This task changed." } });
  });
  const sent = page.waitForRequest(path);
  await box.fill("Review this");
  await box.press("Enter");
  try {
    await sent;
    await page.getByRole("link", { name: "Home", exact: true }).click();
    await expect(box).toHaveCount(0);
    await page.goBack();
    await box.fill("Keep the new note");
    await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeDisabled();
  } finally {
    held.resolve();
  }
  await expect(box).toHaveValue("Review this\nKeep the new note");
  await page.reload();
  await expect(box).toHaveValue("Review this\nKeep the new note");
});
