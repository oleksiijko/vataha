import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { PullRequest, State, Task, TaskGit } from "../src/shared/contracts";
import { shoot } from "./crew";
import { openApp, SAMPLE } from "./support";
import { baseTask, openTask, TASK_ID } from "./task-fixtures";

/*
 * The Git section, the pull request dialog, the board's git chips and Settings → GitHub with
 * injected state and answers. The same flows against the real core and the fake GitHub are
 * in git.core.spec.ts.
 */

const GITHUB = { host: "github.com", provider: "github" } as const;
const git = (patch: Partial<TaskGit> = {}): TaskGit => ({
  state: "committed",
  uncommitted: 0,
  unpushed: 2,
  behind: 0,
  pushed: false,
  remote: GITHUB,
  ...patch,
});
const pullRequest = (number: number, state: PullRequest["state"]): PullRequest => ({
  provider: "github",
  number,
  url: `https://github.com/acme/web/pull/${number}`,
  repo: "acme/web",
  base: "main",
  title: "Add pagination to the audit log",
  state,
});

const section = (page: Page) => page.getByTestId("git-section");
const gitButton = (page: Page, action: string) =>
  section(page).locator(`[data-git-action=${action}]`);

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

/** openTask in a fresh document: going to the same path again would only change its hash. */
async function reopenTask(page: Page, setup: Parameters<typeof openTask>[1]): Promise<Task> {
  await page.goto("about:blank");
  return openTask(page, setup);
}

test("the board's git chips say each state in words", async ({ page }) => {
  const state: State = structuredClone(SAMPLE);
  const set = (title: string, patch: Partial<Task>) => {
    const task = state.tasks.find((t) => t.title === title);
    if (!task) throw new Error(`no sample task "${title}"`);
    Object.assign(task, patch);
  };
  set("Write onboarding copy", { git: git({ unpushed: 1 }) });
  set("Upgrade the test runner", {
    git: git({ state: "pr_open", unpushed: 0, pushed: true }),
    pullRequest: pullRequest(42, "open"),
  });
  set("Remove the old feature flags", {
    git: git({ state: "pr_merged", unpushed: 0, pushed: true }),
    pullRequest: pullRequest(39, "merged"),
  });
  set("Rename the billing module", { git: git({ state: "pushed", unpushed: 0, pushed: true }) });
  set("Fix flaky checkout test", { git: git({ state: "diverged", behind: 1 }) });
  await openApp(page, "/board", { state });

  const expected: [string, string, string][] = [
    ["Write onboarding copy", "Committed", "Committed; 1 commit not pushed"],
    ["Upgrade the test runner", "PR #42", "Pull request #42 is open"],
    ["Rename the billing module", "Pushed", "Pushed to GitHub"],
    [
      "Fix flaky checkout test",
      "Diverged",
      "Diverged: the branch on GitHub has commits this branch lacks",
    ],
  ];
  for (const [title, label, words] of expected) {
    const chip = page.getByTestId("task-card").filter({ hasText: title }).getByTestId("git-chip");
    await expect(chip.locator("[aria-hidden]").last()).toHaveText(label);
    await chip.hover();
    await expect(page.getByRole("tooltip")).toHaveText(words);
    // A screen reader hears the words as part of the card.
    await expect(page.getByRole("link", { name: new RegExp(words) })).toBeVisible();
    // Off the card the way a mouse goes (a jump skips Radix's leave), so the next tooltip
    // is the next chip's, not this one leaving.
    await page.mouse.move(700, 880, { steps: 5 });
    await expect(page.getByRole("tooltip")).toHaveCount(0);
  }
  // A card with nothing to say about git has no chip.
  await expect(
    page
      .getByTestId("task-card")
      .filter({ hasText: "Draft the Q3 roadmap" })
      .getByTestId("git-chip"),
  ).toHaveCount(0);
  await shoot(page, "git-board-chips");
});

