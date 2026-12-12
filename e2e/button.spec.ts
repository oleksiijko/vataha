import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { shoot } from "./crew";
import { openApp } from "./support";

test("shared Button focuses user clicks without stealing focus for programmatic clicks", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page, "/board");
  const opener = page.getByRole("button", { name: /New task/ });
  const toggle = page.getByTestId("sidebar-toggle");
  await opener.focus();
  await toggle.evaluate((button: HTMLButtonElement) => button.click());
  await expect(opener).toBeFocused();
  await toggle.click();
  await expect(toggle).toBeFocused();
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 390]) {
    test(`clicked dialog returns focus to its Button (${theme}, ${width})`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await openApp(page, "/board", { theme });
      const opener = page.getByRole("button", { name: /New task/ });
      await opener.click();
      const dialog = page.getByRole("dialog", { name: "New task", exact: true });
      await expect(dialog.getByLabel("What should the agent do?")).toBeFocused();
      const shots = process.env.VATAHA_SHOTS;
      if (shots) {
        await page.screenshot({
          path: join(shots, `focus-dialog-${theme}-${width}.png`),
          animations: "disabled",
        });
      }
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(opener).toBeFocused();
      if (shots) {
        await page.screenshot({
          path: join(shots, `focus-return-${theme}-${width}.png`),
          animations: "disabled",
        });
      }
      await opener.press("Enter");
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(opener).toBeFocused();
    });
  }
}

test("Add project returns focus to its Button", async ({ page }) => {
  await openApp(page, "/settings?section=projects");
  const opener = page.getByRole("button", { name: "Add project", exact: true });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Add project", exact: true });
  await expect(dialog.getByLabel("Folder", { exact: true })).toBeFocused();
  await shoot(page, "focus-add-project");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

for (const { item, title, field } of [
  { item: "Custom engine…", title: "Add engine", field: "Name" },
  { item: "Another account…", title: "Add account", field: "Engine" },
]) {
  test(`${title} returns focus to the menu Button`, async ({ page }) => {
    await openApp(page, "/settings?section=engines");
    const opener = page.getByRole("button", { name: "Add engine", exact: true });
    await opener.click();
    await page.getByRole("menuitem", { name: item, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    await expect(dialog.getByLabel(field, { exact: true })).toBeFocused();
    await expect(page.locator('[data-slot="dropdown-menu-content"]')).toHaveCount(0);
    await shoot(page, `focus-${title.toLowerCase().replaceAll(" ", "-")}`);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  });
}
