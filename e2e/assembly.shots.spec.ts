import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  ASSEMBLY_ID,
  assemblyFixture,
  partId,
  SOURCE_ID,
  serveAssembly,
} from "./assembly-fixtures";

const out = process.env.VATAHA_SHOTS;
test.skip(!out, "Set VATAHA_SHOTS to capture assembly screens.");

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 1024, 390]) {
    test(`${theme} at ${width}`, async ({ page }) => {
      test.setTimeout(90_000);
      if (!out) return;
      mkdirSync(out, { recursive: true });
      await page.setViewportSize({
        width,
        height: width === 390 ? 844 : width === 1024 ? 700 : 900,
      });
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
      const harness = await serveAssembly(page);
      const shot = async (name: string) => {
        await page.screenshot({
          path: join(out, `${name}-${theme}-${width}.png`),
          animations: "disabled",
        });
      };
      await harness.open("/board", theme);
      const card = page.getByTestId("task-card").filter({ hasText: "Ship the activity feed" });
      await expect(card).toBeVisible();
      await card.scrollIntoViewIfNeeded();
      await shot("board");
      await card.hover();
      await expect(page.locator('[data-slot="hover-card-content"]')).toBeVisible();
      await expect
        .poll(() =>
          page.locator('[data-slot="hover-card-content"]').evaluate((element) => {
            const box = element.getBoundingClientRect();
            return box.left >= 0 && box.right <= innerWidth;
          }),
        )
        .toBe(true);
      await shot("board-hover");
      await card.click();
      await expect(page.getByRole("heading", { name: "Verified tip" })).toBeVisible();
      await shot("integration");
      await page
        .getByRole("tabpanel")
        .screenshot({ path: join(out, `integration-full-${theme}-${width}.png`) });
      await page.getByTestId(`part-${partId(6)}`).scrollIntoViewIfNeeded();
      await shot("held-resolution");
      await page.getByRole("heading", { name: "Landing log" }).scrollIntoViewIfNeeded();
      await shot("landing-log");
      await page.getByTestId("landing-105").getByText("Check output", { exact: true }).click();
      await page
        .getByRole("heading", { name: "Landing log" })
        .locator("..")
        .screenshot({ path: join(out, `landing-log-full-${theme}-${width}.png`) });
      await page.getByRole("tab", { name: "Contract", exact: true }).click();
      await shot("contract");
      await page.getByRole("tab", { name: "Combined changes" }).click();
      await page.getByRole("button", { name: /Modified:.*paginate.ts/ }).click();
      await shot("combined-changes");
      await page.getByRole("tab", { name: "Integration", exact: true }).click();
      harness.send({
        t: "assembly.updated",
        assembly: harness.update({
          parts: harness.fixture.assembly.parts.map((part) => ({
            ...part,
            state: "landed",
            pendingCommits: 0,
            excluded: false,
          })),
        }),
      });
      await page.getByRole("button", { name: "Finish", exact: true }).click();
      await expect(page.getByRole("button", { name: "Merge into main locally" })).toBeVisible();
      await shot("finish");
      await page.getByRole("button", { name: "Merge into main locally" }).click();
      await expect(page.getByRole("alertdialog", { name: "Merge into main?" })).toBeVisible();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Merge locally" })
        .click({ trial: true });
      await shot("finish-confirm");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("alertdialog")).toBeHidden();
      await page.getByRole("tab", { name: "Pull request", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Body", exact: true })).toBeVisible();
      await shot("finish-pull-request");
      await page.route(`**/assemblies/${ASSEMBLY_ID}/finish`, (route) =>
        route.request().method() === "POST"
          ? route.fulfill({
              status: 409,
              json: { error: "Pull requests come with the git stream" },
            })
          : route.fallback(),
      );
      await page.getByRole("button", { name: "Open pull request" }).click();
      await expect(page.getByText("Pull requests come with the git stream")).toBeVisible();
      await shot("finish-refused");
      await page.keyboard.press("Escape");
      await harness.open(`/tasks/${SOURCE_ID}`, theme);
      await page.getByRole("button", { name: "More actions", exact: true }).click();
      await page.getByRole("menuitem", { name: "Split into parts…" }).click();
      const split = page.getByRole("dialog", { name: "Split into parts" });
      const parts = split.getByTestId("draft-part");
      await parts
        .nth(0)
        .getByRole("textbox", { name: "Title · optional", exact: true })
        .fill("API contracts");
      await parts
        .nth(0)
        .getByRole("textbox", { name: "Prompt" })
        .fill("Add cursor pagination to the activity API. Test empty pages and invalid cursors.");
      await parts
        .nth(1)
        .getByRole("textbox", { name: "Title · optional", exact: true })
        .fill("Activity feed");
      await parts.nth(0).scrollIntoViewIfNeeded();
      await shot("split");
      await split.getByRole("button", { name: "Create integration" }).click();
      await expect(split.locator('[aria-invalid="true"]').first()).toBeFocused();
      await shot("split-validation");
      await page.keyboard.press("Escape");
      const original = assemblyFixture();
      harness.fixture.state = original.state;
      harness.fixture.assembly = original.assembly;
      const completedId = "tsk000003000";
      harness.fixture.state.tasks.push({
        ...original.card,
        id: completedId,
        title: "Improve project search",
        status: "review",
      });
      harness.fixture.state.assemblies.push({
        ...original.assembly,
        taskId: completedId,
        parts: original.assembly.parts.slice(0, 1),
      });
      await harness.open("/inbox", theme);
      await expect(page.locator('[data-inbox-group="integration"]')).toBeVisible();
      await shot("inbox");
      harness.fixture.assembly = { ...original.assembly, parts: [] };
      harness.fixture.state.assemblies = [harness.fixture.assembly];
      harness.fixture.log = [];
      await harness.open(`/tasks/${ASSEMBLY_ID}`, theme);
      await expect(page.getByText("No landings yet. Completed parts land here.")).toBeVisible();
      await shot("integration-empty");
      harness.fixture.state.assemblies = [];
      let release: (() => void) | undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(`**/api/assemblies/${ASSEMBLY_ID}`, async (route) => {
        await held;
        await route.fulfill({
          status: 409,
          json: { error: "Integration is recovering. Try again." },
        });
      });
      await page.goto("about:blank");
      await harness.open(`/tasks/${ASSEMBLY_ID}`, theme);
      await expect(
        page.getByRole("status", { name: "Loading", exact: true }).first(),
      ).toBeVisible();
      await shot("integration-loading");
      release?.();
      await expect(page.getByRole("alert")).toContainText("Integration is recovering. Try again.");
      await shot("integration-error");
    });
  }
}