test("each state of the Git section offers what moves it on", async ({ page }) => {
  await openTask(page, {
    task: { git: git({ state: "uncommitted", uncommitted: 2, unpushed: 0 }) },
  });
  await expect(section(page).getByTestId("git-status")).toHaveText("Uncommitted changes (2 files)");
  await expect(section(page).locator("[data-git-action]")).toHaveText(["Commit"]);
  await shoot(page, "git-section-uncommitted");

  await reopenTask(page, {
    task: {
      git: git({ state: "pushed", unpushed: 0, pushed: true, remote: null }),
    },
  });
  await expect(section(page).getByTestId("git-status")).toHaveText("Pushed");
  await expect(section(page).locator("[data-git-action]")).toHaveCount(0);
  await expect(section(page)).toContainText("The repository has no origin remote to push to.");

  // Not read yet: the section says so and offers reading it.
  await reopenTask(page, { task: { git: null } });
  await expect(section(page).getByTestId("git-status")).toHaveText("Not read yet");
  await expect(section(page).getByRole("button", { name: "Read git again" })).toBeVisible();

  // No branch of its own: no Git section at all.
  await reopenTask(page, { task: { branch: null, worktreePath: null, isolation: "none" } });
  await expect(page.getByTestId("inspector").getByRole("tab", { name: "Changes" })).toBeVisible();
  await expect(section(page)).toHaveCount(0);
});

test("Push from the keyboard keeps focus in the Git section", async ({ page }) => {
  const task = await openTask(page, { task: { git: git({ unpushed: 1 }) } });
  await page.route(`**/api/tasks/${TASK_ID}/push`, (route) =>
    route.fulfill({
      json: {
        ...task,
        revision: task.revision + 1,
        updatedAt: task.updatedAt + 1,
        git: git({ state: "pushed", unpushed: 0, pushed: true }),
      },
    }),
  );
  await gitButton(page, "push").focus();
  await page.keyboard.press("Enter");
  await expect(section(page).getByTestId("git-status")).toHaveText("Pushed");
  await expect(gitButton(page, "push")).toHaveCount(0);
  await expect(section(page).locator("[data-focus-row]")).toBeFocused();
  await expect(section(page).getByRole("status").last()).toHaveText("Pushed.");
});

test("a refusal shows the core's sentence, its commands as code to copy", async ({ page }) => {
  await openTask(page, { task: { git: git({ unpushed: 1 }) } });
  const sentence =
    "This repository has no remote named origin. Add one with `git remote add origin <url>`, then try again.";
  await page.route(`**/api/tasks/${TASK_ID}/push`, (route) =>
    route.fulfill({ status: 409, json: { error: sentence } }),
  );
  await gitButton(page, "push").click();
  const error = page.getByTestId("git-error");
  await expect(error).toContainText("Could not push");
  await expect(error).toContainText("This repository has no remote named origin.");
  await expect(error.locator("code")).toHaveText("git remote add origin <url>");
  await expect(
    error.getByRole("button", { name: "Copy “git remote add origin <url>”" }),
  ).toBeVisible();
});

/** Serves the dialog's three answers; the push waits for `pushGate`, which the test opens. */
async function servePullRequest(
  page: Page,
  task: Task,
  pushGate: Promise<void> = Promise.resolve(),
) {
  await page.route(`**/api/tasks/${TASK_ID}/pull-request/draft`, (route) =>
    route.fulfill({ json: { title: task.title, body: task.prompt, base: "main" } }),
  );
  await page.route(`**/api/tasks/${TASK_ID}/push`, async (route) => {
    await pushGate;
    await route.fulfill({
      json: {
        ...task,
        revision: task.revision + 1,
        updatedAt: task.updatedAt + 1,
        git: git({ state: "pushed", unpushed: 0, pushed: true }),
      },
    });
  });
  await page.route(`**/api/tasks/${TASK_ID}/pull-request`, (route) =>
    route.fulfill({
      status: 201,
      json: {
        ...task,
        revision: task.revision + 2,
        updatedAt: task.updatedAt + 2,
        git: git({ state: "pr_open", unpushed: 0, pushed: true }),
        pullRequest: pullRequest(7, "open"),
      },
    }),
  );
}

