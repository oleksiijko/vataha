import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import { clientFrameSchema, type Item, QUESTION_NOT_WAITING_NOTE } from "../src/shared/contracts";
import {
  itemFactory,
  longTranscript,
  sampleTranscript,
} from "../src/web/app/preview/sample-transcript";
import { pressTab } from "./support";
import { baseTask, openTask, TASK_ID } from "./task-fixtures";

const chat = (page: Page) => page.getByRole("region", { name: "Conversation" });
const header = (page: Page) => page.locator("header").first();

test.describe("task page: every item kind", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("renders the whole conversation without protocol text", async ({ page }) => {
    await openTask(page, { items: sampleTranscript(Date.now()) });
    const log = chat(page);

    // The user, right-aligned bubbles; a message held after a stop says so.
    await expect(
      log.getByText("Add pagination to the audit log. It loads every row today."),
    ).toBeVisible();
    await expect(log.getByText("Held", { exact: true })).toBeVisible();

    // Collapsed work, then its rows.
    const work = log.getByRole("button", { name: /Thought for 12s · read 2 files · searched/ });
    await expect(work).toBeVisible();
    await work.click();
    await expect(log.getByRole("button", { name: "Done: Read src/audit/list.ts" })).toBeVisible();
    await log.getByRole("button", { name: /Thought for 12s$/ }).click();
    await expect(log.getByText("The list renders all rows at once")).toBeVisible();

    // A file edit shows its diff; a command shows its input and output; a failure is marked.
    const editGroup = log.getByRole("button", { name: /edited 1 file · ran 2 commands/i });
    await editGroup.click();
    await expect(log.getByText("Edit src/audit/paginate.ts")).toBeVisible();
    await expect(log.getByText("const start = (page - 1) * size;").first()).toBeVisible();
    await log.getByRole("button", { name: /bun test src\/audit/ }).click();
    await expect(log.getByText("$ bun test src/audit")).toBeVisible();
    await expect(log.getByText("You chose: Allow once")).toBeVisible();
    await expect(log.getByText("· 1 failed")).toBeVisible();

    // Plan, question, room digest.
    await log.getByRole("button", { name: "Updated the plan · 2 of 4 done" }).click();
    await expect(log.getByText("Load the next page on scroll")).toBeVisible();
    await expect(log.getByText("Should the page size be 50 or 100?")).toBeVisible();
    await log.getByRole("button", { name: /3 new room messages/ }).click();
    await expect(log.getByText("Mobile ships on Friday.")).toBeVisible();
    await expect(log.getByText("@bohdan").first()).toBeVisible();
    await expect(log.getByRole("link", { name: "Open the room" })).toHaveAttribute(
      "href",
      "/rooms/rom000000001",
    );

    // Markdown: lists, code with a copy button, tables, links; raw HTML stays text.
    await expect(log.getByRole("cell", { name: "80 ms" })).toBeVisible();
    await expect(log.getByRole("button", { name: "Copy code" })).toBeVisible();
    await expect(log.getByText('<img src=x onerror="alert(1)">', { exact: false })).toBeVisible();
    await expect(log.locator("img")).toHaveCount(0);
    await expect(log.getByRole("link", { name: "safe link" })).toHaveAttribute(
      "rel",
      "noopener noreferrer",
    );

    // Notices: automatic answers, checks, setup, errors with what to do next, Continue.
    await expect(log.getByText("Allowed automatically: Read src/audit/list.ts")).toBeVisible();
    await expect(log.getByText(/Setup passed/)).toBeVisible();
    await expect(log.getByText(/Check failed \(exit 1\)/).first()).toBeVisible();
    await expect(
      log.getByText("The output went to the agent to fix; the check runs again after its turn."),
    ).toBeVisible();
    await expect(log.getByText(/Check passed/)).toBeVisible();
    await expect(log.getByText("The turn failed: the engine closed the connection.")).toBeVisible();
    // The task is in Review, so Continue is not offered and not suggested.
    await expect(log.getByText("Send a message that changes the approach.")).toBeVisible();
    await expect(log.getByText(/Continue to try again/)).toHaveCount(0);
    await expect(log.getByText("You asked the agent to continue")).toBeVisible();
    // The core's own prompts are never shown as the user's words.
    await expect(log.getByText("--- BEGIN check output")).toHaveCount(0);

    // A proposal card answers through its own route.
    let proposal: unknown = null;
    const card = sampleTranscript(Date.now()).find((i) => i.kind === "proposal");
    if (!card) throw new Error("No proposal in the transcript fixture");
    await page.route("**/api/setup/proposals/*/answer", async (route) => {
      proposal = route.request().postDataJSON();
      expect(route.request().url()).toContain(card.proposalId);
      await route.fulfill({ json: { ok: true, proposal: { ...card, status: "applied" } } });
    });
    await log.getByRole("button", { name: "Create 2 items" }).click();
    await expect
      .poll(() => proposal)
      .toEqual({ decision: "apply", expectedRevision: card.revision, items: card.items });
    await expect(log.locator('[data-item-kind="proposal"]')).toContainText("Created");
    await expect(log.getByRole("button", { name: "Create 2 items" })).toHaveCount(0);

    // The plan is pinned above the composer.
    await expect(page.getByTestId("plan-dock")).toContainText("Plan2 of 4 done");
  });

  test("the inspector shows changes, checks, details and the room", async ({ page }) => {
    await openTask(page, { items: sampleTranscript(Date.now()) });
    const inspector = page.getByTestId("inspector");
    // Review opens on Changes.
    await expect(inspector.getByRole("tab", { name: "Changes", selected: true })).toBeVisible();
    await expect(inspector.getByText("2 files")).toBeVisible();
    await inspector.getByRole("button", { name: /paginate\.ts/ }).click();
    await expect(inspector.getByText("const start = (page - 1) * size;")).toBeVisible();
    await expect(inspector.getByText("Line 1 · export function paginate")).toBeVisible();

    await inspector.getByRole("tab", { name: "Checks" }).click();
    await expect(inspector.getByText("Checks passed after 1 fix round")).toBeVisible();
    await expect(inspector.getByText("Run 1")).toBeVisible();
    await expect(inspector.getByText("Sent to the agent to fix.")).toBeVisible();

    await inspector.getByRole("tab", { name: "Details" }).click();
    await expect(inspector.getByText("Sonnet")).toBeVisible();
    await expect(inspector.getByText("vataha/add-pagination-tsk000")).toBeVisible();
    await expect(inspector.getByRole("button", { name: "Copy folder path" })).toBeVisible();
    await expect(inspector.getByText("54,300 total · 48,200 in · 6,100 out")).toBeVisible();

    await inspector.getByRole("tab", { name: "Room" }).click();
    await expect(inspector.getByText("Cursor pagination is live on staging.")).toBeVisible();
    await expect(inspector.getByRole("link", { name: "Open room" })).toBeVisible();

    // D toggles it; Escape leaves the composer so the shortcut works.
    await page.getByRole("combobox", { name: "Message" }).focus();
    await page.keyboard.press("Escape");
    await page.keyboard.press("d");
    await expect(inspector).toHaveCount(0);
    await page.keyboard.press("d");
    await expect(page.getByTestId("inspector")).toBeVisible();
  });
});

