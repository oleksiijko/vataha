import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

function token(): string {
  const dir = process.env.VATAHA_E2E_DATA_DIR;
  if (!dir) throw new Error("VATAHA_E2E_DATA_DIR is not set; run through playwright.config.ts");
  return readFileSync(join(dir, "token"), "utf8").trim();
}

test("opens with the token, connects and shows the empty state", async ({ page }) => {
  await page.goto(`/#token=${token()}`);
  await expect(page.getByRole("status")).toHaveText("Connected");
  await expect(page.getByText("projects", { exact: true })).toBeVisible();
  expect(page.url()).not.toContain("token");

  // The token now lives in session storage, so a reload stays signed in.
  await page.reload();
  await expect(page.getByRole("status")).toHaveText("Connected");
});

test("without a token the page says how to get in", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("status")).toHaveText("Not signed in");
  await expect(page.getByText("Open Vataha from the link it printed")).toBeVisible();
});