/** A promise and the function that settles it: a held answer the test lets go. */
function gate(): { held: Promise<void>; release: () => void } {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

/** Opens the task page at the current width with the inspector showing, then the dialog. */
async function openDialog(page: Page, pushGate?: Promise<void>): Promise<void> {
  const task = await reopenTask(page, { task: { git: git({ unpushed: 1 }) } });
  await servePullRequest(page, task, pushGate);
  if (!(await section(page).isVisible())) await page.keyboard.press("d");
  await gitButton(page, "pullRequest").click();
  await expect(page.getByTestId("pull-request-dialog").getByLabel("Title")).toHaveValue(task.title);
}

/**
 * Light and dark at 1440 and 390, as `shoot` takes them, but with the page brought into its
 * state at each width: the inspector is a sheet below 1280 px, opened after the dialog.
 */
async function shootAtEachWidth(page: Page, name: string, show: () => Promise<void>) {
  const dir = process.env.VATAHA_SHOTS_DIR;
  if (!dir) return;
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await show();
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.waitForTimeout(200);
      await page.screenshot({
        path: join(dir, `${name}-${width}-${colorScheme}.png`),
        fullPage: width === 390,
      });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: null, reducedMotion: null });
}

test("the pull request dialog pushes, opens the pull request, and links to it", async ({
  page,
}) => {
  const push = gate();
  await openDialog(page, push.held);
  const dialog = page.getByTestId("pull-request-dialog");
  await expect(dialog.getByLabel("Merge into")).toHaveValue("main");
  await expect(dialog.getByLabel("Title")).toBeFocused();

  // An empty title or base stays in the dialog, under its field.
  await dialog.getByLabel("Merge into").fill("");
  await dialog.getByLabel("Merge into").press("Enter");
  await expect(dialog.getByText("Name a branch on GitHub, such as main.")).toBeVisible();
  await expect(dialog.getByLabel("Merge into")).toBeFocused();
  await dialog.getByLabel("Merge into").fill("main");

  await dialog.getByRole("button", { name: "Open pull request" }).click();
  await expect(dialog.locator("[data-step=push]")).toHaveAttribute("data-state", "running");
  await expect(dialog.getByRole("status")).toHaveText("Push the branch…");
  // Running: Escape does not close it.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("[data-step=push]")).toHaveAttribute("data-state", "running");
  push.release();

  await expect(dialog.getByTestId("pull-request-opened")).toBeVisible();
  await expect(dialog.locator("[data-step=push]")).toHaveAttribute("data-state", "done");
  await expect(dialog.locator("[data-step=open]")).toHaveAttribute("data-state", "done");
  const view = dialog.getByRole("link", { name: "View on GitHub" });
  await expect(view).toHaveAttribute("href", "https://github.com/acme/web/pull/7");
  await expect(view).toHaveAttribute("target", "_blank");
  await expect(view).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(section(page).getByTestId("git-status")).toHaveText("PR #7 open");
  await expect(section(page).locator("[data-focus-row]")).toBeFocused();

  await shootAtEachWidth(page, "git-pull-request-dialog", () => openDialog(page));
  await shootAtEachWidth(page, "git-pull-request-opened", async () => {
    await openDialog(page);
    await page.getByRole("button", { name: "Open pull request" }).last().click();
    await expect(page.getByTestId("pull-request-opened")).toBeVisible();
  });
});

test("a draft refused for want of a token says how to sign in", async ({ page }) => {
  await openTask(page, { task: { git: git({ unpushed: 1 }) } });
  await page.route(`**/api/tasks/${TASK_ID}/pull-request/draft`, (route) =>
    route.fulfill({
      status: 409,
      json: {
        error: "No GitHub token. Sign in with `gh auth login`, or save a token in Settings.",
      },
    }),
  );
  await gitButton(page, "pullRequest").click();
  const dialog = page.getByTestId("pull-request-dialog");
  await expect(dialog.getByRole("alert")).toContainText("The pull request could not be prepared");
  await expect(dialog.getByRole("alert").locator("code")).toHaveText("gh auth login");
  // Focus goes to the next step, not the close button it sat on while the draft loaded.
  await expect(dialog.getByRole("button", { name: "Try again" })).toBeFocused();
  await dialog.getByRole("link", { name: "GitHub settings" }).click();
  await expect(page).toHaveURL(/\/settings\?section=github$/);
  await expect(page.getByRole("heading", { name: "GitHub" })).toBeVisible();

  // The draft route stays refused for each reopen.
  await shootAtEachWidth(page, "git-pull-request-no-token", async () => {
    await reopenTask(page, { task: { git: git({ unpushed: 1 }) } });
    if (!(await section(page).isVisible())) await page.keyboard.press("d");
    await gitButton(page, "pullRequest").click();
    await expect(dialog.getByRole("button", { name: "Try again" })).toBeFocused();
  });
});

