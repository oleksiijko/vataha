import { expect, type Page, test } from "@playwright/test";
import {
  adoptAssemblyBranchSchema,
  approveAssemblyPartSchema,
  assemblyPartPatchSchema,
  assemblyPatchSchema,
  assemblySchema,
  changesSchema,
  errorBodySchema,
  finishAssemblySchema,
  finishPreviewSchema,
  landingsPageSchema,
  newAssemblySchema,
  taskSchema,
  updateAssemblyBaseSchema,
} from "../src/shared/contracts";
import { ASSEMBLY_PARTS_MAX, CONTRACT_MAX } from "../src/shared/limits";
import {
  ASSEMBLY_ID,
  assemblyFixture,
  landing,
  PART_TITLES,
  partId,
  SOURCE_ID,
  serveAssembly,
} from "./assembly-fixtures";
import { CHANGES } from "./task-fixtures";

async function more(page: Page, action: string) {
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}
async function partMenu(page: Page, action: string, index = 0) {
  await page.getByRole("button", { name: `Actions for ${PART_TITLES[index]}` }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

test("every derived state, waiting and blocked reasons, dropped lines and verified tip", async ({
  page,
}) => {
  const harness = await serveAssembly(page);
  harness.fixture.assembly.parts[1]?.checkOutputs.push("coverage/");
  harness.fixture.assembly.overlaps.push({
    partA: partId(0),
    partB: partId(1),
    path: "src/api.ts",
    at: 1,
  });
  await harness.open();
  const labels = [
    "Landed",
    "Working",
    "Waiting",
    "Landing",
    "Conflict",
    "Checks failed",
    "Held",
    "Blocked",
    "Excluded",
    "Queued",
    "To do",
    "Not landed",
  ];
  for (const [index, label] of labels.entries()) {
    await expect(page.getByTestId(`part-${partId(index)}`)).toContainText(label);
    await expect(page.getByTestId(`part-${partId(index)}`)).toContainText("commits not landed");
  }
  await expect(page.getByText("Waiting for Activity feed")).toBeVisible();
  await expect(page.getByTestId(`part-${partId(7)}`)).toContainText("Legacy styles was removed");
  const held = page.getByTestId(`part-${partId(6)}`);
  await expect(held).toContainText("return restoreFocus(previous);");
  await expect(held.getByRole("link", { name: "API contracts" })).toBeVisible();
  await expect(page.getByText("The check command leaves")).toContainText("coverage/");
  await expect(page.getByText(/both change/)).toContainText("src/api.ts");
  await expect(page.getByRole("heading", { name: "Verified tip" })).toBeVisible();
  await expect(page.getByText("Checks passed", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Finish", exact: true })).toBeDisabled();
  const state = held.getByText("Held", { exact: true });
  await state.focus();
  await expect(page.getByRole("tooltip")).toContainText("Integration needs your decision");
});

for (const action of [
  "land",
  "exclude",
  "approve",
  "reland",
  "adopt-branch",
  "start-anyway",
] as const) {
  for (const refused of [false, true]) {
    test(`${action}: ${refused ? "refusal preserves the core sentence" : "success follows the answer without a frame"}`, async ({
      page,
    }) => {
      const fixture = assemblyFixture([
        action === "approve" ? "held" : action === "start-anyway" ? "blocked" : "unlanded",
      ]);
      const part = fixture.assembly.parts[0];
      if (!part) throw new Error("missing part");
      if (["reland", "adopt-branch"].includes(action))
        part.lastLanding = landing(40, {
          status: "refused",
          refusalReason: action === "reland" ? "rewritten_history" : "branch_drift",
          detail:
            "Your work is on `feat/feed`, not your task branch; switch back or ask me to adopt it.",
        });
      const harness = await serveAssembly(page, fixture);
      const reason = `Cannot ${action}: run \`git status\` in the part's folder first.`;
      await page.route(`**/parts/${part.taskId}/${action}`, async (route) => {
        if (action === "adopt-branch" && route.request().method() === "GET")
          return route.fulfill({
            json: adoptAssemblyBranchSchema.parse({
              expectedRevision: harness.fixture.assembly.revision,
              expectedTip: harness.fixture.assembly.verifiedTip,
              expectedBranch: "reviewed-branch",
              partHead: "e".repeat(40),
            }),
          });
        expect(route.request().method()).toBe("POST");
        if (["land", "reland", "start-anyway"].includes(action))
          expect(updateAssemblyBaseSchema.parse(route.request().postDataJSON())).toEqual({
            expectedRevision: harness.fixture.assembly.revision,
            expectedTip: harness.fixture.assembly.verifiedTip,
          });
        if (action === "adopt-branch")
          expect(adoptAssemblyBranchSchema.parse(route.request().postDataJSON())).toEqual({
            expectedRevision: harness.fixture.assembly.revision,
            expectedTip: harness.fixture.assembly.verifiedTip,
            expectedBranch: "reviewed-branch",
            partHead: "e".repeat(40),
          });
        if (action === "approve")
          expect(approveAssemblyPartSchema.parse(route.request().postDataJSON())).toEqual({
            landingId: part.lastLanding?.id,
            partHead: part.lastLanding?.partHead,
          });
        if (refused)
          return route.fulfill({ status: 409, json: errorBodySchema.parse({ error: reason }) });
        const returned = harness.update({
          parts: [
            {
              ...part,
              state:
                action === "exclude"
                  ? "excluded"
                  : action === "start-anyway"
                    ? "working"
                    : action === "adopt-branch"
                      ? "unlanded"
                      : "queued",
              lastLanding: ["land", "approve", "reland"].includes(action)
                ? landing(200, {
                    status: "queued",
                    startedAt: null,
                    endedAt: null,
                    tipAfter: null,
                    partHead: null,
                  })
                : null,
              removedDependencies: [],
              waitingFor: [],
              excluded: action === "exclude",
              pendingCommits: action === "start-anyway" ? 0 : part.pendingCommits,
            },
          ],
        });
        await route.fulfill({ json: returned });
      });
      await harness.open();
      if (action === "approve")
        await page.getByRole("button", { name: "Approve resolution" }).click();
      else if (action === "start-anyway")
        await page.getByRole("button", { name: "Start anyway" }).click();
      else
        await partMenu(
          page,
          {
            land: "Land now",
            exclude: "Exclude part…",
            reland: "Re-land",
            "adopt-branch": "Adopt branch",
          }[action],
        );
      if (action === "adopt-branch") {
        const confirm = page.getByRole("alertdialog");
        await expect(confirm).toContainText("reviewed-branch");
        await confirm.getByRole("button", { name: "Adopt branch", exact: true }).click();
      }
      if (action === "exclude") {
        const confirm = page.getByRole("alertdialog");
        await expect(confirm).toContainText("what it already landed stays");
        await confirm.getByRole("button", { name: "Exclude part", exact: true }).click();
      }
      if (refused) {
        const alert =
          action === "exclude" || action === "adopt-branch"
            ? page.getByRole("alertdialog")
            : page.getByTestId(`part-${part.taskId}`);
        await expect(alert).toContainText(`Cannot ${action}: run`);
        await expect(alert.locator("code").filter({ hasText: "git status" })).toBeVisible();
        await expect(alert.getByRole("button", { name: "Copy “git status”" })).toBeVisible();
      } else {
        await expect(page.getByTestId(`part-${part.taskId}`)).toContainText(
          action === "exclude"
            ? "Excluded"
            : action === "start-anyway"
              ? "Working"
              : action === "adopt-branch"
                ? "Not landed"
                : "Queued",
        );
        await expect(page.getByRole("button", { name: "Finish", exact: true })).toBeEnabled({
          enabled: action === "exclude",
        });
      }
    });
  }
}

for (const refused of [false, true])
  test(`remove a dependency ${refused ? "refused" : "keeps the other dependencies"}`, async ({
    page,
  }) => {
    const harness = await serveAssembly(page, assemblyFixture(["blocked", "todo"]));
    await page.route(`**/parts/${partId(0)}`, (route) => {
      expect(assemblyPartPatchSchema.parse(route.request().postDataJSON())).toEqual({
        dependsOn: [partId(1)],
        expectedRevision: harness.fixture.assembly.revision,
      });
      if (refused)
        return route.fulfill({
          status: 409,
          json: errorBodySchema.parse({ error: "This part already started; stop it first." }),
        });
      return route.fulfill({
        json: harness.update({
          parts: harness.fixture.assembly.parts.map((part) =>
            part.taskId === partId(0)
              ? {
                  ...part,
                  state: "waiting",
                  removedDependencies: [],
                  dependsOn: [partId(1)],
                  waitingFor: [partId(1)],
                }
              : part,
          ),
        }),
      });
    });
    await harness.open();
    await page.getByRole("button", { name: /Remove dependency/ }).click();
    if (refused)
      await expect(page.getByRole("alert")).toContainText(
        "This part already started; stop it first.",
      );
    else await expect(page.getByTestId(`part-${partId(0)}`)).toContainText("Waiting");
  });

test("Pause, refusal, Resume and base update outcome", async ({ page }) => {
  const harness = await serveAssembly(page, assemblyFixture(["unlanded"]));
  let reject = true;
  await page.route(`**/api/assemblies/${ASSEMBLY_ID}`, (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    if (reject)
      return route.fulfill({
        status: 409,
        json: errorBodySchema.parse({ error: "The integration is finishing; wait for it." }),
      });
    const patch = assemblyPatchSchema.parse(route.request().postDataJSON());
    expect(patch.expectedRevision).toBe(harness.fixture.assembly.revision);
    if (patch.paused === undefined) throw new Error("wrong patch");
    return route.fulfill({ json: harness.update({ paused: patch.paused }) });
  });
  await harness.open();
  await more(page, "Pause integration");
  await expect(page.getByText("The integration is finishing; wait for it.")).toBeVisible();
  reject = false;
  await more(page, "Pause integration");
  await expect(page.getByText("Integration paused", { exact: true })).toBeVisible();
  await more(page, "Resume integration");
  await expect(page.getByText("Integration paused", { exact: true })).toBeHidden();
  await page.route(`**/assemblies/${ASSEMBLY_ID}/update-base`, (route) =>
    route.fulfill({
      status: 409,
      json: errorBodySchema.parse({
        error: "The project folder is dirty; commit your changes first.",
      }),
    }),
  );
  await more(page, "Update from main");
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Update from main", exact: true })
    .click();
  await expect(
    page.getByText("The project folder is dirty; commit your changes first."),
  ).toBeVisible();
  await page.route(`**/assemblies/${ASSEMBLY_ID}/update-base`, (route) =>
    route.fulfill({ json: harness.update() }),
  );
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Update from main", exact: true })
    .click();
  await expect(page.getByRole("alertdialog")).toBeHidden();
  harness.send({
    t: "landing.updated",
    landing: landing(500, {
      kind: "base",
      partId: null,
      partTitle: "",
      status: "checks_failed",
      detail: "Base checks fail; the integration branch did not move.",
    }),
  });
  await expect(page.getByTestId("landing-500")).toContainText(
    "Base checks fail; the integration branch did not move.",
  );
});

test("contract cap, PATCH, refusal and concurrent edit warning", async ({ page }) => {
  const harness = await serveAssembly(page);
  let refused = true;
  await page.route(`**/api/assemblies/${ASSEMBLY_ID}`, (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    if (refused)
      return route.fulfill({
        status: 409,
        json: errorBodySchema.parse({ error: "The contract is locked while finishing." }),
      });
    const body = assemblyPatchSchema.parse(route.request().postDataJSON());
    if (body.contract === undefined) throw new Error("wrong contract");
    expect(body).toEqual({
      contract: body.contract,
      expectedRevision: harness.fixture.assembly.revision,
    });
    return route.fulfill({ json: harness.update({ contract: body.contract }) });
  });
  await harness.open();
  await page.getByRole("tab", { name: "Contract", exact: true }).click();
  const field = page.getByRole("textbox", { name: "Contract" });
  await expect(field).toHaveAttribute("maxlength", String(CONTRACT_MAX));
  await field.fill("New ownership rules");
  await page.getByRole("button", { name: "Save contract" }).click();
  await expect(page.getByRole("alert")).toContainText("The contract is locked while finishing.");
  refused = false;
  await page.getByRole("button", { name: "Save contract" }).click();
  await expect(page.getByText("Contract saved.")).toBeVisible();
  await field.fill("Unsaved local words");
  await page.getByRole("tab", { name: "Combined changes", exact: true }).click();
  await page.getByRole("tab", { name: "Contract", exact: true }).click();
  await expect(field).toHaveValue("Unsaved local words");
  harness.send({
    t: "assembly.updated",
    assembly: harness.update({ contract: "Changed in another window" }),
  });
  await expect(field).toHaveValue("Unsaved local words");
  await expect(page.getByRole("button", { name: "Save contract" })).toBeDisabled();
  await page.getByRole("button", { name: "Reload contract" }).click();
  await expect(field).toHaveValue("Changed in another window");
  await expect(page.getByText("Running parts get the change at their next turn.")).toBeVisible();
});

for (const status of ["passed", "failed", "running", "none"] as const)
  test(`tip checks ${status}`, async ({ page }) => {
    const fixture = assemblyFixture(["landed"]);
    fixture.assembly.tipCheck.status = status;
    if (status === "none") fixture.assembly.checksMode = "none";
    const harness = await serveAssembly(page, fixture);
    await harness.open();
    const label = {
      passed: "Checks passed",
      failed: "Checks failed",
      running: "Checks running",
      none: "Not checked",
    }[status];
    await expect(page.getByText(label, { exact: true })).toBeVisible();
    if (status === "none")
      await expect(
        page.getByText("No check command — combined code is merged but not verified."),
      ).toHaveCount(1);
  });

test("landing pagination, failed older page, output cap, stale frames and removal", async ({
  page,
}) => {
  const fixture = assemblyFixture(["landed"]);
  fixture.log = Array.from({ length: 35 }, (_, index) => landing(100 - index));
  fixture.log[0] = landing(100, {
    checkTail: `${"x".repeat(10000)}\nlast output`,
    conflictFiles: ["src/conflict.ts"],
    detail: "Combined checks need attention.",
  });
  const harness = await serveAssembly(page, fixture);
  await harness.open();
  await expect(page.getByTestId("landing-100")).toBeVisible();
  const newest = page.getByTestId("landing-100");
  await newest.getByText("Check output", { exact: true }).click();
  await expect(newest.locator("pre")).toContainText("last output");
  await expect(newest.getByText("Last 8,192 bytes")).toBeVisible();
  await newest.getByText("Conflict files · 1").click();
  await expect(newest.getByText("src/conflict.ts")).toBeVisible();
  await page.route("**/landings?before=71&limit=30", (route) =>
    route.fulfill({
      status: 409,
      json: errorBodySchema.parse({ error: "The log is being recovered. Try again." }),
    }),
  );
  await page.getByRole("button", { name: "Load earlier landings" }).click();
  await expect(page.getByRole("alert")).toContainText("The log is being recovered. Try again.");
  await page.unroute("**/landings?before=71&limit=30");
  await page.getByRole("button", { name: "Load earlier landings" }).click();
  await expect(page.getByTestId("landing-66")).toBeAttached();
  await expect(page.getByRole("button", { name: "Load earlier landings" })).toBeHidden();
  harness.send({
    t: "landing.updated",
    landing: landing(200, { status: "landed", endedAt: 1000, startedAt: 900, createdAt: 800 }),
  });
  harness.send({
    t: "landing.updated",
    landing: landing(200, { status: "running", endedAt: null, startedAt: 900, createdAt: 800 }),
  });
  harness.send({
    t: "landing.updated",
    landing: landing(200, { status: "queued", endedAt: null, startedAt: null, createdAt: 800 }),
  });
  await expect(page.getByTestId("landing-200")).toContainText("Landed");
  const old = structuredClone(fixture.assembly);
  harness.send({ t: "assembly.updated", assembly: harness.update({ paused: true }) });
  harness.send({ t: "assembly.updated", assembly: old });
  await expect(page.getByText("Integration paused", { exact: true })).toBeVisible();
  harness.send({ t: "task.removed", taskId: ASSEMBLY_ID });
  await expect(page.getByRole("heading", { name: "Task not found" })).toBeVisible();
});

for (const reason of [
  "Update from base first.",
  "The project checkout is dirty.",
  "Switch the project checkout to main first.",
  "A task is working in the project folder.",
])
  test(`Finish preview refusal: ${reason}`, async ({ page }) => {
    const fixture = assemblyFixture(["landed", "excluded"]);
    fixture.preview.merge.blocked = reason;
    const harness = await serveAssembly(page, fixture);
    await harness.open();
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Finish integration" });
    await expect(dialog).toContainText(reason);
    await expect(dialog.getByRole("button", { name: "Merge into main locally" })).toBeDisabled();
  });

for (const refused of [false, true])
  test(`Finish local merge ${refused ? "refusal" : "success"}`, async ({ page }) => {
    const harness = await serveAssembly(page, assemblyFixture(["landed"]));
    await page.route(`**/assemblies/${ASSEMBLY_ID}/finish`, (route) => {
      if (route.request().method() === "GET") return route.fallback();
      expect(finishAssemblySchema.parse(route.request().postDataJSON())).toEqual({
        way: "merge",
        expectedTip: harness.fixture.assembly.verifiedTip,
      });
      if (refused)
        return route.fulfill({
          status: 409,
          json: errorBodySchema.parse({ error: "The base moved. Update from base first." }),
        });
      harness.fixture.card.status = "done";
      return route.fulfill({ json: harness.update() });
    });
    await harness.open();
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await page.getByRole("button", { name: "Merge into main locally" }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText("7 commits");
    await expect(confirm).toContainText("vataha/feed-integration");
    await expect(confirm).toContainText("main");
    await confirm.getByRole("button", { name: "Merge locally" }).click();
    if (refused) await expect(confirm).toContainText("The base moved. Update from base first.");
    else {
      await expect(confirm).toBeHidden();
      await expect(page.getByText("Integration finished", { exact: true })).toBeVisible();
    }
  });

test("pull request edits and the core's temporary refusal", async ({ page }) => {
  const harness = await serveAssembly(page, assemblyFixture(["landed"]));
  await page.route(`**/assemblies/${ASSEMBLY_ID}/finish`, (route) => {
    if (route.request().method() === "GET") return route.fallback();
    expect(finishAssemblySchema.parse(route.request().postDataJSON())).toEqual({
      way: "pull_request",
      expectedTip: harness.fixture.assembly.verifiedTip,
      title: "Activity feed",
      body: "Reviewed contract and landings.",
    });
    return route.fulfill({
      status: 409,
      json: errorBodySchema.parse({ error: "Pull requests come with the git stream" }),
    });
  });
  await harness.open();
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await page.getByRole("tab", { name: "Pull request", exact: true }).click();
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Activity feed");
  await page
    .getByRole("textbox", { name: "Body", exact: true })
    .fill("Reviewed contract and landings.");
  await page.getByRole("button", { name: "Open pull request" }).click();
  await expect(page.getByRole("dialog")).toContainText("Pull requests come with the git stream");
});

test("board groups parts, filters by part, hides flow children and keeps collapse keyboard accessible", async ({
  page,
}) => {
  const fixture = assemblyFixture(["landed", "conflict"]);
  fixture.state.tasks.push(
    { ...fixture.source, id: "tsk000009001", kind: "flow", title: "Release flow" },
    {
      ...fixture.source,
      id: "tsk000009002",
      parentTaskId: "tsk000009001",
      title: "Hidden flow child",
    },
  );
  const harness = await serveAssembly(page, fixture);
  await harness.open("/board");
  const card = page.getByTestId("task-card").filter({ hasText: "Ship the activity feed" });
  await expect(card).toContainText("1 of 2 landed");
  await expect(card).toContainText("Integration needs you");
  await expect(page.getByTestId("task-card").filter({ hasText: "Hidden flow child" })).toHaveCount(
    0,
  );
  const group = card.locator("..", { has: card }).locator("..");
  const summary = page.locator("summary").filter({ hasText: /^Parts$/ });
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("task-card").filter({ hasText: "API contracts" })).toBeHidden();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("task-card").filter({ hasText: "API contracts" })).toBeVisible();
  await card.hover();
  await expect(page.locator('[data-slot="hover-card-content"]')).toContainText("Activity feed");
  await expect(page.locator('[data-slot="hover-card-content"]')).toContainText("Conflict");
  await page.getByRole("searchbox", { name: "Filter tasks" }).fill("API contracts");
  await expect(card).toBeVisible();
  await expect(page.getByTestId("task-card").filter({ hasText: "API contracts" })).toBeVisible();
  await expect(group).toBeAttached();
});

test("Inbox landing reasons link to the part; completed integration offers Finish", async ({
  page,
}) => {
  const fixture = assemblyFixture(["held"]);
  const harness = await serveAssembly(page, fixture);
  await harness.open("/inbox");
  const group = page.locator('[data-inbox-group="integration"]');
  await expect(group).toContainText("Integration needs you");
  await expect(group).toContainText("This resolution drops lines");
  await expect(group.getByRole("link", { name: "Open part", exact: true })).toHaveAttribute(
    "href",
    `/tasks/${partId(0)}`,
  );
  harness.send({
    t: "assembly.updated",
    assembly: harness.update({
      parts: fixture.assembly.parts.map((part) => ({
        ...part,
        state: "landed",
        pendingCommits: 0,
      })),
    }),
  });
  const heldTask = fixture.state.tasks[2];
  if (!heldTask) throw new Error("held task missing");
  harness.send({
    t: "task.updated",
    task: { ...heldTask, status: "review", attention: null, updatedAt: Date.now() },
  });
  await expect(page.locator('[data-inbox-group="finish"]')).toContainText(
    "Every part has landed or been excluded.",
  );
  await page.getByRole("link", { name: "Finish", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Finish integration" })).toBeVisible();
});

test("split validates prompts, cycles, self-dependency choices and the cap; submits the chosen agents", async ({
  page,
}) => {
  const harness = await serveAssembly(page);
  await harness.open(`/tasks/${SOURCE_ID}`);
  await more(page, "Split into parts…");
  const dialog = page.getByRole("dialog", { name: "Split into parts" });
  await expect(dialog).toContainText("The source task stays as it is.");
  await dialog.getByRole("button", { name: "Create integration" }).click();
  await expect(dialog.locator('[aria-invalid="true"]').first()).toBeFocused();
  const rows = dialog.getByTestId("draft-part");
  await rows.nth(0).getByRole("textbox", { name: "Title · optional", exact: true }).fill("Backend");
  await rows
    .nth(1)
    .getByRole("textbox", { name: "Title · optional", exact: true })
    .fill("Frontend");
  await rows.nth(0).getByRole("textbox", { name: "Prompt" }).fill("Implement the API.");
  await rows.nth(1).getByRole("textbox", { name: "Prompt" }).fill("Implement the UI.");
  await expect(rows.nth(0).getByRole("checkbox", { name: "Backend" })).toHaveCount(0);
  await rows.nth(0).getByRole("checkbox", { name: "Frontend" }).check();
  await rows.nth(1).getByRole("checkbox", { name: "Backend" }).check();
  await dialog.getByRole("button", { name: "Create integration" }).click();
  await expect(dialog).toContainText("These parts wait for each other");
  await rows.nth(0).getByRole("checkbox", { name: "Frontend" }).uncheck();
  for (let count = 2; count < ASSEMBLY_PARTS_MAX; count++)
    await dialog.getByRole("button", { name: "Add part", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Limit of 12 parts" })).toBeDisabled();
  for (let count = ASSEMBLY_PARTS_MAX; count > 2; count--)
    await dialog.getByRole("button", { name: `Remove part ${count}`, exact: true }).click();
  await rows.nth(1).getByRole("combobox", { name: "Agent" }).click();
  const chosen = harness.fixture.state.agents[1];
  if (!chosen) throw new Error("second agent missing");
  await page.getByRole("option", { name: chosen.name, exact: true }).click();
  await page.route("**/api/assemblies", (route) => {
    const body = newAssemblySchema.parse(route.request().postDataJSON());
    expect(body.sourceTaskId).toBe(SOURCE_ID);
    expect(body.parts).toHaveLength(2);
    expect(body.parts[1]?.agentId).toBe(chosen.id);
    expect(body.parts[1]?.dependsOn).toEqual(["part-1"]);
    expect(body.start).toBe(false);
    return route.fulfill({ status: 201, json: assemblySchema.parse(harness.fixture.assembly) });
  });
  await dialog.getByRole("button", { name: "Create integration" }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${ASSEMBLY_ID}$`));
  expect(harness.fixture.source.archivedAt).toBeNull();
});

test("split keeps the draft and shows a refused base in the core's words", async ({ page }) => {
  const harness = await serveAssembly(page);
  await page.route("**/api/assemblies", (route) =>
    route.fulfill({
      status: 409,
      json: errorBodySchema.parse({
        error: "Choose a local branch; `origin/main` is a remote branch.",
      }),
    }),
  );
  await harness.open(`/tasks/${SOURCE_ID}`);
  await more(page, "Split into parts…");
  const dialog = page.getByRole("dialog", { name: "Split into parts" });
  await dialog.getByRole("button", { name: "Remove part 2" }).click();
  await expect(dialog.getByRole("button", { name: "Remove part 1" })).toBeFocused();
  await dialog.getByRole("textbox", { name: "Prompt" }).fill("Keep this draft.");
  await dialog.getByRole("textbox", { name: "Base branch" }).fill("origin/main");
  await dialog.getByRole("button", { name: "Create integration" }).click();
  await expect(dialog).toContainText("Choose a local branch;");
  await expect(dialog.locator("code")).toHaveText("origin/main");
  await expect(dialog.getByRole("alert")).toBeFocused();
  // Wait for the previous focus tooltip's exit; Escape belongs to the topmost layer.
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "More actions", exact: true })).toBeFocused();
  await more(page, "Split into parts…");
  await expect(dialog.getByRole("textbox", { name: "Prompt" })).toHaveValue("Keep this draft.");
});

test("empty and failed landing log recover; Combined changes reuses the card's diff", async ({
  page,
}) => {
  const fixture = assemblyFixture([]);
  const harness = await serveAssembly(page, fixture);
  await page.route("**/landings?limit=30", (route) =>
    route.fulfill({
      status: 409,
      json: errorBodySchema.parse({ error: "The landing log is unavailable. Try again." }),
    }),
  );
  await harness.open();
  await expect(page.getByText("No parts remain in this integration.")).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("The landing log is unavailable.");
  await page.unroute("**/landings?limit=30");
  await page.getByRole("button", { name: "Read the log again" }).click();
  await expect(page.getByText("No landings yet. Completed parts land here.")).toBeVisible();
  await page.getByRole("tab", { name: "Combined changes" }).click();
  await page.getByRole("button", { name: /Modified:.*paginate.ts/ }).click();
  await expect(
    page.getByRole("figure", { name: "Changes to src/audit/paginate.ts" }),
  ).toBeVisible();
});

for (const theme of ["light", "dark"] as const)
  test(`390 px, ${theme}: no overflow, keyboard tabs and dialog focus return`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const harness = await serveAssembly(page);
    await harness.open(undefined, theme);
    await expect(page.getByRole("tab", { name: "Integration", exact: true })).toBeVisible();
    expect(
      await page
        .getByRole("tabpanel")
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    harness.send({
      t: "assembly.updated",
      assembly: harness.update({
        parts: harness.fixture.assembly.parts.map((part) => ({ ...part, state: "landed" })),
      }),
    });
    const finish = page.getByRole("button", { name: "Finish", exact: true });
    await expect(finish).toBeEnabled();
    await finish.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(finish).toBeFocused();
    await page.getByRole("tab", { name: "Integration", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: "Combined changes" })).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("textbox", { name: "Contract" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });

test("frames received during detail and log reads survive older HTTP answers", async ({ page }) => {
  const harness = await serveAssembly(page, assemblyFixture(["landed"]));
  const oldAssembly = structuredClone(harness.fixture.assembly);
  const queued = landing(700, { status: "queued", startedAt: null, endedAt: null });
  let release: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  await page.route(`**/api/assemblies/${ASSEMBLY_ID}`, async (route) => {
    requests++;
    await held;
    await route.fulfill({ json: assemblySchema.parse(oldAssembly) });
  });
  await page.route("**/landings?limit=30", async (route) => {
    requests++;
    await held;
    await route.fulfill({ json: landingsPageSchema.parse({ landings: [queued], hasMore: false }) });
  });
  await harness.open();
  await expect.poll(() => requests).toBe(2);
  harness.send({ t: "assembly.updated", assembly: harness.update({ paused: true }) });
  harness.send({
    t: "landing.updated",
    landing: {
      ...queued,
      revision: queued.revision + 1,
      status: "landed",
      tipAfter: "b".repeat(40),
      startedAt: queued.createdAt + 1,
      endedAt: queued.createdAt + 2,
    },
  });
  await expect(page.getByText("Integration paused", { exact: true })).toBeVisible();
  release?.();
  await expect(page.getByTestId("landing-700")).toContainText("Landed");
  await expect(page.getByText("Integration paused", { exact: true })).toBeVisible();
});

test("Finish preview failure recovers; a live refusal stops an already open confirmation", async ({
  page,
}) => {
  const harness = await serveAssembly(page, assemblyFixture(["landed"]));
  let unavailable = true;
  let posts = 0;
  await page.route(`**/assemblies/${ASSEMBLY_ID}/finish`, (route) => {
    if (route.request().method() === "POST") {
      posts++;
      return route.fulfill({
        status: 409,
        json: errorBodySchema.parse({ error: "Unexpected merge" }),
      });
    }
    return unavailable
      ? route.fulfill({
          status: 409,
          json: errorBodySchema.parse({
            error: "The base branch is unavailable. Restore it and try again.",
          }),
        })
      : route.fulfill({ json: finishPreviewSchema.parse(harness.fixture.preview) });
  });
  await harness.open();
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Finish integration" });
  await expect(dialog.getByRole("alert")).toContainText("The base branch is unavailable.");
  unavailable = false;
  await dialog.getByRole("button", { name: "Read the preview again" }).click();
  await dialog.getByRole("button", { name: "Merge into main locally" }).click();
  const confirm = page.getByRole("alertdialog");
  harness.fixture.preview.commits = 8;
  harness.fixture.preview.merge.blocked = "The base moved. Update from base first.";
  harness.send({ t: "assembly.updated", assembly: harness.update() });
  await expect(confirm).toContainText("Merge 7 commits");
  await expect(confirm).toContainText("The integration changed");
  await expect(
    confirm.getByText("The base moved. Update from base first.", { exact: true }),
  ).toBeVisible();
  await expect(confirm.getByRole("button", { name: "Merge locally" })).toBeDisabled();
  expect(posts).toBe(0);
});

test("combined checks can be refused, disabled and restored", async ({ page }) => {
  const fixture = assemblyFixture(["unlanded"]);
  fixture.assembly.tipCheck.status = "failed";
  const harness = await serveAssembly(page, fixture);
  let refused = true;
  await page.route(`**/api/assemblies/${ASSEMBLY_ID}`, (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    if (refused)
      return route.fulfill({
        status: 409,
        json: errorBodySchema.parse({ error: "A landing is running. Try again when it ends." }),
      });
    const body = assemblyPatchSchema.parse(route.request().postDataJSON());
    expect(body.expectedRevision).toBe(harness.fixture.assembly.revision);
    if (!body.checksMode) throw new Error("wrong check mode");
    return route.fulfill({ json: harness.update({ checksMode: body.checksMode }) });
  });
  await harness.open();
  await more(page, "Start without combined checks");
  await expect(page.getByText("A landing is running. Try again when it ends.")).toBeVisible();
  refused = false;
  await more(page, "Start without combined checks");
  await expect(
    page.getByText("No check command — combined code is merged but not verified."),
  ).toHaveCount(1);
  await more(page, "Use combined checks");
  await expect(
    page.getByText("No check command — combined code is merged but not verified."),
  ).toHaveCount(0);
});

test("Finish keeps the open pull request metadata from the Task answer", async ({ page }) => {
  const harness = await serveAssembly(page, assemblyFixture(["landed"]));
  await page.route(`**/assemblies/${ASSEMBLY_ID}/finish`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    expect(finishAssemblySchema.parse(route.request().postDataJSON()).way).toBe("pull_request");
    const taskWithPr = taskSchema.parse({
      ...harness.fixture.card,
      status: "review",
      updatedAt: Date.now(),
      git: {
        state: "pr_open",
        uncommitted: 0,
        unpushed: 0,
        behind: 0,
        pushed: true,
        remote: { host: "github.com", provider: "github" },
      },
      pullRequest: {
        provider: "github",
        number: 42,
        url: "https://github.com/acme/vataha/pull/42",
        repo: "acme/vataha",
        base: "main",
        title: "Ship the activity feed",
        state: "open",
      },
    });
    harness.fixture.state.tasks = harness.fixture.state.tasks.map((task) =>
      task.id === taskWithPr.id ? taskWithPr : task,
    );
    return route.fulfill({ json: taskWithPr });
  });
  await harness.open();
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await page.getByRole("tab", { name: "Pull request", exact: true }).click();
  await page.getByRole("button", { name: "Open pull request" }).click();
  await expect(page.getByText("Integration finished", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Finish integration" })).toBeHidden();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  const card = page.getByTestId("task-card").filter({ hasText: "Ship the activity feed" });
  await expect(card).toContainText("PR #42");
  await expect(card.getByText("Review", { exact: true })).toBeVisible();
});

test("Finish stays open while submitting and keeps a delayed refusal visible", async ({ page }) => {
  const harness = await serveAssembly(page, assemblyFixture(["landed"]));
  let release: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/assemblies/${ASSEMBLY_ID}/finish`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await held;
    await route.fulfill({
      status: 409,
      json: errorBodySchema.parse({ error: "Pull requests come with the git stream" }),
    });
  });
  await harness.open();
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await page.getByRole("tab", { name: "Pull request", exact: true }).click();
  await page.getByRole("button", { name: "Open pull request" }).click();
  await expect(page.getByRole("button", { name: "Opening…" })).toBeDisabled();
  await page.keyboard.press("Escape");
  const dialog = page.getByRole("dialog", { name: "Finish integration" });
  await expect(dialog).toBeVisible();
  release?.();
  await expect(dialog.getByRole("alert")).toContainText("Pull requests come with the git stream");
});

test("an action answer refreshes Combined changes even before the live frame arrives", async ({
  page,
}) => {
  const harness = await serveAssembly(page, assemblyFixture(["unlanded"]));
  let landed = false;
  await page.route("**/api/tasks/*/changes", (route) =>
    route.fulfill({
      json: changesSchema.parse(landed ? { ...CHANGES, files: [], diff: "" } : CHANGES),
    }),
  );
  await page.route(`**/parts/${partId(0)}/land`, (route) => {
    landed = true;
    return route.fulfill({ json: harness.update() });
  });
  await harness.open();
  await page.getByRole("tab", { name: "Combined changes", exact: true }).click();
  await expect(page.getByRole("button", { name: /Modified:.*paginate.ts/ })).toBeVisible();
  await page.getByRole("tab", { name: "Integration", exact: true }).click();
  await partMenu(page, "Land now");
  await expect.poll(() => landed).toBe(true);
  await page.getByRole("tab", { name: "Combined changes", exact: true }).click();
  await expect(page.getByRole("button", { name: /Modified:.*paginate.ts/ })).toHaveCount(0);
  await expect(page.getByRole("tabpanel")).toContainText("No changes");
});

for (const theme of ["dark", "light"] as const) {
  test(`Floor opens an integration review and Back closes its sheet in ${theme}`, async ({
    page,
  }) => {
    const harness = await serveAssembly(page);
    harness.fixture.card.status = "review";
    await harness.open("/floor", theme);
    const card = page.getByRole("link", { name: `Review ${harness.fixture.card.title}` });
    await expect(card).toBeVisible();
    await card.click();
    const sheet = page.getByRole("dialog", { name: "Task chat" });
    await expect(sheet.getByRole("heading", { name: "Verified tip" })).toBeVisible();
    await sheet.getByRole("button", { name: "Back", exact: true }).click();
    await expect(sheet).toBeHidden();
    await expect(card).toBeFocused();
    await expect(page).toHaveURL(/\/floor$/);
  });
}
