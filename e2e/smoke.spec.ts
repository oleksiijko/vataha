import { expect, test } from "@playwright/test";
import { token } from "./support";

test("opens with the token against the real core and stays signed in", async ({ page }) => {
  await page.goto(`/#token=${token()}`);
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
  await expect(page.getByText("What should the crew do?")).toBeVisible();
  expect(page.url()).not.toContain("token");

  // The token now lives in session storage, so a reload stays signed in.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
  await expect(page.getByText("Not signed in")).toHaveCount(0);
});

test("without a token the page says how to get in", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("status")).toHaveText("Not signed in");
  await expect(page.getByText("Open Vataha from the link it printed")).toBeVisible();
});