test("Settings → GitHub: a failed read is retried; gh's sign-in comes first", async ({ page }) => {
  // Fails until Try again: a failed read is refetched on window focus too.
  let failing = true;
  await page.route("**/api/github", (route) =>
    failing
      ? route.fulfill({ status: 500, body: "boom" })
      : route.fulfill({ json: { source: "gh", saved: true, ghInstalled: true } }),
  );
  await openApp(page, "/settings?section=github");
  await expect(page.getByText("GitHub sign-in could not be read")).toBeVisible();
  failing = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("github-source")).toHaveText("Using gh's sign-in");
  await expect(page.getByText("A token is saved; gh's sign-in is used before it.")).toBeVisible();

  // Forget asks first; the field gets focus back once the button is gone.
  await page.route("**/api/github/token", (route) => route.fulfill({ status: 204 }));
  await page.unroute("**/api/github");
  await page.route("**/api/github", (route) =>
    route.fulfill({ json: { source: "gh", saved: false, ghInstalled: true } }),
  );
  await page.getByRole("button", { name: "Forget" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Forget the saved token?" });
  await confirm.getByRole("button", { name: "Forget token" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Forget" })).toHaveCount(0);
  await expect(page.getByLabel("Token", { exact: true })).toBeFocused();
  await shoot(page, "git-settings-github-gh");
});

test("the hover card says where git stands", async ({ page }) => {
  const state: State = structuredClone(SAMPLE);
  state.tasks.push(baseTask({ title: "Page the audit log", git: git({ unpushed: 3 }) }));
  await openApp(page, "/board", { state });
  await page.getByTestId("task-card").filter({ hasText: "Page the audit log" }).hover();
  await expect(page.getByText("Committed (3 not pushed)")).toBeVisible();
});

/** Live frames through the real socket, plus a way to send the page one more. */
async function liveFrames(page: Page) {
  const box: { send?: (frame: unknown) => void; drop?: () => void } = {};
  await page.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => ws.send(message));
    ws.onMessage((message) => server.send(message));
    box.send = (frame) => ws.send(JSON.stringify(frame));
    box.drop = () => ws.close({ code: 4000, reason: "drop" });
  });
  return box;
}

