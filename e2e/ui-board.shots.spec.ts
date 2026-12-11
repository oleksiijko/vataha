import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Item, ItemOfKind, State } from "../src/shared/contracts";
import { sampleState } from "../src/web/app/preview/sample-data";
import { openApp } from "./support";

/**
 * Screenshots of the Board, Inbox and their dialogs, light and dark, at 1440 and 390 px.
 * Runs only with VATAHA_SHOTS=<folder>; nothing is asserted beyond the screen being there.
 */
const out = process.env.VATAHA_SHOTS;
test.skip(!out, "set VATAHA_SHOTS to a folder to take the screenshots");

const SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;
const THEMES = ["light", "dark"] as const;

function richState(): State {
  const state = sampleState(Date.now());
  const review = state.tasks.find((t) => t.title === "Upgrade the test runner");
  if (review)
    review.checks = { status: "failed", summary: "`bun test`: 2 tests still fail", rounds: 3 };
  const held = state.tasks.find((t) => t.attention?.kind === "room_paused");
  const room = state.rooms[0];
  if (room && held) {
    room.paused = true;
    room.pauseReason = "Paused after 12 messages.";
    room.members = [
      { roomId: room.id, taskId: held.id, handle: "api", joinedAt: 0, lastReadMessageId: 0 },
    ];
  }
  return state;
}

const item = (sessionId: string, seq: number) => ({
  id: `itm${String(seq).padStart(9, "0")}`,
  sessionId,
  turnId: null,
  seq,
  createdAt: Date.now(),
  updatedAt: Date.now(),
});

async function serveRequests(page: Page, state: State) {
  const permissionTask = state.tasks.find((t) => t.attention?.kind === "permission");
  const questionTask = state.tasks.find((t) => t.attention?.kind === "question");
  const permissionItems: Item[] = [
    {
      ...item("ses000000001", 1),
      kind: "tool_call",
      toolCallId: "call-1",
      title: "Run bun run migrate --env staging",
      toolKind: "execute",
      status: "pending",
      content: [],
      locations: [],
    },
    {
      ...item("ses000000001", 2),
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
    },
  ];
  const questionItems: Item[] = [
    {
      ...item("ses000000002", 1),
      kind: "question",
      requestId: "req-2",
      text: "ISO 8601 or the user's locale?",
      options: ["ISO 8601", "Locale"],
      status: "pending",
      answer: null,
      agentWaiting: true,
    },
  ];
  if (permissionTask) {
    await page.route(`**/api/tasks/${permissionTask.id}/items**`, (route) =>
      route.fulfill({ json: { items: permissionItems, hasMore: false } }),
    );
  }
  if (questionTask) {
    await page.route(`**/api/tasks/${questionTask.id}/items**`, (route) =>
      route.fulfill({ json: { items: questionItems, hasMore: false } }),
    );
  }
  const proposal = {
    ...item("ses000000003", 4),
    kind: "proposal",
    proposalId: "prp000000001",
    summary: "Set up the web crew",
    items: [
      { op: "create_agent", ref: "reviewer", name: "Reviewer", engineId: "claude" },
      { op: "create_task", ref: "first", project: "prj000000001", prompt: "Add a health check" },
    ],
    status: "pending",
    results: null,
  } as ItemOfKind<"proposal">;
  await page.route("**/api/setup", (route) =>
    route.fulfill({ json: { session: null, items: [proposal] } }),
  );
  await page.route("**/api/projects/*/branches", (route) =>
    route.fulfill({ json: { branches: ["main"], current: "main" } }),
  );
}

