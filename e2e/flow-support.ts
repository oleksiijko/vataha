import { expect, type Page } from "@playwright/test";

export async function saveFlow(page: Page): Promise<void> {
  const save = page.getByRole("button", { name: "Save flow", exact: true });
  const response = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      /\/api\/flows\/[^/]+$/.test(new URL(response.url()).pathname),
  );
  await save.click();
  expect((await response).ok()).toBe(true);
  await expect(save).toHaveAttribute("data-save-state", "saved");
}