test.describe("refusals and late changes", () => {
  test("a push git refused (502) shows git's reason and its command", async ({ page }) => {
    await openTask(page, { task: { git: git({ unpushed: 1 }) } });
    const sentence =
      "git push failed:\n ! [rejected] vataha/add-pagination-tsk000 (fetch first)\n\norigin's branch has commits this one lacks. Bring them in with `git pull --rebase`, then push again.";
    await page.route(`**/api/tasks/${TASK_ID}/push`, (route) =>
      route.fulfill({ status: 502, json: { error: sentence } }),
    );
    await gitButton(page, "push").click();
    const error = page.getByTestId("git-error");
    await expect(error).toContainText("Could not push");
    await expect(error).toContainText("[rejected] vataha/add-pagination-tsk000 (fetch first)");
    await expect(error.locator("code")).toHaveText("git pull --rebase");
    await shoot(page, "git-section-push-refused");
  });

  test("GitHub refusing the token (502) says so, how to sign in, and links to settings", async ({
    page,
  }) => {
    const task = await openTask(page, {
      task: { git: git({ state: "pushed", unpushed: 0, pushed: true }) },
    });
    await servePullRequest(page, task);
    await page.route(`**/api/tasks/${TASK_ID}/pull-request`, (route) =>
      route.fulfill({
        status: 502,
        json: {
          error:
            "GitHub did not accept the token. Sign in again with `gh auth login`, or save a new token in Settings.",
        },
      }),
    );
    await gitButton(page, "pullRequest").click();
    const dialog = page.getByTestId("pull-request-dialog");
    await dialog.getByRole("button", { name: "Open pull request" }).click();
    const alert = dialog.getByRole("alert");
    await expect(alert).toContainText("GitHub did not accept the token.");
    await expect(alert.locator("code")).toHaveText("gh auth login");
    await expect(dialog.getByRole("link", { name: "GitHub settings" })).toBeVisible();
    await expect(dialog.locator("[data-step=push]")).toHaveAttribute("data-state", "skipped");
    await expect(dialog.locator("[data-step=open]")).toHaveAttribute("data-state", "failed");
    await shootAtEachWidth(page, "git-pull-request-github-refused", async () => {
      await reopenTask(page, {
        task: { git: git({ state: "pushed", unpushed: 0, pushed: true }) },
      });
      if (!(await section(page).isVisible())) await page.keyboard.press("d");
      await gitButton(page, "pullRequest").click();
      await dialog.getByRole("button", { name: "Open pull request" }).click();
      await expect(dialog.getByRole("link", { name: "GitHub settings" })).toBeVisible();
    });
  });

  test("a push refusal stays with the push step, whatever the branch is called", async ({
    page,
  }) => {
    const branch = "vataha/fix-base-url-tsk000";
    const command = `git push --force-with-lease origin ${branch}`;
    const task = await openTask(page, { task: { branch, git: git({ unpushed: 1 }) } });
    await servePullRequest(page, task);
    await page.route(`**/api/tasks/${TASK_ID}/push`, (route) =>
      route.fulfill({
        status: 409,
        json: {
          error: `The branch on GitHub has commits this branch no longer has (its history was rewritten after a push). Vataha never force-pushes. Ask the agent to bring them back, or replace them yourself: \`${command}\`.`,
          command,
        },
      }),
    );
    await gitButton(page, "pullRequest").click();
    const dialog = page.getByTestId("pull-request-dialog");
    await dialog.getByRole("button", { name: "Open pull request" }).click();
    await expect(dialog.locator("[data-step=push]")).toHaveAttribute("data-state", "failed");
    await expect(dialog.getByRole("alert").locator("code")).toHaveText(command);
    const base = dialog.getByLabel("Merge into");
    await expect(base).not.toHaveAttribute("aria-invalid", "true");
    await expect(base).not.toBeFocused();
    await shootAtEachWidth(page, "git-pull-request-push-refused", async () => {
      await reopenTask(page, { task: { branch, git: git({ unpushed: 1 }) } });
      if (!(await section(page).isVisible())) await page.keyboard.press("d");
      await gitButton(page, "pullRequest").click();
      await dialog.getByRole("button", { name: "Open pull request" }).click();
      await expect(dialog.locator("[data-step=push]")).toHaveAttribute("data-state", "failed");
    });
  });

  test("View on GitHub is focused once; a live frame leaves focus where it is", async ({
    page,
  }) => {
    const live = await liveFrames(page);
    const task = await openTask(page, {
      task: { git: git({ state: "pushed", unpushed: 0, pushed: true }) },
    });
    const after: Task = {
      ...task,
      updatedAt: task.updatedAt + 1000,
      git: git({ state: "pr_open", unpushed: 0, pushed: true }),
      pullRequest: pullRequest(7, "open"),
    };
    await servePullRequest(page, task);
    await page.route(`**/api/tasks/${TASK_ID}/pull-request`, (route) =>
      route.fulfill({ status: 201, json: after }),
    );
    await gitButton(page, "pullRequest").click();
    const dialog = page.getByTestId("pull-request-dialog");
    await dialog.getByRole("button", { name: "Open pull request" }).click();
    await expect(dialog.getByRole("link", { name: "View on GitHub" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    const done = dialog.getByRole("button", { name: "Done" });
    await expect(done).toBeFocused();
    await expect.poll(() => live.send !== undefined).toBe(true);
    live.send?.({
      t: "task.updated",
      task: { ...after, title: "Add pagination, renamed", updatedAt: after.updatedAt + 1000 },
    });
    // The page behind the modal dialog is hidden from the accessibility tree, not the eye.
    await expect(page.locator("h1", { hasText: "Add pagination, renamed" })).toBeVisible();
    await expect(done).toBeFocused();
  });

  test("a reconnect never wipes what the user typed", async ({ page }) => {
    const live = await liveFrames(page);
    const task = await openTask(page, {
      task: { git: git({ state: "pushed", unpushed: 0, pushed: true }) },
    });
    let drafts = 0;
    await page.route(`**/api/tasks/${TASK_ID}/pull-request/draft`, (route) => {
      drafts += 1;
      return drafts === 1
        ? route.fulfill({ json: { title: task.title, body: task.prompt, base: "main" } })
        : route.fulfill({
            status: 502,
            json: { error: "GitHub answered 503. Try again in a moment." },
          });
    });
    await gitButton(page, "pullRequest").click();
    const dialog = page.getByTestId("pull-request-dialog");
    await dialog.getByLabel("Title").fill("My carefully edited title");
    await dialog.getByLabel("Description").fill("Long description the user wrote");
    await expect.poll(() => live.drop !== undefined).toBe(true);
    live.drop?.();
    // The reconnect reads the draft again, and that read fails.
    await expect.poll(() => drafts, { timeout: 15_000 }).toBeGreaterThan(1);
    await expect(dialog.getByLabel("Title")).toHaveValue("My carefully edited title");
    await expect(dialog.getByLabel("Description")).toHaveValue("Long description the user wrote");
    await expect(dialog.getByText("The pull request could not be prepared")).toHaveCount(0);
  });

  test("archived while the dialog is open: it says so and offers only Close", async ({ page }) => {
    const live = await liveFrames(page);
    const task = await openTask(page, {
      task: { git: git({ state: "pushed", unpushed: 0, pushed: true }) },
    });
    await servePullRequest(page, task);
    let opened = 0;
    await page.route(`**/api/tasks/${TASK_ID}/pull-request`, (route) => {
      opened += 1;
      return route.fulfill({ status: 409, json: { error: "The task is archived." } });
    });
    await gitButton(page, "pullRequest").click();
    const dialog = page.getByTestId("pull-request-dialog");
    await expect(dialog.getByLabel("Title")).toBeVisible();
    await expect.poll(() => live.send !== undefined).toBe(true);
    const archived = { ...task, archivedAt: Date.now(), updatedAt: task.updatedAt + 1000 };
    live.send?.({ t: "task.updated", task: archived });
    await expect(dialog.getByText("This task was archived")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Open pull request" })).toHaveCount(0);
    await expect(dialog.getByLabel("Title")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Close", exact: true }).last()).toBeVisible();
    expect(opened).toBe(0);
    await shootAtEachWidth(page, "git-pull-request-archived", async () => {
      const live2 = await liveFrames(page);
      await reopenTask(page, {
        task: { git: git({ state: "pushed", unpushed: 0, pushed: true }) },
      });
      if (!(await section(page).isVisible())) await page.keyboard.press("d");
      await gitButton(page, "pullRequest").click();
      await expect(dialog.getByLabel("Title")).toBeVisible();
      await expect.poll(() => live2.send !== undefined).toBe(true);
      live2.send?.({ t: "task.updated", task: { ...archived, updatedAt: archived.updatedAt + 1 } });
      await expect(dialog.getByText("This task was archived")).toBeVisible();
    });
  });

  test("Read git again: no branch after a read, and its GitHub note clears", async ({ page }) => {
    const task = await openTask(page, {
      task: { git: null, pullRequest: pullRequest(3, "merged") },
    });
    await expect(section(page).getByTestId("git-status")).toHaveText("Not read yet");
    let answer: "rate-limited" | "broken" = "rate-limited";
    await page.route(`**/api/tasks/${TASK_ID}/git/refresh`, (route) =>
      answer === "rate-limited"
        ? route.fulfill({
            json: {
              ...task,
              updatedAt: task.updatedAt + 1,
              github: "GitHub's rate limit was reached. Try again in about 5 min.",
            },
          })
        : route.fulfill({ status: 500, body: "boom" }),
    );
    const read = section(page).getByRole("button", { name: "Read git again" });
    await read.click();
    await expect(section(page).getByTestId("git-status")).toHaveText("No branch to read");
    await expect(section(page)).toContainText("GitHub could not be read");
    await shoot(page, "git-section-no-branch");
    answer = "broken";
    await read.click();
    await expect(page.getByTestId("git-error")).toContainText("Could not read git");
    await expect(section(page)).not.toContainText("GitHub could not be read");
  });

  test("while an action runs, Read git again says why it waits", async ({ page }) => {
    const task = await openTask(page, { task: { git: git({ unpushed: 1 }) } });
    const push = gate();
    await page.route(`**/api/tasks/${TASK_ID}/push`, async (route) => {
      await push.held;
      await route.fulfill({
        json: {
          ...task,
          revision: task.revision + 1,
          updatedAt: task.updatedAt + 1,
          git: git({ state: "pushed", unpushed: 0, pushed: true }),
        },
      });
    });
    await gitButton(page, "push").click();
    const read = section(page).getByRole("button", { name: "Read git again" });
    await expect(read).toHaveAttribute("aria-disabled", "true");
    push.release();
    await expect(section(page).getByTestId("git-status")).toHaveText("Pushed");
    await expect(read).not.toHaveAttribute("aria-disabled", "true");
  });

  test("closed, merged and archived: what each offers", async ({ page }) => {
    await openTask(page, {
      task: {
        git: git({ state: "pr_closed", unpushed: 0, pushed: true }),
        pullRequest: pullRequest(5, "closed"),
      },
    });
    await expect(section(page).getByTestId("git-status")).toHaveText("PR #5 closed");
    await expect(section(page).getByTestId("git-pull-request-link")).toContainText("#5");
    await expect(section(page).locator("[data-git-action]")).toHaveText(["Open pull request"]);
    await shoot(page, "git-section-closed");

    // Merged: Mark done is the header's; the section's is secondary.
    await reopenTask(page, {
      task: {
        git: git({ state: "pr_merged", unpushed: 0, pushed: true }),
        pullRequest: pullRequest(5, "merged"),
      },
    });
    await expect(gitButton(page, "markDone")).toHaveAttribute("data-variant", "outline");

    await reopenTask(page, {
      task: { archivedAt: Date.now(), git: git({ unpushed: 1 }) },
    });
    await expect(section(page).getByTestId("git-status")).toHaveText("Committed (1 not pushed)");
    await expect(section(page).locator("[data-git-action]")).toHaveCount(0);
    await shoot(page, "git-section-archived");
  });

  test("a double-click opens one pull request", async ({ page }) => {
    const task = await openTask(page, {
      task: { git: git({ state: "pushed", unpushed: 0, pushed: true }) },
    });
    await servePullRequest(page, task);
    const open = gate();
    let calls = 0;
    await page.route(`**/api/tasks/${TASK_ID}/pull-request`, async (route) => {
      calls += 1;
      await open.held;
      await route.fulfill({
        status: 201,
        json: {
          ...task,
          git: git({ state: "pr_open", unpushed: 0, pushed: true }),
          pullRequest: pullRequest(9, "open"),
        },
      });
    });
    await gitButton(page, "pullRequest").click();
    const dialog = page.getByTestId("pull-request-dialog");
    await dialog.getByRole("button", { name: "Open pull request" }).dblclick();
    open.release();
    await expect(dialog.getByTestId("pull-request-opened")).toBeVisible();
    expect(calls).toBe(1);
  });

  test("Settings → GitHub at 390: the token form wraps and Forget stays in the card", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route("**/api/github", (route) =>
      route.fulfill({ json: { source: "saved", saved: true, ghInstalled: false } }),
    );
    await openApp(page, "/settings?section=github");
    const forget = page.getByRole("button", { name: "Forget" });
    await expect(forget).toBeVisible();
    const card = page
      .getByTestId("github-token-form")
      .locator("xpath=ancestor::*[contains(@class,'rounded-lg')][1]");
    const [button, box] = [await forget.boundingBox(), await card.boundingBox()];
    expect(button && box && button.x + button.width <= box.x + box.width).toBe(true);
    await shoot(page, "git-settings-github-saved");
  });
});
