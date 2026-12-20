import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import type { SavedMessages } from "../src/shared/composer";
import type { Agent, Project, Task } from "../src/shared/contracts";
import { core, shoot } from "./crew";
import { git, openApp } from "./support";

/*
 * Commit, push and pull requests against the real core, the fake engine, and the fake GitHub
 * of the core tests (e2e/fake-github-server.ts, reached through VATAHA_GITHUB_API_URL). The
 * repository's origin is github.com/<repo> by name; pushes land in a local bare repository.
 * This group has its own core (project "core-git"), one test at a time.
 */

test.describe.configure({ mode: "serial" });

/** Unique per run, so `--repeat-each` gets a fresh repository on the same fake GitHub. */
const RUN = Date.now().toString(36).slice(-5);
const REPO = `acme/widgets-${RUN}`;
const TOKEN = "test-token-1234";

const githubUrl = () => {
  const url: unknown = test.info().project.metadata.githubUrl;
  if (typeof url !== "string") throw new Error("no fake GitHub; run through playwright.config.ts");
  return url;
};

async function control(request: APIRequestContext, path: string, data?: unknown) {
  const response = await request.fetch(`${githubUrl()}/__control/${path}`, {
    method: data === undefined ? "GET" : "POST",
    data,
  });
  expect(response.ok(), path).toBe(true);
  return response.json();
}

const folders: string[] = [];
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  folders.push(dir);
  return dir;
};

/** A repository whose origin is github.com/REPO by name; pushes go to a local bare one. */
function githubRepo(): string {
  const dir = tempDir("vataha-e2e-git-");
  const bare = tempDir("vataha-e2e-origin-");
  git(bare, "init", "--bare", "-q", "-b", "main");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "audit.ts"), "export const rows = [];\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  git(dir, "remote", "add", "origin", `https://github.com/${REPO}.git`);
  git(dir, "config", "remote.origin.pushurl", bare);
  git(dir, "push", "-q", "origin", "main");
  return dir;
}

const section = (page: Page) => page.getByTestId("git-section");
const status = (page: Page) => page.getByTestId("git-status");
const gitButton = (page: Page, action: string) =>
  section(page).locator(`[data-git-action=${action}]`);
const readAgain = (page: Page) =>
  section(page).getByRole("button", { name: "Read git again" }).click();

let agent: Agent;
let project: Project;
let task: Task;

test.beforeAll(async ({ request }) => {
  const api = core(request);
  await control(request, "repos", { name: REPO, defaultBranch: "main" });
  project = await api.call<Project>("POST", "/api/projects", {
    path: githubRepo(),
    name: `Widgets ${RUN}`,
  });
  agent = await api.agent(`Gale ${RUN}`);
});

test.afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("Git hosting saves a token it never shows again", async ({ page }) => {
  await openApp(page, "/settings?section=github", { sample: false });
  const row = page.locator('[data-focus-row="github.com"]');
  await row.getByRole("button", { name: "Connect", exact: true }).click();
  const field = page.getByLabel("Token", { exact: true });
  await expect(field).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Save connection" }).click();
  await expect(page.getByText("Paste a token first.")).toBeVisible();
  await field.fill(TOKEN);
  await field.press("Enter");
  await expect(row.getByRole("button", { name: "Replace token" })).toBeVisible();
  await page.reload();
  await row.getByRole("button", { name: "Replace token" }).click();
  await expect(field).toHaveValue("");
  expect(await page.content()).not.toContain(TOKEN);
});

