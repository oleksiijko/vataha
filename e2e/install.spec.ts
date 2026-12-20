import { join } from "node:path";
import { expect, test, type WebSocketRoute } from "@playwright/test";
import type { AdapterProgress } from "../src/shared/adapter-install";
import { clientFrameSchema, type Engine } from "../src/shared/contracts";
import { openApp, SAMPLE } from "./support";
import { ENGINE, openTask } from "./task-fixtures";

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 390]) {
    for (const surface of ["settings", "task"] as const) {
      test(`adapter download and retry: ${surface} ${theme} ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.emulateMedia({ reducedMotion: "reduce" });
        if (!ENGINE.status) throw new Error("Missing fixture engine status");
        let engine: Engine = {
          ...ENGINE,
          status: { ...ENGINE.status, installed: false, problem: "Adapter needed" },
          adapter: {
            state: "missing",
            message: "Claude Code adapter not downloaded yet (≈10 MB)",
            receivedBytes: 0,
            totalBytes: null,
          },
        };
        let socket: WebSocketRoute | undefined;
        await page.routeWebSocket("**/ws", (connection) => {
          socket = connection;
          connection.onMessage((message) => {
            const frame = clientFrameSchema.parse(JSON.parse(String(message)));
            if (frame.t === "auth") connection.send(JSON.stringify({ t: "ready" }));
            if (frame.t === "watch.task")
              connection.send(JSON.stringify({ ...frame, t: "task.watched" }));
          });
        });
        await page.route("**/api/engines", (route) => route.fulfill({ json: [engine] }));
        let downloads = 0;
        await page.route(`**/api/engines/${engine.id}/adapter`, (route) => {
          downloads++;
          return route.fulfill({ json: engine });
        });
        if (surface === "task") {
          await openTask(page, { engine, theme, task: { status: "todo" } });
          await expect(page.getByRole("region", { name: "Conversation" })).toBeVisible();
        } else {
          await openApp(page, "/settings?section=engines", {
            theme,
            state: { ...SAMPLE, engines: [engine] },
          });
          await page.getByRole("article", { name: engine.label }).getByRole("button").click();
        }
        const download = page.getByRole("button", { name: "Download", exact: true });
        await expect(download).toBeVisible();
        expect(downloads).toBe(0);
        await download.click();
        await expect.poll(() => downloads).toBe(1);
        const publish = (adapter: AdapterProgress) => {
          if (!socket) throw new Error("Missing live connection");
          engine = { ...engine, adapter };
          socket.send(JSON.stringify({ t: "engine.updated", engine }));
        };
        publish({
          state: "downloading",
          message: "Downloading adapter files (1/1)",
          receivedBytes: 5_000_000,
          totalBytes: 10_000_000,
        });
        await expect(page.getByRole("progressbar")).toHaveAttribute("value", "5000000");
        await expect(download).toBeHidden();
        publish({
          state: "error",
          message: "Integrity check failed. Retry the download.",
          receivedBytes: 0,
          totalBytes: null,
        });
        const retry = page.getByRole("button", { name: "Retry", exact: true });
        await expect(retry).toBeVisible();
        if (process.env.VATAHA_SHOTS_DIR) {
          await page.screenshot({
            path: join(process.env.VATAHA_SHOTS_DIR, `adapter-${surface}-${theme}-${width}.png`),
          });
        }
        await retry.focus();
        await page.keyboard.press("Enter");
        await expect.poll(() => downloads).toBe(2);
        publish({
          state: "ready",
          message: "Adapter downloaded",
          receivedBytes: 0,
          totalBytes: null,
        });
        await expect(retry).toBeHidden();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
      });
    }
  }
}
