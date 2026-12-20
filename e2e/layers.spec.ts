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

test("closing a dialog preserves focus moved to a task after its removal", async ({ page }) => {
  await openApp(page, "/board");
  await page.getByRole("button", { name: /^Project:/ }).click();
  await page.getByRole("menuitem", { name: "Add project" }).click();
  const dialog = page.getByTestId("add-project-dialog");
  const card = page.getByTestId("task-card").filter({ hasText: "Write onboarding copy" });
  await expect(dialog).toBeVisible();
  // Move focus at DOM removal, before Radix's deferred close callback. This makes
  // the user selecting another control during close deterministic in every browser.
  await page.evaluate(() => {
    const closing = document.querySelector('[data-testid="add-project-dialog"]');
    const next = [...document.querySelectorAll<HTMLElement>('[data-testid="task-card"]')].find(
      (element) => element.textContent?.includes("Write onboarding copy"),
    );
    if (!closing || !next) throw new Error("Missing dialog or task fixture");
    const observer = new MutationObserver(() => {
      if (closing.isConnected) return;
      observer.disconnect();
      next.focus();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  await expect(card).toBeFocused();
  await page.keyboard.press("Delete");
  await expect(page.getByTestId("delete-task-dialog")).toBeVisible();
});
