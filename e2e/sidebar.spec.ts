import { expect, type Page, test } from "@playwright/test";
import { openApp, SAMPLE } from "./support";

const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });
const expectRail = (page: Page, rail: boolean) =>
  rail
    ? expect(nav(page)).toHaveAttribute("data-rail", "")
    : expect(nav(page)).not.toHaveAttribute("data-rail");

/**
 * Resizes the open page and waits for its next frame. Chromium reports a new size to the page
 * (resize and media query change events) only when it renders; two resizes between two frames
 * reach the page as one, and the size in between never happened as far as the page knows.
 */
async function resize(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
}

test.describe("sidebar", () => {
  test("wide windows remember the manual collapse", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openApp(page, "/board");
    await expectRail(page, false);
    await expect(nav(page).getByText("Needs you")).toBeVisible();

    await page.getByTestId("sidebar-toggle").click();
    await expectRail(page, true);
    await expect(nav(page).getByText("Needs you")).toHaveCount(0);
    // In the rail every link keeps its name for screen readers.
    await expect(nav(page).getByRole("link", { name: "Board" })).toBeVisible();

    await page.reload();
    await expectRail(page, true);

    await page.keyboard.press("ControlOrMeta+Backslash");
    await expectRail(page, false);
    await page.reload();
    await expectRail(page, false);
  });

  test("narrow windows start as the rail and open on demand", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 700 });
    await openApp(page, "/board");
    await expectRail(page, true);

    await page.getByTestId("sidebar-toggle").click();
    await expectRail(page, false);

    // Widening drops the temporary override and the remembered choice (full) applies.
    await resize(page, 1440, 900);
    await expectRail(page, false);
    await resize(page, 1024, 700);
    await expectRail(page, true);
  });

  test("the flow editor shows the rail even on a wide window", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const flow = SAMPLE.flows[0];
    if (!flow) throw new Error("the sample has no flow");
    await openApp(page, `/flows/${flow.id}`);
    await expectRail(page, true);
    await page.getByRole("link", { name: "Board" }).click();
    await expectRail(page, false);
  });

  test("the Inbox count and the window title show what needs you", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openApp(page, "/board");
    const needsYou = SAMPLE.tasks.filter(
      (t) => t.status === "needs_you" && t.archivedAt === null,
    ).length;
    await expect(page.getByTestId("inbox-count")).toContainText(String(needsYou));
    await expect(page).toHaveTitle(`(${needsYou}) Vataha`);
  });
});

test("visible search and shortcuts open the existing dialogs and return focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page, "/board");
  for (const [label, title] of [
    ["Search and commands", "Command palette"],
    ["Keyboard shortcuts", "Keyboard shortcuts"],
  ] as const) {
    const trigger = nav(page).getByRole("button", { name: label, exact: true });
    await trigger.click();
    await expect(page.getByRole("dialog", { name: title })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  }
});

test("phone navigation uses a menu and opens the first populated column", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = structuredClone(SAMPLE);
  state.tasks = state.tasks.filter((t) => t.status === "todo");
  await openApp(page, "/board", { state });
  await expect(page.getByRole("radio", { name: /^To do/ })).toBeChecked();
  await expect(page.getByTestId("task-card").first()).toBeVisible();
  const menu = nav(page).getByRole("button", { name: "Navigation" });
  await menu.click();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await menu.click();
  await page.getByRole("menuitem", { name: "Agents", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Agents", level: 1 })).toBeVisible();
  await expect(page.getByRole("menu")).toHaveCount(0);
});
