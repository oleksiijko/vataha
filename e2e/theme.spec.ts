import { expect, type Page, test } from "@playwright/test";
import { openApp, token } from "./support";

const html = (page: Page) => page.locator("html");

/** Red channel of the page background: dark themes sit far below 128, light ones far above. */
async function backgroundRed(page: Page): Promise<number> {
  const color = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const match = /(\d+(?:\.\d+)?)/.exec(color);
  if (!match?.[1]) throw new Error(`unreadable background "${color}"`);
  return Number(match[1]);
}

test.describe("theme", () => {
  test("the stored choice applies before the app bundle runs", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => localStorage.setItem("vataha.theme", "dark"));
    // With every script under /assets/ blocked, only the head script can set the theme:
    // if the page is dark here, the first paint was dark too.
    await page.route(/\/assets\/.*\.js$/, (route) => route.abort());
    await page.goto(`/#token=${token()}`);
    await expect(html(page)).toHaveClass(/\bdark\b/);
    expect(await backgroundRed(page)).toBeLessThan(40);
  });

  test("with no stored choice the system setting decides before first paint", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.route(/\/assets\/.*\.js$/, (route) => route.abort());
    await page.goto(`/#token=${token()}`);
    await expect(html(page)).toHaveClass(/\bdark\b/);

    await page.emulateMedia({ colorScheme: "light" });
    await page.reload();
    await expect(html(page)).not.toHaveClass(/\bdark\b/);
    expect(await backgroundRed(page)).toBeGreaterThan(200);
  });

  test("Auto follows the system while the app is open", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await openApp(page, "/board");
    await expect(html(page)).not.toHaveClass(/\bdark\b/);
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(html(page)).toHaveClass(/\bdark\b/);
  });

  test("a choice made in the palette is remembered across reloads", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await openApp(page, "/board");

    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("option", { name: "Switch theme to Dark" }).click();
    await expect(html(page)).toHaveClass(/\bdark\b/);
    expect(await page.evaluate(() => localStorage.getItem("vataha.theme"))).toBe("dark");

    await page.reload();
    await expect(html(page)).toHaveClass(/\bdark\b/);
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByRole("option", { name: /Switch theme to Dark.*Current/ })).toBeVisible();
    await page.getByRole("option", { name: /Switch theme to Light/ }).click();
    await expect(html(page)).not.toHaveClass(/\bdark\b/);

    await page.reload();
    await expect(html(page)).not.toHaveClass(/\bdark\b/);
  });
});
