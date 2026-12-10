import { expect, test } from "@playwright/test";
import { openApp, SAMPLE } from "./support";

const SCREENS = [
  ["Home", "/", /^Home/],
  ["Inbox", "/inbox", /^Inbox/],
  ["Board", "/board", /^Board/],
  ["Rooms", "/rooms", /^Rooms/],
  ["Flows", "/flows", /^Flows/],
  ["Agents", "/agents", /^Agents/],
  ["Advisor", "/advisor", /^Advisor/],
  ["Settings", "/settings", /^Settings/],
] as const;

test.describe("routes", () => {
  test("every sidebar link opens its screen", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openApp(page, "/settings");
    const nav = page.getByRole("navigation", { name: "Main" });
    for (const [title, path, linkName] of SCREENS) {
      await nav.getByRole("link", { name: linkName }).click();
      await expect(page).toHaveURL(path);
      await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
      await expect(nav.getByRole("link", { name: linkName })).toHaveAttribute(
        "aria-current",
        "page",
      );
    }
  });

  test("G then a letter goes to a screen", async ({ page }) => {
    await openApp(page, "/");
    await page.keyboard.press("g");
    await page.keyboard.press("b");
    await expect(page).toHaveURL("/board");
    await page.keyboard.press("g");
    await page.keyboard.press("v");
    await expect(page).toHaveURL("/advisor");
  });

  test("detail routes show their item or say it is gone", async ({ page }) => {
    const task = SAMPLE.tasks[0];
    const room = SAMPLE.rooms[0];
    if (!task || !room) throw new Error("the sample is missing a task or room");

    await openApp(page, `/tasks/${task.id}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(task.title);
    await page.goto(`/rooms/${room.id}`);
    await expect(page.getByRole("heading", { level: 1, name: room.name })).toBeVisible();
    await page.goto("/tasks/tsk999999999");
    await expect(page.getByText("Task not found")).toBeVisible();
  });

  test("unknown paths and the dev-only preview lead home", async ({ page }) => {
    await openApp(page, "/no-such-screen");
    await expect(page).toHaveURL("/");
    // The design preview exists only under `bun run dev`; the built app has no such route.
    await page.goto("/__preview");
    await expect(page).toHaveURL("/");
    await expect(page.getByText("Design preview")).toHaveCount(0);
  });
});
