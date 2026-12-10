import { expect, test, type WebSocketRoute } from "@playwright/test";
import { openApp } from "./support";

test("the sidebar says when the core cannot be reached, and stops once it can", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let coreDown = false;
  const open: WebSocketRoute[] = [];
  // Every live connection passes through here, so "the core stopped" can be staged:
  // drop the open socket and refuse new ones until the core is "back".
  await page.routeWebSocket("**/ws", (ws) => {
    if (coreDown) {
      ws.close({ code: 1006 });
      return;
    }
    ws.connectToServer();
    open.push(ws);
  });

  await openApp(page, "/board");
  const indicator = page.getByTestId("connection-indicator");
  await expect.poll(() => open.length).toBeGreaterThan(0);
  await expect(indicator).toHaveCount(0);

  coreDown = true;
  for (const ws of open.splice(0)) await ws.close({ code: 1006 });
  await expect(indicator).toBeVisible();
  await expect(indicator).toHaveAccessibleName(/reconnecting/);
  await expect(indicator).toContainText("Can't reach Vataha");

  coreDown = false;
  await expect(indicator).toHaveCount(0, { timeout: 15_000 });
});
