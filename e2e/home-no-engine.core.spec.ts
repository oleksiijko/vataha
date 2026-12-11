import { expect, test } from "@playwright/test";
import { shoot } from "./crew";
import { openApp } from "./support";

test("no installed engine disables the composer and opens Settings Engines", async ({ page }) => {
  await openApp(page, "/", { sample: false });
  await expect(page.getByRole("textbox", { name: "Message the setup assistant" })).toBeDisabled();
  await expect(page.getByRole("region", { name: "Get started" })).toContainText("0 of 3");
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toHaveCount(0);
  await shoot(page, "no-engine");
  await page.getByRole("link", { name: "Set up an engine", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\?section=engines$/);
  await expect(page.getByRole("heading", { name: "Engines", exact: true })).toBeVisible();
});
