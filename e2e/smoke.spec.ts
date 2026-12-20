import { expect, test } from "@playwright/test";
import { token } from "./support";

test("old CLI links still open and lose their secret before a reload", async ({ page }) => {
  await page.goto(`/#token=${token()}`);
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
  await expect(page.getByText("What should the crew do?")).toBeVisible();
  expect(page.url()).not.toContain("token");

  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
  await expect(page.getByText("What should the crew do?")).toBeVisible();
  await expect(page.getByText("Not signed in")).toHaveCount(0);
});

test("a bookmark works in fresh tabs without a terminal link or stored credentials", async ({
  page,
  context,
}) => {
  for (const tab of [page, await context.newPage()]) {
    const connected = tab.waitForEvent("websocket").then((ws) =>
      ws.waitForEvent("framereceived", {
        predicate: ({ payload }) => String(payload).includes('"ready"'),
      }),
    );
    await Promise.all([connected, tab.goto("/?chat=agent")]);
    await expect(tab.getByRole("navigation", { name: "Main" })).toBeVisible();
    expect(new URL(tab.url()).search).toBe("?chat=agent");
    expect(await tab.evaluate(() => sessionStorage.getItem("vataha.token") === null)).toBe(true);
    expect(await tab.evaluate(() => localStorage.getItem("vataha.token") === null)).toBe(true);
    await tab.reload();
    await expect(tab.getByText("What should the crew do?")).toBeVisible();
  }
});

test("shortcuts work while the browser connects and project data waits", async ({ page }) => {
  const gate = Promise.withResolvers<void>();
  const requests: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/state")) requests.push(req.url());
  });
  await page.route("**/api/browser-session", async (route) => {
    await gate.promise;
    await route.continue();
  });
  try {
    await page.goto("/");
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByRole("option", { name: /Switch theme to Dark/ })).toBeVisible();
    await page.keyboard.press("Escape");
    expect(requests).toHaveLength(0);
  } finally {
    gate.resolve();
  }
  await expect(page.getByText("What should the crew do?")).toBeVisible();
  expect(requests).toHaveLength(1);
});

test("a stale credential is replaced and the requested route is kept", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("vataha.token", "1".repeat(64)));
  await Promise.all([
    page.waitForResponse((res) => res.url().endsWith("/api/state") && res.ok()),
    page.goto(`/settings#token=${"0".repeat(64)}`),
  ]);
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
});

test("a failed local connection offers a keyboard retry on the same page", async ({ page }) => {
  await page.route("**/api/browser-session", (route) => route.fulfill({ status: 403 }), {
    times: 1,
  });
  await page.goto("/?chat=agent");
  await expect(page.getByRole("alert")).toContainText("Couldn’t connect to Vataha");
  const retry = page.getByRole("button", { name: "Try again" });
  await retry.focus();
  await retry.press("Enter");
  await expect(page.getByText("What should the crew do?")).toBeVisible();
  await expect(page).toHaveURL(/\?chat=agent$/);
});