test("commit, push and a pull request from the Git section", async ({ page, request }) => {
  const api = core(request);
  task = await api.call<Task>("POST", "/api/tasks", {
    projectId: project.id,
    agentId: agent.id,
    prompt: "reply: The audit log now pages.",
    title: "Add pagination to the audit log",
  });
  await api.start(task);
  task = await api.getTask(task.id);
  const worktree = task.worktreePath ?? "";
  expect(worktree).not.toBe("");

  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await expect(status(page)).toHaveText("No changes");

  // A file the agent left: uncommitted, and Commit asks the agent.
  writeFileSync(join(worktree, "pages.ts"), "export const PAGE = 50;\n");
  await readAgain(page);
  await expect(status(page)).toHaveText("Uncommitted changes (1 file)");
  await expect(gitButton(page, "commit")).toHaveText("Commit");
  const asked = Date.now();
  await gitButton(page, "commit").click();
  await expect(page.getByText("Asked the agent to commit")).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Conversation" })
      .locator("[data-item-kind=user_message]")
      .filter({ hasText: "Commit all of your changes on the current branch now" }),
  ).toBeVisible();
  await api.status(task.id, "review", asked);

  // The fake engine cannot commit; do it as the agent would.
  git(worktree, "add", ".");
  git(worktree, "commit", "-qm", "Page the audit log");
  await readAgain(page);
  await expect(status(page)).toHaveText("Committed (1 not pushed)");
  await expect(gitButton(page, "pullRequest")).toHaveText("Open pull request");
  await expect(gitButton(page, "push")).toHaveText("Push");
  await shoot(page, "git-section-committed");

  // A refusal shows the core's sentence under the buttons.
  const gitDir = git(worktree, "rev-parse", "--absolute-git-dir");
  writeFileSync(join(gitDir, "MERGE_HEAD"), `${git(worktree, "rev-parse", "HEAD")}\n`);
  await gitButton(page, "push").click();
  await expect(page.getByTestId("git-error")).toContainText(
    "A merge is in progress in the worktree. Finish it or abort it, then try again.",
  );
  rmSync(join(gitDir, "MERGE_HEAD"));

  // The card says it in a word, and in a sentence on hover.
  await page.goto("/board");
  const chip = page
    .getByTestId("task-card")
    .filter({ hasText: task.title })
    .getByTestId("git-chip");
  await expect(chip).toHaveAttribute("data-git-state", "committed");
  await chip.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Committed; 1 commit not pushed");

  // The dialog starts from the draft; a base equal to the branch is refused under the field.
  await page.goto(`/tasks/${task.id}`);
  await gitButton(page, "pullRequest").click();
  const dialog = page.getByTestId("pull-request-dialog");
  const title = dialog.getByLabel("Title");
  await expect(title).toHaveValue(task.title);
  const base = dialog.getByLabel("Merge into");
  await expect(base).toHaveValue("main");
  await expect(dialog.getByLabel("Description")).toHaveValue("reply: The audit log now pages.");

  await base.fill(task.branch ?? "");
  await dialog.getByRole("button", { name: "Open pull request" }).click();
  await expect(dialog.getByText(/cannot merge .* into itself/)).toBeVisible();
  await expect(base).toBeFocused();

  await base.fill("main");
  await dialog.getByRole("button", { name: "Open pull request" }).click();
  await expect(dialog.getByTestId("pull-request-opened")).toBeVisible();
  const view = dialog.getByRole("link", { name: "View on the Git host" });
  await expect(view).toHaveAttribute("href", `https://github.com/${REPO}/pull/1`);
  await expect(view).toBeFocused();
  await dialog.getByRole("button", { name: "Done" }).click();

  await expect(status(page)).toHaveText("PR #1 open");
  await expect(page.getByTestId("git-pull-request-link")).toHaveAttribute(
    "href",
    `https://github.com/${REPO}/pull/1`,
  );
  // Its button went with the dialog: focus stays in the Git section.
  await expect(section(page).locator("[data-focus-row]")).toBeFocused();
  const pulls = (await control(request, `pulls?repo=${REPO}`)) as {
    head: string;
    base: string;
    title: string;
  }[];
  expect(pulls).toMatchObject([{ head: task.branch, base: "main", title: task.title }]);
});

test("preview selected GitHub feedback, then send it once to the task", async ({
  page,
  request,
}) => {
  await openApp(page, `/tasks/${task.id}`, { sample: false, theme: "auto" });
  await section(page).getByRole("button", { name: "PR feedback & checks" }).click();
  const dialog = page.getByRole("dialog");
  const preview = dialog.getByRole("button", { name: /Preview message/ });
  const check = dialog.getByRole("checkbox", { name: /Include API integration tests/ });
  const line = dialog.getByRole("checkbox", { name: /Include maya · pages.ts:14/ });
  await expect(dialog.getByText("TypeScript")).toBeVisible();
  await check.focus();
  await page.keyboard.press("Space");
  await expect(check).toBeChecked();
  await dialog.getByRole("button", { name: "Refresh" }).click();
  await expect(check).toBeChecked({ checked: false });
  await check.check();
  await line.check();
  await shoot(page, "pr-feedback");
  await preview.click();
  const instruction = dialog.getByLabel(/Instructions for/);
  const note = "Check only the empty cursor case.";
  await instruction.fill(note);
  const message = dialog.locator("pre");
  await expect(message).toContainText("pages.ts:14");
  await expect(message).toContainText("API integration tests");
  await expect(message).not.toContainText(/release notes|TypeScript|Please cover empty pages/);
  await dialog.getByRole("button", { name: "Back" }).click();
  await expect(line).toBeChecked();
  await preview.click();
  await expect(instruction).toHaveValue(note);
  await shoot(page, "pr-feedback-message");
  const text = await message.textContent();
  if (!text) throw new Error("Missing feedback preview");
  const since = Date.now();
  await dialog.getByRole("button", { name: "Send to agent" }).click();
  await expect(dialog).toBeHidden();
  await core(request).status(task.id, "review", since);
  const sent = page.locator("[data-item-kind=user_message]").filter({ hasText: note });
  await expect(sent).toHaveCount(1);
  await expect(sent).toContainText(text);
});

