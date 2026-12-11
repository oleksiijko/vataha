import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import type { Agent, Project, Task } from "../src/shared/contracts";
import { core, shoot } from "./crew";
import { openApp } from "./support";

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

/** Runs git with an identity and without signing. */
const git = (dir: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=e2e",
      "-c",
      "user.email=e2e@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: dir, encoding: "utf8" },
  ).trim();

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

test("Settings → GitHub saves a token it never shows again", async ({ page }) => {
  await openApp(page, "/settings?section=github", { sample: false });
  const source = page.getByTestId("github-source");
  // This core reaches the fake GitHub, so gh's sign-in is never used.
  await expect(source).toHaveText("Not signed in");
  const field = page.getByLabel("Token", { exact: true });
  await expect(field).toHaveAttribute("type", "password");

  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Paste a token first.")).toBeVisible();
  await expect(field).toBeFocused();

  await field.fill(TOKEN);
  await field.press("Enter");
  await expect(source).toHaveText("Using a saved token");
  await expect(field).toHaveValue("");
  await expect(page.getByRole("button", { name: "Forget" })).toBeVisible();

  await page.reload();
  await expect(source).toHaveText("Using a saved token");
  await expect(page.getByLabel("Token", { exact: true })).toHaveValue("");
  await expect(
    page.getByText("When origin is a fork, the pull request opens inside the fork."),
  ).toBeVisible();
  // No route answers the token: the page holds it nowhere.
  expect(await page.content()).not.toContain(TOKEN);
  await shoot(page, "git-settings-github");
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
  // The push step ran before the refusal; it shows as done.
  await expect(dialog.locator("[data-step=push]")).toHaveAttribute("data-state", "done");

  await base.fill("main");
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(dialog.getByTestId("pull-request-opened")).toBeVisible();
  await expect(dialog.locator("[data-step=push]")).toHaveAttribute("data-state", "skipped");
  await expect(dialog.locator("[data-step=open]")).toHaveAttribute("data-state", "done");
  const view = dialog.getByRole("link", { name: "View on GitHub" });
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
