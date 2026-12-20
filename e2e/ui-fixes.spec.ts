import { expect, type Locator, test } from "@playwright/test";
import type { NoteView } from "../src/shared/contracts";
import { sampleTranscript } from "../src/web/app/preview/sample-transcript";
import { crewMessages, crewState, serveMessages } from "./crew";
import { openApp, SAMPLE } from "./support";
import { openTask } from "./task-fixtures";

async function fits(locator: Locator) {
  // Visibility can precede the sheet's final animation frame, even with reduced motion.
  await expect(async () => {
    const bounds = await locator.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        width: innerWidth,
        overflow: el.scrollWidth - el.clientWidth,
      };
    });
    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.right).toBeLessThanOrEqual(bounds.width);
    expect(bounds.overflow).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 5000 });
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 390]) {
    test.describe(`${theme}-${width}`, () => {
      test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, reducedMotion: "reduce" });
      test("U07 long project confirmation", async ({ page }) => {
        const state = structuredClone(SAMPLE);
        const project = state.projects[0];
        if (!project) throw new Error("Missing sample project");
        project.path = `/Users/sample/Development/${"longprojectfolder".repeat(16)}`;
        await openApp(page, `/settings?section=projects&project=${project.id}`, { state, theme });
        await page.getByRole("button", { name: `More for ${project.name}` }).click();
        await page.getByRole("menuitem", { name: "Remove project…" }).click();
        const dialog = page.getByRole("alertdialog");
        await expect(dialog).toBeVisible();

        await fits(dialog);
        await fits(dialog.getByRole("button", { name: "Remove project", exact: true }));
        await expect(dialog).toContainText(project.path);
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
      });
      test("U08 U16 room members", async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        const state = crewState();
        await serveMessages(page, crewMessages(state));
        await openApp(page, "/rooms/rom000000001", { state, theme });
        await expect(page.getByRole("complementary", { name: "Members" })).toBeVisible();
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });

        if (width === 390) {
          await expect(page.getByRole("complementary", { name: "Members" })).toBeHidden();
          const trigger = page.getByRole("button", { name: "Show members" });
          await trigger.click();
          const sheet = page.getByRole("dialog", { name: "Room members" });
          await expect(sheet).toBeVisible();
          await fits(sheet);

          await page.keyboard.press("Escape");
          await expect(trigger).toBeFocused();
          await trigger.click();
        }
        const members = page.getByRole("complementary", { name: "Members" });
        await expect(members.getByRole("button", { name: /Take .* out of the room/ })).toHaveCount(
          0,
        );
        await expect(members.getByRole("button", { name: "Add a task to the room" })).toBeEnabled();
        await members.getByRole("button", { name: "Add a task to the room" }).click();
        await expect(page.getByRole("combobox", { name: "Find a task to add" })).toBeFocused();
      });
      test("U09 U20 U23 task header and resize", async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        const task = await openTask(page, { theme, items: sampleTranscript(Date.now()) });
        await expect(page.getByTestId("inspector")).toBeVisible();
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });

        if (width === 390) await expect(page.getByTestId("inspector")).toBeHidden();
        const header = page.getByRole("main").locator("header").first();
        await fits(header);
        await fits(header.getByRole("button", { name: "Launch settings" }));
        await expect(header).not.toContainText(task.branch ?? "missing branch");
        await expect(header.getByRole("button", { name: "Mark done" })).toBeVisible();
        const title = header.getByRole("heading", { level: 1 });
        await fits(title);
        if (width === 390) {
          expect((await title.boundingBox())?.width).toBeGreaterThan(250);
          await header.getByRole("button", { name: "More actions" }).click();
          await page.getByRole("menuitem", { name: "Show details" }).click();
          await expect(page.getByRole("dialog", { name: "Task details" })).toBeVisible();
          await page.keyboard.press("Escape");
          await expect(header.getByRole("button", { name: "More actions" })).toBeFocused();
        }
      });
      test("U15 phone board statuses", async ({ page }) => {
        await openApp(page, "/board", { theme });
        await expect(page.getByTestId("board")).toBeVisible();

        await fits(page.getByRole("main"));
        if (width === 390) {
          for (const name of [/Needs you/, /Working/, /Review/]) {
            const status = page.getByRole("radio", { name });
            await fits(status);
            await status.click();
            await expect(status).toBeChecked();
            await expect(page.locator("section[data-board-column]:visible")).toHaveCount(1);
          }
        }
      });
      test("U19 connection draft guard", async ({ page }) => {
        await page.route("**/api/connections", (route) => route.fulfill({ json: [] }));
        await openApp(page, "/settings?section=connections", { theme });
        await page.getByRole("button", { name: "Add connection" }).click();
        const dialog = page.getByRole("dialog", { name: "Add connection" });
        await dialog.getByLabel("Name", { exact: true }).fill("Project tools");
        await dialog.getByRole("textbox", { name: /Arguments/ }).fill("--project\nmy-project");
        await page.keyboard.press("Escape");
        const confirm = page.getByRole("alertdialog", { name: "Discard connection changes?" });
        await expect(confirm).toBeVisible();
        await fits(confirm);

        await confirm.getByRole("button", { name: "Cancel" }).click();
        await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("Project tools");
        await expect(dialog.getByRole("textbox", { name: /Arguments/ })).toHaveValue(
          "--project\nmy-project",
        );
        await dialog.getByRole("button", { name: "Close", exact: true }).click();
        await confirm.getByRole("button", { name: "Discard changes" }).click();
        await expect(dialog).toBeHidden();
      });
      test("U22 U25 project notes", async ({ page }) => {
        const project = SAMPLE.projects[0];
        if (!project) throw new Error("Missing sample project");
        let notes: NoteView[] = [];
        await page.route("**/api/projects/*/notes**", (route) => route.fulfill({ json: notes }));
        await openApp(page, `/projects/${project.id}`, { theme });
        await expect(page.getByRole("searchbox", { name: "Search notes" })).toBeVisible();
        await expect(page.getByRole("status", { name: "Loading" })).toHaveCount(0);

        await expect(
          page.getByRole("heading", { name: "Keep your first project decision" }),
        ).toBeVisible();
        await fits(page.getByRole("button", { name: "Add note" }));
        notes = [
          {
            id: "not000000001",
            revision: 1,
            projectId: project.id,
            kind: "decision",
            title: "Keep cursor pagination in the API",
            body: "Use stable cursors so new audit entries do not shift earlier pages.",
            refs: [],
            freshness: "fresh",
            author: "user",
            sourceTaskId: null,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        ];
        await page.reload();
        await page.getByRole("button", { name: notes[0]?.title }).click();
        const sheet = page.getByRole("dialog");
        await expect(sheet).toBeVisible();

        await expect(sheet.getByRole("heading", { name: notes[0]?.title })).toHaveCount(1);
        await fits(sheet);
        await expect(sheet.getByText(notes[0]?.body ?? "")).toBeVisible();
      });
      test("U24 shortcut reference", async ({ page }) => {
        await openApp(page, "/board", { theme });
        await page.keyboard.press("?");
        const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
        await expect(dialog).toBeVisible();

        await fits(dialog);
        await expect(dialog.getByText("Show or hide task details")).toBeVisible();
        await expect(dialog.getByText("Write a message")).toBeVisible();
        await expect(dialog.getByText("Stop the agent")).toBeVisible();
      });
    });
  }
}
