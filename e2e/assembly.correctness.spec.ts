import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { clientFrameSchema, itemSchema } from "../src/shared/contracts";
import { itemFactory } from "../src/web/app/preview/sample-transcript";
import { openTask } from "./task-fixtures";

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 390]) {
    test(`Delivery review only offers saved-input decisions ${theme} ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
      await page.routeWebSocket("**/ws", (socket) =>
        socket.onMessage((message) => {
          if (clientFrameSchema.parse(JSON.parse(String(message))).t === "auth")
            socket.send(JSON.stringify({ t: "ready" }));
        }),
      );
      const item = itemFactory(Date.now());
      const question = itemSchema.parse({
        ...item("question", {
          requestId: "delivery-review",
          text: "Delivery of this message was not confirmed. It may already have started work. Resending can repeat that work.\n\nSaved input",
          options: ["Resend message", "Discard message"],
          status: "pending",
          answer: null,
          agentWaiting: false,
        }),
        purpose: "delivery_review",
      });
      const posted: unknown[] = [];
      await page.route("**/api/questions/delivery-review/answer", async (route) => {
        posted.push(route.request().postDataJSON());
        await route.fulfill({ json: { ok: true } });
      });
      await openTask(page, {
        task: {
          status: "needs_you",
          attention: { kind: "question", detail: "Review message delivery" },
        },
        items: [question],
        theme,
      });
      const card = page.getByTestId("request-card");
      await expect(card).toContainText("Review message delivery");
      await expect(card.getByRole("button")).toHaveCount(2);
      await expect(page.getByRole("textbox")).toHaveCount(0);
      await expect(card).not.toContainText("type your own answer");
      await expect(card).not.toContainText("sent to the agent");
      if (process.env.VATAHA_SHOTS) {
        mkdirSync(process.env.VATAHA_SHOTS, { recursive: true });
        await page.screenshot({
          path: join(process.env.VATAHA_SHOTS, `delivery-review-${theme}-${width}.png`),
        });
      }
      await card.getByRole("button", { name: /Discard message/ }).focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => posted).toEqual([{ answer: "Discard message" }]);
    });
  }
