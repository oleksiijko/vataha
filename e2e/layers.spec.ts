import { expect, test } from "@playwright/test";
import { openApp } from "./support";

test.describe("layers", () => {
  test("Escape closes the topmost layer and focus goes back where it was", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openApp(page, "/board");
    const boardLink = page.getByRole("navigation", { name: "Main" }).getByRole("link", {
      name: /^Board/,
    });
    await boardLink.focus();

    await page.keyboard.press("?");
    const dialog = page.getByRole("dialog", { name: /Keyboard shortcuts/ });
    await expect(dialog).toBeVisible();

    const hint = dialog.getByRole("button", { name: "About shortcuts" });
    await hint.click();
    const popover = page.getByText("Single-key shortcuts pause", { exact: false });
    await expect(popover).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(popover).toBeHidden();
    await expect(dialog).toBeVisible();
    await expect(hint).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(boardLink).toBeFocused();
  });

  test("the palette returns focus to the control that opened it", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openApp(page, "/board");
    const toggle = page.getByTestId("sidebar-toggle");
    await toggle.focus();
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeHidden();
    await expect(toggle).toBeFocused();
  });

  test("single-key shortcuts stay out of the way inside a dialog", async ({ page }) => {
    await openApp(page, "/board");
    await page.keyboard.press("?");
    const dialog = page.getByRole("dialog", { name: /Keyboard shortcuts/ });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("g");
    await page.keyboard.press("i");
    await expect(page).toHaveURL("/board");
    await expect(dialog).toBeVisible();
  });
});
