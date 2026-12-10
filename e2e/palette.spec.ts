import { expect, test } from "@playwright/test";
import { openApp, sampleTask } from "./support";

test.describe("command palette", () => {
  test("opens with the shortcut, finds a task and goes to it", async ({ page }) => {
    await openApp(page, "/board");
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect(palette).toBeVisible();

    await page.keyboard.type("flaky");
    const option = palette.getByRole("option", { name: "Fix flaky checkout test" });
    await expect(option).toBeVisible();
    await expect(palette.getByRole("option", { name: "Go to Board" })).toHaveCount(0);
    await page.keyboard.press("Enter");

    await expect(palette).toBeHidden();
    await expect(page).toHaveURL(`/tasks/${sampleTask("Fix flaky checkout test").id}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Fix flaky checkout test");
  });

  test("goes to Advisor and says when nothing matches", async ({ page }) => {
    await openApp(page, "/board");
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });

    await page.keyboard.type("zzqq");
    await expect(palette.getByText("Nothing matches.")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("advisor");
    await palette.getByRole("option", { name: "Go to Advisor" }).click();
    await expect(page).toHaveURL("/advisor");
    await expect(page.getByRole("heading", { level: 1, name: "Advisor" })).toBeVisible();
  });

  test("the same shortcut closes it", async ({ page }) => {
    await openApp(page, "/board");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await page.keyboard.press("ControlOrMeta+k");
    await expect(palette).toBeVisible();
    await page.keyboard.press("ControlOrMeta+k");
    await expect(palette).toBeHidden();
  });
});
