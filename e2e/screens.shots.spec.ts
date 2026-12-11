import { expect, test } from "@playwright/test";
import { sampleTranscript } from "../src/web/app/preview/sample-transcript";
import { shoot } from "./crew";
import { openApp } from "./support";
import { openTask } from "./task-fixtures";

/**
 * The screens no other spec photographs: Home, a task, Flows, a flow and the Advisor.
 * Runs only with VATAHA_SHOTS_DIR=<folder>; nothing is asserted beyond the screen being there.
 */
test.skip(!process.env.VATAHA_SHOTS_DIR, "VATAHA_SHOTS_DIR is not set");

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("home", async ({ page }) => {
  await openApp(page, "/");
  await expect(page.getByRole("main")).toBeVisible();
  await shoot(page, "home");
});

test("task", async ({ page }) => {
  await openTask(page, { items: sampleTranscript(Date.now()) });
  await expect(page.getByRole("region", { name: "Conversation" })).toBeVisible();
  await shoot(page, "task");
});

test("flows and a flow", async ({ page }) => {
  await openApp(page, "/flows");
  await expect(page.getByRole("main")).toBeVisible();
  await shoot(page, "flows");
  // The sample state's one flow, opened by its id.
  await page.goto("about:blank");
  await openApp(page, "/flows/flw000000001");
  await expect(page.getByRole("main")).toBeVisible();
  await shoot(page, "flow");
});

test("advisor", async ({ page }) => {
  await openApp(page, "/advisor");
  await expect(page.getByRole("main")).toBeVisible();
  await shoot(page, "advisor");
});
