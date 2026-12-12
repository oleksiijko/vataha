import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, type Page, test } from "@playwright/test";
import { z } from "zod";
import {
  agentSchema,
  assemblySchema,
  itemsPageSchema,
  landingsPageSchema,
  projectSchema,
  roomMessagesPageSchema,
  taskSchema,
} from "../src/shared/contracts";
import { type FakeGitScript, fakeGitScriptSchema } from "../src/shared/fake-engine";
import { core } from "./crew";
import { git, openApp, tempDir } from "./support";

function script(path: string, value: FakeGitScript): void {
  writeFileSync(path, JSON.stringify(fakeGitScriptSchema.parse(value)));
}

async function more(page: Page, action: string): Promise<void> {
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

test("real assembly: dependencies, conflict resolution, approval, exclusion, pause, base update and local finish", async ({
  page,
  request,
}, info) => {
  test.setTimeout(120_000);
  const api = core(request);
  const repo = tempDir("assembly-repo-");
  const controls = tempDir("assembly-controls-");
  const checks = join(controls, "check-runs");
  const check = join(controls, "check.cjs");
  writeFileSync(
    check,
    `const fs = require('node:fs'); const assert = require('node:assert/strict');
const read = (path) => fs.existsSync(path) ? fs.readFileSync(path, 'utf8') : null;
const files = Object.fromEntries(['api.ts', 'screen.ts', 'api-only.txt', 'base-update.txt'].map(path => [path, read(path)]));
assert.match(files['api.ts'], /^export const route = '(base|from API|from Screen)';\\n(?:export const api = true;\\n)?$/);
if (files['api-only.txt'] !== null) {
  assert.equal(files['api-only.txt'], "Keep the API's landed work.\\n");
  assert.ok(files['api.ts'].includes('export const api = true;'));
}
if (files['screen.ts'] !== null) {
  assert.equal(files['screen.ts'], 'export const screen = true;\\n');
  assert.ok(files['api-only.txt']);
}
if (files['base-update.txt'] !== null) {
  assert.equal(files['base-update.txt'], 'New work on main.\\n');
  assert.equal(files['api.ts'], "export const route = 'from Screen';\\nexport const api = true;\\n");
  assert.ok(files['screen.ts']);
}
fs.appendFileSync(${JSON.stringify(checks)}, JSON.stringify({ cwd: process.cwd(), files }) + '\\n');`,
  );
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "E2E");
  git(repo, "config", "user.email", "e2e@example.com");
  writeFileSync(join(repo, "api.ts"), "export const route = 'base';\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "Initial code");
  const initialBase = git(repo, "rev-parse", "HEAD");
  const project = projectSchema.parse(
    await api.call("POST", "/api/projects", {
      path: repo,
      name: `Assembly ${api.unique()}`,
      checkCommand: `"${process.execPath}" "${check}"`,
    }),
  );
  const agent = agentSchema.parse(await api.agent(`Builder ${api.unique()}`));
  const source = taskSchema.parse(
    await api.call("POST", "/api/tasks", {
      projectId: project.id,
      agentId: agent.id,
      title: "Integrate the API and screen",
      prompt: "Build the feature.",
    }),
  );
  const aScript = join(controls, "api.json");
  const bScript = join(controls, "screen.json");
  const initialApi = "export const route = 'base';\nexport const api = true;\n";
  script(aScript, {
    mode: "commit",
    files: { "api.ts": initialApi, "api-only.txt": "Keep the API's landed work.\n" },
    message: "Implement API",
  });
  script(bScript, {
    mode: "commit",
    files: { "screen.ts": "export const screen = true;\n" },
    message: "Implement screen",
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openApp(page, `/tasks/${source.id}`, { sample: false });
  await more(page, "Split into parts…");
  const split = page.getByRole("dialog", { name: "Split into parts", exact: true });
  const drafts = split.getByTestId("draft-part");
  await drafts
    .nth(0)
    .getByRole("textbox", { name: /^Title/ })
    .fill("API");
  await drafts
    .nth(0)
    .getByRole("textbox", { name: "Prompt", exact: true })
    .fill(`git-script: ${aScript}`);
  await drafts
    .nth(1)
    .getByRole("textbox", { name: /^Title/ })
    .fill("Screen");
  await drafts
    .nth(1)
    .getByRole("textbox", { name: "Prompt", exact: true })
    .fill(`git-script: ${bScript}`);
  await drafts.nth(1).getByRole("checkbox", { name: "API", exact: true }).check();
  await split
    .getByRole("textbox", { name: "Contract", exact: true })
    .fill("The API owns api.ts; the Screen owns screen.ts. Preserve shared behavior.");
  await split
    .getByRole("switch", { name: "Start parts after the base checks pass", exact: true })
    .check();
  const created = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/assemblies") && response.request().method() === "POST",
  );
  await split.getByRole("button", { name: "Create integration", exact: true }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const assembly = assemblySchema.parse(await response.json());
  const [a, b] = assembly.parts;
  if (!a || !b) throw new Error("Expected two parts");
  const getAssembly = async () =>
    assemblySchema.parse(await api.call("GET", `/api/assemblies/${assembly.taskId}`));
  const landings = async () =>
    landingsPageSchema.parse(await api.call("GET", `/api/assemblies/${assembly.taskId}/landings`));
  const row = (id: string) => page.getByTestId(`part-${id}`);
  await expect(page).toHaveURL(new RegExp(`/tasks/${assembly.taskId}$`));
  expect(b.dependsOn).toEqual([a.taskId]);
  expect((await api.getTask(source.id)).archivedAt).toBeNull();

  await test.step("both parts land and the dependency starts at the verified tip", async () => {
    await expect
      .poll(async () => (await getAssembly()).parts.map((part) => part.state), { timeout: 20_000 })
      .toEqual(["landed", "landed"]);
    const log = (await landings()).landings.filter((landing) => landing.status === "landed");
    const first = log.find((landing) => landing.partId === a.taskId);
    const dependent = await api.getTask(b.taskId);
    expect(dependent.baseSha).toBe(first?.tipAfter);
    expect(git(repo, "rev-parse", `${dependent.branch}^`)).toBe(first?.tipAfter);
    expect(git(repo, "rev-parse", "HEAD")).toBe(initialBase);
    expect(git(assembly.folder, "status", "--porcelain")).toBe("");
    await expect(row(a.taskId).getByText("Landed", { exact: true })).toBeVisible();
    await expect(row(b.taskId).getByText("Landed", { exact: true })).toBeVisible();
  });

  await test.step("pause queues both new commits while the agents keep working", async () => {
    await more(page, "Pause integration");
    await expect(page.getByText("Integration paused", { exact: true })).toBeVisible();
    const before = (await getAssembly()).verifiedTip;
    script(aScript, {
      mode: "commit",
      files: { "api.ts": "export const route = 'from API';\nexport const api = true;\n" },
      message: "Change the API route",
    });
    script(bScript, {
      mode: "commit",
      files: { "api.ts": "export const route = 'from Screen';\nexport const api = true;\n" },
      message: "Change the screen route",
    });
    for (const part of [a, b]) {
      await page.goto(`/tasks/${part.taskId}`);
      const composer = page.getByRole("combobox", { name: "Message", exact: true });
      await composer.fill("Make the next scripted change.");
      await composer.press("Enter");
      await expect
        .poll(
          async () =>
            (await getAssembly()).parts.find((entry) => entry.taskId === part.taskId)?.state,
        )
        .toBe("queued");
    }
    expect((await getAssembly()).verifiedTip).toBe(before);
    script(bScript, {
      mode: "resolve",
      ref: assembly.integrationBranch,
      files: { "api.ts": "export const route = 'from Screen';\nexport const api = true;\n" },
      message: "Resolve the route conflict",
    });
    await page.goto(`/tasks/${assembly.taskId}`);
    await more(page, "Resume integration");
    await expect(page.getByText("Integration paused", { exact: true })).toBeHidden();
  });

  await test.step("the fake agent resolves the conflict and the user approves the dropped line", async () => {
    await expect(
      row(b.taskId).getByRole("button", { name: "Approve resolution", exact: true }),
    ).toBeVisible({ timeout: 20_000 });
    const held = (await getAssembly()).parts.find((part) => part.taskId === b.taskId)?.lastLanding;
    expect(held?.status).toBe("held_resolution");
    expect(held?.droppedLines.flatMap((entry) => entry.lines).join("\n")).toContain("from API");
    expect(
      (await landings()).landings.some(
        (landing) => landing.partId === b.taskId && landing.status === "conflict",
      ),
    ).toBe(true);
    const task = await api.getTask(b.taskId);
    if (!task.worktreePath) throw new Error("Missing part worktree");
    expect(
      existsSync(join(git(task.worktreePath, "rev-parse", "--absolute-git-dir"), "MERGE_HEAD")),
    ).toBe(false);
    const items = itemsPageSchema.parse(
      await api.call("GET", `/api/tasks/${b.taskId}/items`),
    ).items;
    expect(items.some((item) => item.kind === "user_message" && item.origin === "landing")).toBe(
      true,
    );
    expect(
      items.some(
        (item) =>
          item.kind === "agent_message" && item.text.includes("Resolved the scripted conflict"),
      ),
    ).toBe(true);
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await expect
        .poll(() => page.locator("html").evaluate((root) => root.classList.contains("dark")))
        .toBe(theme === "dark");
      await page.screenshot({
        path: info.outputPath(`resolution-${theme}.png`),
        scale: "css",
        animations: "disabled",
      });
    }
    await row(b.taskId).getByRole("button", { name: "Approve resolution", exact: true }).click();
    await expect
      .poll(async () => (await getAssembly()).parts.find((part) => part.taskId === b.taskId)?.state)
      .toBe("landed");
    expect(git(repo, "show", `${(await getAssembly()).verifiedTip}:api.ts`)).toContain(
      "from Screen",
    );
  });

  await test.step("Exclude retains work and a base update checks the combined tree", async () => {
    await row(a.taskId).getByRole("button", { name: "Actions for API", exact: true }).click();
    await page.getByRole("menuitem", { name: "Exclude part…", exact: true }).click();
    await page
      .getByRole("alertdialog", { name: "Exclude API?", exact: true })
      .getByRole("button", { name: "Exclude part", exact: true })
      .click();
    await expect(row(a.taskId).getByText("Excluded", { exact: true })).toBeVisible();
    expect(git(repo, "show", `${(await getAssembly()).verifiedTip}:api-only.txt`)).toBe(
      "Keep the API's landed work.",
    );
    writeFileSync(join(repo, "base-update.txt"), "Broken combined content.\n");
    git(repo, "add", "base-update.txt");
    git(repo, "commit", "-qm", "Advance the base");
    const beforeBadBase = (await getAssembly()).verifiedTip;
    await more(page, "Update from main");
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Update from main", exact: true })
      .click();
    await expect
      .poll(
        async () => (await landings()).landings.find((landing) => landing.kind === "base")?.status,
        { timeout: 20_000 },
      )
      .toBe("checks_failed");
    expect((await getAssembly()).verifiedTip).toBe(beforeBadBase);
    writeFileSync(join(repo, "base-update.txt"), "New work on main.\n");
    git(repo, "add", "base-update.txt");
    git(repo, "commit", "-qm", "Fix the combined base content");
    await more(page, "Update from main");
    const dialog = page.getByRole("alertdialog", { name: "Update from main?", exact: true });
    await expect(dialog).toContainText(assembly.integrationBranch);
    await dialog.getByRole("button", { name: "Update from main", exact: true }).click();
    await expect
      .poll(
        async () => (await landings()).landings.find((landing) => landing.kind === "base")?.status,
        { timeout: 20_000 },
      )
      .toBe("landed");
    expect(git(repo, "show", `${(await getAssembly()).verifiedTip}:base-update.txt`)).toBe(
      "New work on main.",
    );
    expect((await getAssembly()).tipCheck.status).toBe("passed");
  });

  await test.step("Finish locally advances only the base checkout and completes the card", async () => {
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await page.getByRole("button", { name: "Merge into main locally", exact: true }).click();
    const confirmation = page.getByRole("alertdialog", { name: "Merge into main?", exact: true });
    await expect(confirmation).toContainText(assembly.integrationBranch);
    await confirmation.getByRole("button", { name: "Merge locally", exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: "Finish integration", exact: true }),
    ).toBeHidden();
    await expect.poll(async () => (await api.getTask(assembly.taskId)).status).toBe("done");
    const final = await getAssembly();
    expect(git(repo, "rev-parse", "HEAD")).toBe(final.verifiedTip);
    expect(git(repo, "branch", "--show-current")).toBe("main");
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(readFileSync(join(repo, "screen.ts"), "utf8")).toContain("screen = true");
    const checked = readFileSync(checks, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) =>
        z
          .object({ cwd: z.string(), files: z.record(z.string(), z.string().nullable()) })
          .parse(JSON.parse(line)),
      );
    const combined = checked.filter((entry) => entry.cwd.includes("assembly-landings"));
    expect(
      combined.some(
        (entry) =>
          entry.files["api.ts"] === initialApi &&
          entry.files["screen.ts"] === "export const screen = true;\n",
      ),
    ).toBe(true);
    expect(combined.at(-1)?.files).toEqual({
      "api.ts": "export const route = 'from Screen';\nexport const api = true;\n",
      "screen.ts": "export const screen = true;\n",
      "api-only.txt": "Keep the API's landed work.\n",
      "base-update.txt": "New work on main.\n",
    });
    const card = await api.getTask(assembly.taskId);
    const messages = roomMessagesPageSchema.parse(
      await api.call("GET", `/api/rooms/${card.roomId}/messages`),
    ).messages;
    expect(messages.filter((message) => message.sender === "system").length).toBeGreaterThan(0);
    const dataDir: unknown = info.project.metadata.dataDir;
    if (typeof dataDir !== "string") throw new Error("Missing core data directory");
    const db = new DatabaseSync(join(dataDir, "vataha.sqlite"), { readOnly: true });
    try {
      expect(db.prepare("SELECT id FROM room_wakes WHERE room_id=?").all(card.roomId)).toEqual([]);
      expect(
        db
          .prepare(
            "SELECT t.id FROM turns t JOIN sessions s ON s.id=t.session_id WHERE s.task_id IN (?,?) AND t.origin='wake'",
          )
          .all(a.taskId, b.taskId),
      ).toEqual([]);
      expect(
        db
          .prepare(
            "SELECT t.id FROM turns t JOIN sessions s ON s.id=t.session_id WHERE s.task_id IN (?,?) AND t.origin='landing'",
          )
          .all(a.taskId, b.taskId).length,
      ).toBeGreaterThan(0);
    } finally {
      db.close();
    }
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await expect
        .poll(() => page.locator("html").evaluate((root) => root.classList.contains("dark")))
        .toBe(theme === "dark");
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({
          width,
          height: width === 390 ? 844 : width === 1024 ? 700 : 900,
        });
        await expect(
          page.getByRole("heading", { name: "Verified tip", exact: true }),
        ).toBeVisible();
        const tip = page.getByRole("region", { name: "Verified tip", exact: true });
        const branch = tip.getByText(assembly.integrationBranch, { exact: true });
        await expect
          .poll(() =>
            branch.evaluate((element) => {
              const label = element.parentElement?.parentElement;
              if (!label) throw new Error("Missing branch label");
              return (
                element.getBoundingClientRect().right <= label.getBoundingClientRect().right + 1
              );
            }),
          )
          .toBe(true);
        await page.screenshot({
          path: info.outputPath(`finished-${width}-${theme}.png`),
          scale: "css",
          animations: "disabled",
        });
      }
    }
  });
});