for (const theme of THEMES) {
  for (const size of SIZES) {
    const suffix = `${theme}-${size.width}`;
    test.describe(`${suffix}`, () => {
      // A phone has no hover: the cards' actions button shows there.
      if (size.width < 768) test.use({ hasTouch: true });
      const shot = async (page: Page, name: string) => {
        if (!out) return;
        mkdirSync(out, { recursive: true });
        await page.waitForTimeout(250);
        await page.screenshot({ path: join(out, `${name}-${suffix}.png`) });
      };

      test.beforeEach(async ({ page }) => {
        await page.setViewportSize(size);
        await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
      });

      test("board", async ({ page }) => {
        const state = richState();
        await serveRequests(page, state);
        await openApp(page, "/board", { state, theme });
        await expect(page.getByTestId("task-card").first()).toBeVisible();
        await shot(page, "board");

        await page.getByRole("searchbox", { name: "Filter tasks" }).fill("zzz");
        await shot(page, "board-filter-none");
        await page.getByRole("searchbox", { name: "Filter tasks" }).fill("");

        const waiting = page.getByTestId("task-card").filter({ hasText: "Approve running" });
        await waiting.focus();
        await page.keyboard.press(".");
        await shot(page, "board-menu-unavailable");
        await page.keyboard.press("Escape");
        const card = page.getByTestId("task-card").filter({ hasText: "Fix flaky checkout" });
        await card.focus();
        await page.keyboard.press("Shift+F10");
        await shot(page, "board-menu");
        await page.keyboard.press("Escape");
        await card.hover();
        await page.waitForTimeout(600);
        await shot(page, "board-hover");
      });

      test("board loading", async ({ page }) => {
        // The state never arrives: the board stays in its loading shape.
        await page.route("**/api/state", () => {});
        await openApp(page, "/board", { sample: false, theme });
        await shot(page, "board-loading");
      });

      test("board empty states", async ({ page }) => {
        const state = sampleState(Date.now());
        await openApp(page, "/board", { state: { ...state, projects: [], tasks: [] }, theme });
        await shot(page, "board-no-project");
        await page.unrouteAll();
        // A hash-only navigation would not reload the app; start from a blank page.
        await page.goto("about:blank");
        await openApp(page, "/board", { state: { ...state, agents: [], tasks: [] }, theme });
        await shot(page, "board-no-agent");
        await page.unrouteAll();
        // A hash-only navigation would not reload the app; start from a blank page.
        await page.goto("about:blank");
        await openApp(page, "/board", { state: { ...state, tasks: [] }, theme });
        await shot(page, "board-no-tasks");
      });

      test("dialogs", async ({ page }) => {
        const state = richState();
        await serveRequests(page, state);
        await openApp(page, "/board", { state, theme });
        await page.keyboard.press("n");
        const newTask = page.getByRole("dialog", { name: "New task" });
        await expect(newTask).toBeVisible();
        await shot(page, "new-task");
        await newTask.getByRole("button", { name: /Start task/ }).click();
        await shot(page, "new-task-error");
        await page.route("**/api/tasks", (route) =>
          route.request().method() === "POST"
            ? route.fulfill({
                status: 500,
                json: { error: "SqliteError: database is locked (SQLITE_BUSY) at tasks.ts:211" },
              })
            : route.fallback(),
        );
        await newTask.getByLabel("What should the agent do?").fill("Tidy the README");
        await page.keyboard.press("Enter");
        await expect(newTask.getByRole("alert")).toBeVisible();
        await newTask.getByRole("alert").getByText("Details", { exact: true }).click();
        await shot(page, "new-task-failure");
        await page.keyboard.press("Escape");

        await page.getByRole("button", { name: /^Project:/ }).click();
        await page.getByRole("menuitem", { name: "Add project" }).click();
        const add = page.getByRole("dialog", { name: "Add project" });
        await shot(page, "add-project");
        await add.getByRole("button", { name: "Add project" }).click();
        await shot(page, "add-project-error");
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await add.getByLabel("Folder").fill("/Users/you/code/my-app");
        await page.evaluate(() => navigator.clipboard.writeText("bun install\ncp ../.env ."));
        await add.getByLabel("Setup command").focus();
        await page.keyboard.press("ControlOrMeta+v");
        await shot(page, "add-project-paste");
        await page.keyboard.press("Escape");

        const review = state.tasks.find((t) => t.title === "Write onboarding copy");
        await page.route(`**/api/tasks/${review?.id}`, (route) =>
          route.request().method() === "DELETE"
            ? route.fulfill({
                status: 409,
                json: {
                  error: "Unsaved work",
                  unmergedCommits: [{ sha: "a1b2c3d4e5f6", subject: "Write the welcome screen" }],
                  uncommittedFiles: ["copy/welcome.md", "copy/tour.md"],
                },
              })
            : route.fallback(),
        );
        const card = page.getByTestId("task-card").filter({ hasText: "Write onboarding copy" });
        if (size.width === 390) await page.getByRole("radio", { name: /^Review/ }).click();
        await card.focus();
        await page.keyboard.press("Delete");
        await shot(page, "delete-confirm");
        await page
          .getByTestId("delete-task-dialog")
          .getByRole("button", { name: "Delete", exact: true })
          .click();
        await expect(page.getByRole("heading", { name: "Delete anyway?" })).toBeVisible();
        await shot(page, "delete-anyway");
      });

      test("dialogs without agent or project", async ({ page }) => {
        const state = sampleState(Date.now());
        await openApp(page, "/inbox", { state: { ...state, agents: [] }, theme });
        await page.keyboard.press("n");
        await shot(page, "new-task-no-agent");
        await page.unrouteAll();
        await page.goto("about:blank");
        await openApp(page, "/inbox", { state: { ...state, projects: [], tasks: [] }, theme });
        await page.keyboard.press("n");
        await shot(page, "new-task-no-project");
      });

      test("inbox", async ({ page }) => {
        const state = richState();
        await serveRequests(page, state);
        await openApp(page, "/inbox", { state, theme });
        await expect(page.getByText("Allow once")).toBeVisible();
        await shot(page, "inbox");
        await page.unrouteAll();
        await page.goto("about:blank");
        const calm = sampleState(Date.now());
        calm.tasks = calm.tasks.filter((t) => t.status !== "needs_you");
        await openApp(page, "/inbox", { state: calm, theme });
        await shot(page, "inbox-empty");
      });
    });
  }
}
