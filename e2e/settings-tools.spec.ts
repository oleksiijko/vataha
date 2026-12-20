import { expect, test } from "@playwright/test";
import { shoot } from "./crew";
import { openApp, SAMPLE } from "./support";
import { ENGINE } from "./task-fixtures";

test("font size persists across reload and keyboard reset restores it", async ({ page }) => {
  await openApp(page, "/settings?section=general");
  await page.getByRole("combobox", { name: "Font size" }).click();
  await page.getByRole("option", { name: "120%", exact: true }).click();
  await expect(page.locator("html")).toHaveCSS("--font-scale", "1.2");
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Font size" })).toHaveText("120%");
  await expect(page.locator("html")).toHaveCSS("--font-scale", "1.2");
  await page.keyboard.press("ControlOrMeta+0");
  await expect(page.getByRole("combobox", { name: "Font size" })).toHaveText("100%");
  await expect(page.locator("html")).toHaveCSS("--font-scale", "1");
});

test("retention saves a guarded setting and compaction shows the new estimate", async ({
  page,
}) => {
  let settings = { revision: 4, archivedHistoryRetentionDays: "off" as string | number };
  let stats = {
    revision: 4,
    sizeBytes: 4 * 1024 * 1024,
    reclaimableBytes: 2 * 1024 * 1024,
    estimatedBytes: 2 * 1024 * 1024,
    busy: false,
  };
  await page.route("**/api/settings", (route) => route.fulfill({ json: settings }));
  await page.route("**/api/settings/archivedHistoryRetentionDays", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ value: 30, expectedRevision: 4 });
    settings = { revision: 5, archivedHistoryRetentionDays: 30 };
    stats.revision = 5;
    await route.fulfill({ json: settings });
  });
  await page.route("**/api/db/stats", (route) => route.fulfill({ json: stats }));
  await page.route("**/api/db/compact", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ expectedRevision: 5 });
    stats = { ...stats, revision: 6, sizeBytes: 2 * 1024 * 1024, reclaimableBytes: 0 };
    settings.revision = 6;
    await route.fulfill({ json: stats });
  });
  await openApp(page, "/settings?section=maintenance");
  await page.getByRole("textbox", { name: /Archived history/ }).fill("30");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Compact database", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Compact database?" });
  await expect(dialog).toContainText("Estimated size after compaction: 2.0 MB");
  await dialog.getByRole("button", { name: "Compact", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("2.0 MB · about 0.0 MB reclaimable")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("textbox", { name: /Archived history/ })).toHaveValue("30");
});

test("engine availability can be disabled and enabled with current revisions", async ({ page }) => {
  let engine = { ...ENGINE, enabled: true };
  await page.route(`**/api/engines/${engine.id}/enabled`, async (route) => {
    const body: unknown = route.request().postDataJSON();
    expect(body).toEqual({ enabled: !engine.enabled, expectedRevision: engine.revision });
    engine = { ...engine, enabled: !engine.enabled, revision: engine.revision + 1 };
    await route.fulfill({ json: engine });
  });
  await openApp(page, "/settings?section=engines", { state: { ...SAMPLE, engines: [engine] } });
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  const toggle = page.getByRole("switch", { name: "Enabled for new turns" });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  expect(engine.revision).toBe(ENGINE.revision + 2);
});

test("quota details show reported amounts and do not invent a reset", async ({ page }) => {
  const engine = {
    ...ENGINE,
    quota: {
      checkedAt: Date.now(),
      pools: [
        {
          poolId: "subscription",
          label: "Weekly allowance",
          meters: [
            {
              meterId: "tokens",
              label: "Tokens",
              used: 25,
              remaining: 75,
              limit: 100,
              unit: "tokens",
              usedPercent: 25,
              window: "week",
            },
          ],
        },
      ],
    },
  };
  await openApp(page, "/settings?section=engines", { state: { ...SAMPLE, engines: [engine] } });
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Claude Code", exact: true });
  await expect(dialog).toContainText("Weekly allowance");
  await expect(dialog).toContainText("25% used");
  await expect(dialog).toContainText("Remaining 75 tokens");
  await expect(dialog).toContainText("Reset time not reported");
});

// Reuse the view sweep for the populated state reached by each feature's interaction.
test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus)
    await shoot(page, `feature-${info.title.replace(/[^a-z0-9]+/gi, "-")}-${info.project.name}`);
});