test.describe("task page: requests", () => {
  test("a permission is answered from the keyboard", async ({ page }) => {
    const item = itemFactory(Date.now());
    const items: Item[] = [
      item("user_message", { text: "Migrate the staging database.", queued: false }),
      item("tool_call", {
        toolCallId: "call-migrate",
        title: "Run the migration",
        toolKind: "execute",
        status: "pending",
        input: { command: "bun run migrate --env staging" },
        content: [],
        locations: [],
      }),
      item("permission", {
        requestId: "req-migrate",
        toolCallId: "call-migrate",
        options: [
          { id: "allow", name: "Allow once", kind: "allow_once" },
          { id: "never", name: "Refuse", kind: "reject_once" },
        ],
        status: "pending",
        selectedOptionId: null,
      }),
    ];
    let answer: unknown = null;
    await page.route("**/api/permissions/req-migrate/answer", async (route) => {
      answer = route.request().postDataJSON();
      await route.fulfill({ json: { ok: true } });
    });
    await openTask(page, {
      task: {
        status: "needs_you",
        attention: { kind: "permission", detail: "Allow: Run the migration" },
      },
      items,
    });
    const card = page.getByTestId("request-card");
    await expect(card).toContainText("Run the migration");
    await expect(card).toContainText("$ bun run migrate --env staging");
    await expect(page.getByPlaceholder("Write a message to save for later")).toBeVisible();
    // The header carries no second answer.
    await expect(header(page).getByRole("button", { name: "Continue", exact: true })).toHaveCount(
      0,
    );
    await page.keyboard.press("2");
    await expect.poll(() => answer).toEqual({ optionId: "never" });
  });

  for (const method of ["text", "option"] as const) {
    test(`a question is answered with ${method}`, async ({ page }) => {
      const item = itemFactory(Date.now());
      const items: Item[] = [
        item("user_message", { text: "Export the audit log.", queued: false }),
        item("question", {
          requestId: "req-format",
          text: "Which date format should the export use?",
          options: ["ISO 8601", "The user's locale"],
          status: "pending",
          answer: null,
          agentWaiting: true,
        }),
      ];
      const answers: unknown[] = [];
      await page.route("**/api/questions/req-format/answer", async (route) => {
        answers.push(route.request().postDataJSON());
        await route.fulfill({ json: { ok: true } });
      });
      await openTask(page, {
        task: {
          status: "needs_you",
          attention: { kind: "question", detail: "Which date format?" },
        },
        items,
      });
      if (method === "text") {
        const box = page.getByRole("textbox", { name: "Your answer" });
        await box.fill("ISO, with the time zone");
        await box.press("Enter");
        await expect.poll(() => answers).toEqual([{ answer: "ISO, with the time zone" }]);
      } else {
        await page
          .getByTestId("request-card")
          .getByRole("button", { name: /ISO 8601/ })
          .click();
        await expect.poll(() => answers).toEqual([{ answer: "ISO 8601" }]);
      }
      await expect(page.getByTestId("request-card").getByRole("button").first()).toBeDisabled();
    });
  }
});

