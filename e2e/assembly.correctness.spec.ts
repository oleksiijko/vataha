import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { adoptAssemblyBranchSchema, clientFrameSchema, itemSchema } from "../src/shared/contracts";
import { itemFactory } from "../src/web/app/preview/sample-transcript";
import { ASSEMBLY_ID, assemblyFixture, landing, partId, serveAssembly } from "./assembly-fixtures";
import { openTask } from "./task-fixtures";

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 390]) {
    test(`Finish freezes its consent snapshot ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
      const h = await serveAssembly(page, assemblyFixture(["landed"]));
      let submitted: unknown = null;
      await page.route(`**/api/assemblies/${ASSEMBLY_ID}/finish`, (route) => {
        if (route.request().method() === "GET") return route.fallback();
        submitted = route.request().postDataJSON();
        return route.fulfill({
          status: 409,
          json: { error: "The checkout changed. Review again." },
        });
      });
      await h.open(undefined, theme);
      await page.getByRole("button", { name: "Finish", exact: true }).click();
      await page.getByRole("button", { name: "Merge into main locally", exact: true }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText("Merge 7 commits");
      const nextTip = "d".repeat(40);
      h.send({
        t: "assembly.updated",
        assembly: h.update({
          verifiedTip: nextTip,
          tipCheck: { ...h.fixture.assembly.tipCheck, sha: nextTip },
        }),
      });
      await expect(dialog).toContainText("The integration changed");
      await expect(
        dialog.getByRole("button", { name: "Merge locally", exact: true }),
      ).toBeDisabled();
      expect(submitted).toBeNull();
      if (process.env.VATAHA_SHOTS) {
        mkdirSync(process.env.VATAHA_SHOTS, { recursive: true });
        await page.screenshot({
          path: join(process.env.VATAHA_SHOTS, `finish-frozen-${theme}-${width}.png`),
        });
      }
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Merge into main locally", exact: true }).click();
      await dialog.getByRole("button", { name: "Merge locally", exact: true }).click();
      await expect.poll(() => submitted).toEqual({ way: "merge", expectedTip: nextTip });
    });

    test(`Adopt branch reviews a frozen branch and HEAD ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
      const fixture = assemblyFixture(["unlanded"]);
      const part = fixture.assembly.parts[0];
      if (!part) throw new Error("Missing part");
      part.lastLanding = landing(40, { status: "refused", refusalReason: "branch_drift" });
      const h = await serveAssembly(page, fixture);
      let branch = "reviewed-branch";
      let head = "e".repeat(40);
      let posted: unknown = null;
      await page.route(`**/parts/${partId(0)}/adopt-branch`, (route) => {
        if (route.request().method() === "GET")
          return route.fulfill({
            json: adoptAssemblyBranchSchema.parse({
              expectedRevision: h.fixture.assembly.revision,
              expectedTip: h.fixture.assembly.verifiedTip,
              expectedBranch: branch,
              partHead: head,
            }),
          });
        posted = adoptAssemblyBranchSchema.parse(route.request().postDataJSON());
        return route.fulfill({ status: 409, json: { error: "The branch changed. Review again." } });
      });
      await h.open(undefined, theme);
      const open = async () => {
        await page.getByRole("button", { name: "Actions for API contracts", exact: true }).click();
        await page.getByRole("menuitem", { name: "Adopt branch", exact: true }).click();
      };
      await open();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText(branch);
      await expect(dialog).toContainText(head);
      if (process.env.VATAHA_SHOTS) {
        mkdirSync(process.env.VATAHA_SHOTS, { recursive: true });
        await page.screenshot({
          path: join(process.env.VATAHA_SHOTS, `adopt-branch-${theme}-${width}.png`),
        });
      }
      branch = "new-branch";
      head = "f".repeat(40);
      h.send({ t: "assembly.updated", assembly: h.update() });
      await expect(dialog).toContainText("The integration changed");
      await expect(dialog).toContainText("reviewed-branch");
      await expect(
        dialog.getByRole("button", { name: "Adopt branch", exact: true }),
      ).toBeDisabled();
      expect(posted).toBeNull();
      await page.keyboard.press("Escape");
      await open();
      await expect(dialog).toContainText(branch);
      await dialog.getByRole("button", { name: "Adopt branch", exact: true }).click();
      await expect
        .poll(() => posted)
        .toMatchObject({
          expectedBranch: branch,
          partHead: head,
          expectedRevision: h.fixture.assembly.revision,
        });
    });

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
      await expect(card.getByRole("textbox")).toHaveCount(0);
      await expect(page.getByRole("combobox", { name: "Message", exact: true })).toBeEditable();
      await expect(page.getByRole("button", { name: "Send message", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Save for later", exact: true })).toBeVisible();
      await expect(page.getByText("Answer the request above to send messages.")).toBeVisible();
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