test("recover from a failed GitHub read and save without sending", async ({ page, request }) => {
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await page.route(
    "**/pull-request/feedback",
    (route) => route.fulfill({ status: 502, json: { error: "Read failed." } }),
    { times: 1 },
  );
  const open = section(page).getByRole("button", { name: "PR feedback & checks" });
  await open.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Try again" }).click();
  await dialog.getByRole("checkbox", { name: /Include noah/ }).check();
  await dialog.getByRole("button", { name: /Preview message/ }).click();
  const text = await dialog.locator("pre").textContent();
  await dialog.getByRole("button", { name: "Save for later" }).click();
  await expect(dialog).toBeHidden();
  const saved = await core(request).call<SavedMessages>(
    "GET",
    `/api/tasks/${task.id}/saved-messages`,
  );
  expect(saved.messages.map((message) => message.text)).toEqual([text]);
  expect(text).toContain("release notes");
  await expect(
    page.locator("[data-item-kind=user_message]").filter({ hasText: "release notes" }),
  ).toHaveCount(0);
  await open.click();
  const reopened = dialog.getByRole("checkbox", { name: /Include noah/ });
  await expect(reopened).toBeVisible();
  await expect(reopened).toBeChecked({ checked: false });
  await reopened.press("Escape");
  await expect(dialog).toBeHidden();
});

test("post a reviewed reply on GitHub once, keeping the agent chat untouched", async ({ page }) => {
  await openApp(page, `/tasks/${task.id}`, { sample: false, theme: "auto" });
  await section(page).getByRole("button", { name: "PR feedback & checks" }).click();
  const feedback = page.getByRole("dialog", { name: "PR feedback & checks" });
  const reply = feedback.getByRole("button", { name: /Reply to maya/ });
  const editor = page.getByRole("dialog", { name: "Reply on GitHub" });
  const preview = page.getByRole("dialog", { name: "Preview GitHub reply" });
  const field = editor.getByRole("textbox", { name: "Your reply" });
  const review = editor.getByRole("button", { name: "Preview reply" });
  const post = preview.getByRole("button", { name: "Post on GitHub" });
  let posts = 0;
  page.on("request", (req) => {
    if (req.url().endsWith("/pull-request/reply")) posts++;
  });
  await reply.click();
  await expect(field).toBeFocused();
  await expect(review).toBeDisabled();
  const body = "Added a test for the empty page in pages.test.ts.";
  await field.fill(body);
  await shoot(page, "pr-reply");
  await review.dblclick();
  await expect(post).toBeEnabled();
  expect(posts).toBe(0);
  await expect(preview.locator("pre")).toHaveText(body);
  await preview.getByRole("button", { name: "Edit" }).click();
  await expect(field).toHaveValue(body);
  expect(posts).toBe(0);
  await review.click();
  await shoot(page, "pr-reply-preview");
  await post.dblclick();
  await expect(feedback.getByText(body, { exact: true })).toBeVisible();
  expect(posts).toBe(1);
  await feedback.getByRole("button", { name: /Reply to alex/ }).click();
  await expect(editor.getByRole("listitem")).toHaveCount(2);
  await expect(editor.getByRole("link")).toHaveAttribute(
    "href",
    `https://github.com/${REPO}/pull/1#discussion_r33`,
  );
  await field.press("Escape");
  await expect(feedback).toBeVisible();
  await feedback.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.locator("[data-item-kind=user_message]").filter({ hasText: body })).toHaveCount(
    0,
  );
  expect(posts).toBe(1);
});

test("a diverged branch shows the command instead of Push", async ({ page }) => {
  const worktree = task.worktreePath ?? "";
  // History rewritten after the push: origin's copy has a commit the branch lost.
  git(worktree, "reset", "--hard", "-q", "HEAD~1");
  writeFileSync(join(worktree, "pages.ts"), "export const PAGE = 25;\n");
  git(worktree, "add", ".");
  git(worktree, "commit", "-qm", "Page the audit log by 25");

  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await readAgain(page);
  await expect(status(page)).toHaveText("Diverged");
  const command = `git push --force-with-lease origin ${task.branch}`;
  await expect(page.getByTestId("git-diverged")).toContainText("Vataha never force-pushes");
  await expect(page.getByTestId("git-diverged")).toContainText(command);
  await expect(page.getByRole("button", { name: `Copy “${command}”` })).toBeVisible();
  await expect(section(page).locator("[data-git-action]")).toHaveCount(0);
  await shoot(page, "git-section-diverged");
});

test("a merged pull request offers Mark done", async ({ page, request }) => {
  await control(request, "state", { repo: REPO, number: 1, state: "merged" });
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await readAgain(page);
  await expect(status(page)).toHaveText("PR #1 merged");
  await expect(gitButton(page, "markDone")).toHaveText("Mark done");
  await shoot(page, "git-section-merged");
  await gitButton(page, "markDone").click();
  await expect(page.locator("header").first().getByText("Done", { exact: true })).toBeVisible();

  await page.goto("/board");
  const chip = page
    .getByTestId("task-card")
    .filter({ hasText: task.title })
    .getByTestId("git-chip");
  await expect(chip).toContainText("Pull request #1 was merged");
  await expect(chip).toHaveAttribute("data-git-state", "pr_merged");
});