test("a question the agent stopped waiting for says so, and Stop stays offered", async ({
  page,
}) => {
  const item = itemFactory(Date.now());
  await openTask(page, {
    task: {
      status: "needs_you",
      attention: { kind: "question", detail: "Keep the old endpoint?" },
    },
    items: [
      item("user_message", { text: "Move the API to v2.", queued: false }),
      item("question", {
        requestId: "req-old",
        text: "Keep the old endpoint?",
        options: ["Yes", "No"],
        status: "pending",
        answer: null,
        agentWaiting: false,
      }),
    ],
  });
  const card = page.getByTestId("request-card");
  await expect(card).toContainText("Keep the old endpoint?");
  await expect(card).toContainText(QUESTION_NOT_WAITING_NOTE);
  // The task still waits on the question, so its menu still offers Stop.
  await header(page).getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Stop the agent" })).toBeVisible();
});

test.describe("task page: states", () => {
  test("loading shows the shape of the chat", async ({ page }) => {
    await openTask(page, { items: sampleTranscript(Date.now()), itemsDelayMs: 1_500 });
    await expect(page.getByRole("status", { name: "Loading the conversation" })).toBeVisible();
    await expect(chat(page)).toBeVisible();
  });

  test("a task watch keeps items arriving during its only initial read", async ({ page }) => {
    // The subscribed task receives its first session's items while the HTTP snapshot
    // is still in flight. No second read is needed to discover that session.
    const prompt = itemFactory(Date.now())("user_message", {
      text: "The first message, written once the turn began.",
      queued: false,
    });
    let reads = 0;
    let firstRead: () => void = () => {};
    const firstAsked = new Promise<void>((resolve) => {
      firstRead = resolve;
    });
    let releaseFirst: () => void = () => {};
    const firstReleased = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let socket: WebSocketRoute | null = null;
    await page.routeWebSocket("**/ws", (ws) => {
      socket = ws;
      ws.onMessage((message) => {
        const frame = clientFrameSchema.parse(JSON.parse(String(message)));
        if (frame.t === "auth") ws.send(JSON.stringify({ t: "ready" }));
        if (frame.t === "watch.task") ws.send(JSON.stringify({ ...frame, t: "task.watched" }));
      });
    });
    const task = baseTask({ status: "working", activity: "Preparing workspace", checks: null });
    await openTask(page, {
      task,
      serveItems: async (route) => {
        reads += 1;
        if (reads === 1) {
          firstRead();
          await firstReleased;
          return route.fulfill({ json: { items: [], hasMore: false } });
        }
        return route.fulfill({ json: { items: [prompt], hasMore: false } });
      },
    });
    await firstAsked;
    const started = { ...task, activity: null, updatedAt: task.updatedAt + 1_000 };
    (socket as WebSocketRoute | null)?.send(JSON.stringify({ t: "task.updated", task: started }));
    (socket as WebSocketRoute | null)?.send(
      JSON.stringify({
        t: "task.event",
        taskId: task.id,
        event: { t: "item.upsert", item: prompt },
      }),
    );
    releaseFirst();
    await expect(
      chat(page).getByText("The first message, written once the turn began."),
    ).toBeVisible();
    await expect(chat(page).getByText("Waiting for the task to start")).toHaveCount(0);
    expect(reads).toBe(1);
  });

  test("before the first run: the prompt and Start", async ({ page }) => {
    let started = false;
    await page.route(`**/api/tasks/${TASK_ID}/start`, async (route) => {
      started = true;
      await route.fulfill({ status: 202, json: {} });
    });
    await openTask(page, {
      task: { status: "todo", checks: null, branch: null, worktreePath: null, usage: null },
    });
    await expect(page.getByTestId("first-prompt")).toContainText("Start sends this to Ada.");
    await expect(page.getByPlaceholder("Write a message to save for later")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send message" })).toHaveCount(0);
    await expect(page.getByText("Start the task to send messages")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save for later", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Attach files" })).toBeDisabled();
    await header(page).getByRole("button", { name: "Start", exact: true }).click();
    await expect.poll(() => started).toBe(true);
  });

  test("the header lists a shared agent and engine name once", async ({ page }) => {
    await openTask(page, { engine: { label: "Ada" } });
    const launch = header(page).getByRole("button", { name: "Launch settings" });
    await expect(
      launch.getByText("Ada · Asks first · sonnet · default", { exact: true }),
    ).toBeVisible();
    await expect(launch).not.toContainText("Ada · Ada");
  });

  test("a session that failed to start shows the engine's message and the fix", async ({
    page,
  }) => {
    await openTask(page, {
      task: {
        status: "needs_you",
        attention: { kind: "failed", detail: "Could not start claude-code-acp: spawn ENOENT" },
        checks: null,
      },
      engine: {
        status: {
          installed: false,
          version: null,
          problem: "`claude` is not on PATH.",
          loggedIn: null,
          notice: null,
          checkedAt: Date.now(),
        },
      },
    });
    const failed = page.getByTestId("start-failed");
    await expect(failed).toContainText("The task could not start");
    await expect(failed).toContainText("spawn ENOENT");
    await expect(failed).toContainText("Run claude once in a terminal to sign in.");
    await expect(header(page).getByRole("button", { name: "Continue", exact: true })).toBeVisible();
  });

  test("a signed-out engine says so above the composer", async ({ page }) => {
    await openTask(page, {
      items: sampleTranscript(Date.now()),
      engine: {
        status: {
          installed: true,
          version: "2.1.0",
          problem: null,
          loggedIn: false,
          notice: "Not signed in. Run `claude /login` in a terminal.",
          checkedAt: Date.now(),
        },
      },
    });
    const banner = page.getByTestId("engine-problem");
    await expect(banner).toContainText("Claude Code needs attention");
    await expect(banner).toContainText("Not signed in. Run claude /login in a terminal.");
  });

  test("checks that could not run are their own state", async ({ page }) => {
    await openTask(page, {
      task: {
        status: "needs_you",
        attention: { kind: "failed", detail: "Checks could not run: bun: command not found" },
        checks: null,
      },
      items: [
        ...sampleTranscript(Date.now()).slice(0, 3),
        itemFactory(
          Date.now(),
          1_000,
          500,
        )("notice", {
          level: "error",
          text: "The check command could not run: bun: command not found",
        }),
      ],
    });
    await page.keyboard.press("d");
    const inspector = page.getByTestId("inspector");
    await inspector.getByRole("tab", { name: "Checks" }).click();
    await expect(inspector.getByTestId("checks-could-not-run")).toContainText(
      "bun: command not found",
    );
    await expect(chat(page).getByText(/Check could not run/)).toBeVisible();
  });

  test("an archived task is read-only and says so", async ({ page }) => {
    await openTask(page, {
      task: { archivedAt: Date.now() - 60_000 },
      items: sampleTranscript(Date.now()),
    });
    await expect(header(page).getByText("Archived")).toBeVisible();
    await expect(chat(page).getByText("Not sent")).toBeVisible();
    await expect(chat(page).getByRole("button", { name: "Create 2 items" })).toHaveCount(0);
    await expect(page.getByText("This task is archived. Its chat is read-only.")).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Message" })).toHaveCount(0);
    await expect(header(page).getByRole("button", { name: "Mark done", exact: true })).toHaveCount(
      0,
    );
  });

  test("not found", async ({ page }) => {
    await openTask(page);
    await page.goto("/tasks/tsk999999998");
    await expect(page.getByRole("heading", { name: "Task not found" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Go to the board" })).toBeVisible();
  });
});

test.describe("task page: actions", () => {
  test("delete asks again when work would be lost", async ({ page }) => {
    const calls: string[] = [];
    await page.route(`**/api/tasks/${TASK_ID}?force=true`, async (route) => {
      calls.push(route.request().url());
      await route.fulfill({ status: 204 });
    });
    await page.route(`**/api/tasks/${TASK_ID}`, async (route) => {
      if (route.request().method() !== "DELETE") return route.fallback();
      calls.push(route.request().url());
      await route.fulfill({
        status: 409,
        json: {
          error: "Deleting would lose work.",
          unmergedCommits: [
            { sha: "a1b2c3d4e5f6", subject: "Page the audit list" },
            { sha: "b2c3d4e5f6a1", subject: "Test the pages" },
          ],
          uncommittedFiles: ["src/audit/notes.md"],
        },
      });
    });
    await openTask(page, { items: sampleTranscript(Date.now()) });
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(dialog.getByRole("heading", { name: "Deleting would lose work" })).toBeVisible();
    await expect(dialog).toContainText(
      "2 commits not on any other branch and 1 file not committed",
    );
    await expect(dialog).toContainText("Page the audit list");
    await dialog.getByRole("button", { name: "Delete anyway" }).click();
    await expect(page).toHaveURL("/board");
    expect(calls.some((url) => url.endsWith("force=true"))).toBe(true);
  });

  test("the title is renamed in place", async ({ page }) => {
    let patch: unknown = null;
    await page.route(`**/api/tasks/${TASK_ID}`, async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      patch = route.request().postDataJSON();
      await route.fulfill({ json: baseTask({ title: "Page the audit log" }) });
    });
    await openTask(page);
    await header(page)
      .getByRole("button", { name: /Add pagination to the audit log/ })
      .click();
    const field = page.getByRole("textbox", { name: "Task title" });
    await field.fill("Page the audit log");
    await field.press("Enter");
    await expect.poll(() => patch).toEqual({ title: "Page the audit log" });
  });

  test("page actions are in the palette", async ({ page }) => {
    await openTask(page, { items: sampleTranscript(Date.now()) });
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog");
    await expect(palette.getByRole("option", { name: /Mark the task done/ })).toBeVisible();
    await expect(
      palette.getByRole("option", { name: /Show task details|Hide task details/ }),
    ).toBeVisible();
    await expect(palette.getByRole("option", { name: /Delete the task/ })).toBeVisible();
  });
});

test.describe("task page: long chats", () => {
  test("pins to the bottom, offers the jump when scrolled up, pages older items", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTask(page, { items: longTranscript(Date.now(), 400) });
    const log = chat(page);
    await expect(log.getByText("Step 99: tidy module 99.")).toBeVisible();
    await log
      .getByRole("button", { name: /read 1 file · edited 1 file/i })
      .last()
      .click();
    const openedTool = log.getByRole("button", { name: "Done: Read src/module-99.ts" });
    await expect(openedTool).toBeVisible();
    const openedWork = log.getByRole("button", { name: /read 1 file · edited 1 file/i }).last();
    await openedWork.focus();
    await pressTab(page);
    await pressTab(page, true);
    await expect(openedWork).toBeFocused();
    const focusRoom = await openedWork.evaluate((button) => {
      const style = getComputedStyle(button);
      const outline =
        Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
      const bounds = button.getBoundingClientRect();
      for (let parent = button.parentElement; parent; parent = parent.parentElement) {
        if (!/paint|content|strict/.test(getComputedStyle(parent).contain)) continue;
        const clip = parent.getBoundingClientRect();
        return Math.min(bounds.left - clip.left, clip.right - bounds.right) - outline;
      }
      return Number.POSITIVE_INFINITY;
    });
    expect(
      focusRoom,
      "the keyboard focus ring must fit inside the paint boundary",
    ).toBeGreaterThanOrEqual(0);
    // At the bottom on open.
    await expect
      .poll(() => log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
      .toBeLessThan(80);
    await expect(page.getByRole("button", { name: "Jump to latest" })).toHaveCount(0);

    await log.hover();
    await page.mouse.wheel(0, -1500);
    await page.getByRole("button", { name: "Jump to latest" }).click();
    await expect
      .poll(() => log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
      .toBeLessThan(80);

    // A page loaded above keeps what is on screen in place, even if one loaded on its own.
    const anchor = log.getByText("Step 80: tidy module 80.");
    await anchor.scrollIntoViewIfNeeded();
    await expect(log).not.toHaveAttribute("aria-busy", "true");
    await page.waitForTimeout(300);
    const bubbles = log.locator("[data-item-kind=user_message]");
    const shown = await bubbles.count();
    const topBefore = (await anchor.boundingBox())?.y ?? 0;
    // A DOM click: Playwright's own would first scroll the button into view.
    await log.getByRole("button", { name: "Load earlier messages" }).evaluate((b) => {
      if (b instanceof HTMLButtonElement) b.click();
    });
    await expect.poll(() => bubbles.count()).toBeGreaterThan(shown);
    await expect
      .poll(async () => Math.abs(((await anchor.boundingBox())?.y ?? 0) - topBefore))
      .toBeLessThan(2);
    // Prepending must preserve mounted controls, including details opened in an older page.
    await expect(openedTool).toHaveCount(1);

    // Scrolling to the top loads the pages before, keeping the view where it was.
    // (Back over the middle of the chat: the pill under the pointer would take the wheel.)
    await log.hover();
    for (let i = 0; i < 30 && (await log.getByText("Step 0: tidy module 0.").count()) === 0; i++) {
      await page.mouse.wheel(0, -4000);
      await page.waitForTimeout(150);
    }
    await expect(log.getByText("Step 0: tidy module 0.")).toBeVisible();
    await expect(log.getByRole("button", { name: /earlier messages/ })).toHaveCount(0);
  });
});

test.describe("task page: long words", () => {
  const word = (c: string) => c.repeat(300);
  const hostile = (): Item[] => {
    const item = itemFactory(Date.now());
    return [
      item("user_message", { text: `Look at ${word("u")}`, queued: false }),
      item("agent_thought", { text: word("t") }),
      item("tool_call", {
        toolCallId: "call-long",
        title: `Read src/${word("p")}.ts`,
        toolKind: "execute",
        status: "failed",
        input: { command: `cat ${word("i")}` },
        content: [{ type: "content", content: { type: "text", text: word("o") } }],
        locations: [{ path: `src/${word("l")}.ts` }],
      }),
      item("plan", {
        entries: [
          { content: word("s"), status: "in_progress" },
          { content: "short step", status: "pending" },
        ],
      }),
      item("agent_message", {
        text: `${word("a")} and https://example.com/${word("h")} and \`${word("c")}\``,
      }),
      item("notice", { level: "warning", text: word("w") }),
      item("notice", { level: "error", text: word("e") }),
      item("notice", { level: "info", text: word("n") }),
      item("room_digest", { roomId: "rom000000001", messageIds: [1] }),
      item("proposal", {
        revision: 0,
        proposalId: "prp000000009",
        summary: word("y"),
        items: [
          {
            op: "create_task",
            ref: "t1",
            project: "prj000000001",
            prompt: word("z"),
            start: false,
          },
        ],
        status: "pending",
        results: null,
      }),
      item("question", {
        requestId: "req-long",
        text: word("q"),
        options: [word("f"), "Blue"],
        status: "pending",
        answer: null,
        agentWaiting: true,
      }),
    ];
  };

  for (const width of [390, 1440]) {
    test(`300-character tokens never scroll sideways at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openTask(page, {
        task: { status: "needs_you", attention: { kind: "question", detail: "?" } },
        items: hostile(),
      });
      const log = chat(page);
      const closed = log.locator("button[aria-expanded=false]");
      for (let i = 0; i < 20 && (await closed.count()) > 0; i++) await closed.first().click();
      await page.getByTestId("plan-dock").getByRole("button").first().click();
      const overflow = await page.evaluate(() => {
        const wide = (el: Element | null) => (el ? el.scrollWidth - el.clientWidth : 0);
        return {
          page: wide(document.documentElement),
          chat: wide(document.querySelector('[aria-label="Conversation"]')),
          card: wide(document.querySelector("[data-testid=request-card]")),
          dock: wide(document.querySelector("[data-testid=plan-dock]")),
        };
      });
      expect(overflow).toEqual({ page: 0, chat: 0, card: 0, dock: 0 });
    });
  }
});

test("the task page's code loads when a task opens, with the app around it shown first", async ({
  page,
}) => {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chunks: string[] = [];
  await page.route(/\/assets\/TaskPage-[^/]+\.js$/, async (route) => {
    chunks.push(route.request().url());
    await held;
    await route.continue();
  });
  const opened = openTask(page, { items: sampleTranscript(Date.now()) });
  await expect.poll(() => chunks.length).toBe(1);
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  release();
  await opened;
  await expect(chat(page)).toBeVisible();
});

test("each tab keeps its own draft across a reload", async ({ page, context }) => {
  await openTask(page, { items: sampleTranscript(Date.now()) });
  const other = await context.newPage();
  await openTask(other, { items: sampleTranscript(Date.now()) });
  const box = (p: Page) => p.getByRole("combobox", { name: "Message" });
  await box(page).fill("draft from tab A");
  await box(other).fill("x");
  await page.reload();
  await expect(box(page)).toHaveValue("draft from tab A");
  const third = await context.newPage();
  await openTask(third, { items: sampleTranscript(Date.now()) });
  await expect(box(third)).toHaveValue("x");
});
