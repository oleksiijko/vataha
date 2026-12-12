// Regressions adapted from the independent assembly UI review probes.
import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import {
  approveAssemblyPartSchema,
  assemblyPatchSchema,
  clientFrameSchema,
  errorBodySchema,
  finishAssemblySchema,
  stateSchema,
  updateAssemblyBaseSchema,
} from "../src/shared/contracts";
import { revisionInputSchema } from "../src/shared/revision";
import {
  ASSEMBLY_ID,
  assemblyFixture,
  landing,
  partId,
  SOURCE_ID,
  serveAssembly,
} from "./assembly-fixtures";

async function more(page: Page, action: string) {
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}
async function partMenu(page: Page, action: string) {
  await page.getByRole("button", { name: "Actions for API contracts", exact: true }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("a stale contract write reloads the current revision and retains the unsaved draft", async ({
  page,
}) => {
  const h = await serveAssembly(page, assemblyFixture(["landed"]));
  let rejected = false;
  let readsAfterConflict = 0;
  await page.route(`**/api/assemblies/${ASSEMBLY_ID}`, (route) => {
    if (route.request().method() === "GET") {
      if (rejected) readsAfterConflict++;
      return route.fallback();
    }
    assemblyPatchSchema.parse(route.request().postDataJSON());
    rejected = true;
    h.update({ contract: "A teammate changed the contract." });
    return route.fulfill({
      status: 409,
      json: errorBodySchema.parse({
        error: "This changed since you opened it. Reload to see the latest.",
      }),
    });
  });
  await h.open();
  await page.getByRole("tab", { name: "Contract", exact: true }).click();
  const draft = page.getByRole("textbox", { name: "Contract", exact: true });
  await draft.fill("Keep my unsaved edit.");
  await page.getByRole("button", { name: "Save contract", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("This changed since you opened it.");
  await expect.poll(() => readsAfterConflict).toBeGreaterThan(0);
  await expect(draft).toHaveValue("Keep my unsaved edit.");
  await expect(
    page.getByText("The contract changed in another window.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Save contract", exact: true })).toBeDisabled();
});

test("1: split draft survives reconnect failure and task unmount", async ({ page }) => {
  const h = await serveAssembly(page);
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket("**/ws", (socket) => {
    sockets.push(socket);
    socket.onMessage((message) => {
      if (clientFrameSchema.parse(JSON.parse(String(message))).t === "auth")
        socket.send(JSON.stringify({ t: "ready" }));
    });
  });
  await h.open(`/tasks/${SOURCE_ID}`);
  await more(page, "Split into parts…");
  const dialog = page.getByRole("dialog", { name: "Split into parts" });
  const prompt = "Keep this split draft through reconnect.";
  await dialog.getByRole("textbox", { name: "Prompt", exact: true }).first().fill(prompt);
  await dialog.getByRole("textbox", { name: "Contract", exact: true }).fill("Keep API stable.");
  await page.route("**/api/state", (route) =>
    route.fulfill({
      status: 502,
      json: errorBodySchema.parse({ error: "Temporary recovery problem" }),
    }),
  );
  sockets[0]?.close();
  await expect(page.getByRole("heading", { name: "The task could not be loaded" })).toBeVisible();
  await expect(dialog).toBeHidden();
  await page.unroute("**/api/state");
  await page.route("**/api/state", (route) =>
    route.fulfill({ json: stateSchema.parse(h.fixture.state) }),
  );
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await more(page, "Split into parts…");
  await expect(dialog.getByRole("textbox", { name: "Prompt", exact: true }).first()).toHaveValue(
    prompt,
  );
  await expect(dialog.getByRole("textbox", { name: "Contract", exact: true })).toHaveValue(
    "Keep API stable.",
  );
});

for (const action of ["approve", "start-anyway", "pull_request"] as const) {
  test(`2: ${action} double submit sends one request and retains its refusal`, async ({ page }) => {
    const h = await serveAssembly(
      page,
      assemblyFixture([
        action === "approve" ? "held" : action === "start-anyway" ? "blocked" : "landed",
      ]),
    );
    const gate = deferred();
    let posts = 0;
    const pattern =
      action === "pull_request"
        ? `**/assemblies/${ASSEMBLY_ID}/finish`
        : `**/parts/${partId(0)}/${action}`;
    await page.route(pattern, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      posts++;
      await gate.promise;
      await route.fulfill({
        status: 409,
        json: errorBodySchema.parse({ error: "The reviewed code changed. Read it again." }),
      });
    });
    await h.open();
    if (action === "pull_request") {
      await page.getByRole("button", { name: "Finish", exact: true }).click();
      await page.getByRole("tab", { name: "Pull request", exact: true }).click();
      await page.getByRole("button", { name: "Open pull request", exact: true }).dblclick();
    } else {
      await page
        .getByRole("button", {
          name: action === "approve" ? "Approve resolution" : "Start anyway",
          exact: true,
        })
        .dblclick();
    }
    await expect.poll(() => posts).toBe(1);
    gate.resolve();
    await expect(
      page
        .getByRole("alert")
        .getByText("The reviewed code changed. Read it again.", { exact: true }),
    ).toBeVisible();
    expect(posts).toBe(1);
  });
}

test("2: switching tabs keeps pending part action and its failure", async ({ page }) => {
  const h = await serveAssembly(page, assemblyFixture(["unlanded"]));
  const gate = deferred();
  let posts = 0;
  await page.route(`**/parts/${partId(0)}/land`, async (route) => {
    posts++;
    await gate.promise;
    await route.fulfill({
      status: 409,
      json: errorBodySchema.parse({ error: "Landing already pending." }),
    });
  });
  await h.open();
  await partMenu(page, "Land now");
  await expect.poll(() => posts).toBe(1);
  await page.getByRole("tab", { name: "Contract", exact: true }).click();
  await page.getByRole("tab", { name: "Integration", exact: true }).click();
  await page.getByRole("button", { name: "Actions for API contracts", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Land now", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "Contract", exact: true }).click();
  const answered = page.waitForResponse((r) => r.url().endsWith("/land") && r.status() === 409);
  gate.resolve();
  await answered;
  await page.getByRole("tab", { name: "Integration", exact: true }).click();
  await expect(
    page.getByRole("alert").getByText("Landing already pending.", { exact: true }),
  ).toBeVisible();
  expect(posts).toBe(1);
});

test("3: finish confirmation survives a preview failure during its request", async ({ page }) => {
  const h = await serveAssembly(page, assemblyFixture(["landed"]));
  const gate = deferred();
  let posts = 0;
  let readsDuringFinish = 0;
  await page.route(`**/assemblies/${ASSEMBLY_ID}/finish`, async (route) => {
    if (route.request().method() === "GET") {
      if (!posts) return route.fallback();
      readsDuringFinish++;
      return route.fulfill({
        status: 409,
        json: errorBodySchema.parse({ error: "Finish preview temporarily locked." }),
      });
    }
    posts++;
    await gate.promise;
    await route.fulfill({
      status: 409,
      json: errorBodySchema.parse({
        error: "The project checkout became dirty. Commit those changes first.",
      }),
    });
  });
  await h.open();
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await page.getByRole("button", { name: "Merge into main locally", exact: true }).click();
  const confirmation = page.getByRole("alertdialog");
  await confirmation.getByRole("button", { name: "Merge locally", exact: true }).click();
  await expect.poll(() => posts).toBe(1);
  h.send({ t: "assembly.updated", assembly: h.update({ paused: true }) });
  await expect(page.getByText("Integration paused", { exact: true })).toBeAttached();
  await expect(confirmation).toBeVisible();
  expect(readsDuringFinish).toBe(0);
  gate.resolve();
  await expect(
    confirmation.getByText("The project checkout became dirty. Commit those changes first.", {
      exact: true,
    }),
  ).toBeVisible();
});

test("4: first page refresh cannot bridge missing landing history", async ({ page }) => {
  const f = assemblyFixture(["landed"]);
  f.log = Array.from({ length: 100 }, (_, i) => landing(100 - i));
  const h = await serveAssembly(page, f);
  await h.open();
  await expect(page.getByTestId("landing-71")).toBeAttached();
  f.log = Array.from({ length: 201 }, (_, i) => landing(201 - i));
  h.send({ t: "landing.updated", landing: landing(201) });
  await expect(page.getByTestId("landing-201")).toBeAttached();
  await page.getByRole("tab", { name: "Contract", exact: true }).click();
  await page.getByRole("tab", { name: "Integration", exact: true }).click();
  await expect(page.getByTestId("landing-172")).toBeAttached();
  for (let i = 0; i < 6; i++) {
    await page.getByRole("button", { name: "Load earlier landings", exact: true }).click();
    await expect(page.getByTestId(`landing-${Math.max(1, 172 - (i + 1) * 30)}`)).toBeAttached();
  }
  await expect(
    page.getByRole("button", { name: "Load earlier landings", exact: true }),
  ).toBeHidden();
  await expect(page.locator('[data-testid^="landing-"]')).toHaveCount(201);
});

test("5: removing the last part leaves retained work available to finish", async ({ page }) => {
  const h = await serveAssembly(page, assemblyFixture(["landed"]));
  await h.open();
  h.send({ t: "task.removed", taskId: partId(0) });
  h.send({ t: "assembly.updated", assembly: h.update({ parts: [] }) });
  await expect(
    page.getByText("No parts remain in this integration.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("landing-100")).toContainText("Landed");
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Merge into main locally", exact: true }),
  ).toBeEnabled();
});

test("6: update base explains both branches and paused queue before one POST", async ({ page }) => {
  const f = assemblyFixture(["unlanded"]);
  f.assembly.paused = true;
  const h = await serveAssembly(page, f);
  const gate = deferred();
  let posts = 0;
  await page.route(`**/assemblies/${ASSEMBLY_ID}/update-base`, async (route) => {
    posts++;
    await gate.promise;
    await route.fulfill({
      status: 409,
      json: errorBodySchema.parse({ error: "The base branch moved. Read it again." }),
    });
  });
  await h.open();
  await more(page, "Update from main");
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("vataha/feed-integration");
  await expect(dialog).toContainText("main");
  await expect(dialog).toContainText("checks");
  await expect(dialog).toContainText("paused");
  await expect(dialog).toContainText("queue");
  expect(posts).toBe(0);
  await dialog.getByRole("button", { name: "Update from main", exact: true }).dblclick();
  await expect.poll(() => posts).toBe(1);
  gate.resolve();
  await expect(
    dialog.getByText("The base branch moved. Read it again.", { exact: true }),
  ).toBeVisible();
});

test("6: cancelling update base returns focus to More actions", async ({ page }) => {
  const h = await serveAssembly(page, assemblyFixture(["unlanded"]));
  await h.open();
  await more(page, "Update from main");
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("button", { name: "More actions", exact: true })).toBeFocused();
});

test("7: Exclude Cancel returns to the row menu trigger", async ({ page }) => {
  const h = await serveAssembly(page, assemblyFixture(["unlanded"]));
  await h.open();
  await partMenu(page, "Exclude part…");
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Actions for API contracts", exact: true }),
  ).toBeFocused();
});

test("7: deleting a row with its menu open returns focus to the next row", async ({ page }) => {
  const h = await serveAssembly(page, assemblyFixture(["unlanded", "working"]));
  await h.open();
  await page.getByRole("button", { name: "Actions for API contracts", exact: true }).click();
  h.send({ t: "task.removed", taskId: partId(0) });
  h.send({
    t: "assembly.updated",
    assembly: h.update({ parts: h.fixture.assembly.parts.slice(1) }),
  });
  await expect(page.getByTestId(`part-${partId(0)}`)).toHaveCount(0);
  await expect(
    page.getByTestId(`part-${partId(1)}`).getByRole("link", { name: "Activity feed", exact: true }),
  ).toBeFocused();
});

test("8: board arrows skip collapsed parts", async ({ page }) => {
  const f = assemblyFixture(["landed"]);
  f.state.tasks.push({
    ...f.source,
    id: "tsk000009090",
    title: "Another visible working task",
    status: "working",
    position: f.card.position + 1,
  });
  const h = await serveAssembly(page, f);
  await h.open("/board");
  await page
    .locator("summary")
    .filter({ hasText: /^Parts$/ })
    .focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("task-card").filter({ hasText: "Ship the activity feed" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByTestId("task-card").filter({ hasText: "Another visible working task" }),
  ).toBeFocused();
});

test("9: refreshed finish refusal is visible and disables confirmation", async ({ page }) => {
  const h = await serveAssembly(page, assemblyFixture(["landed"]));
  await h.open();
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await page.getByRole("button", { name: "Merge into main locally", exact: true }).click();
  h.fixture.preview.merge.blocked = "The base moved. Update from base first.";
  h.fixture.preview.commits = 8;
  h.send({ t: "assembly.updated", assembly: h.update() });
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Merge 7 commits");
  await expect(dialog).toContainText("The integration changed");
  await expect(
    dialog.getByText("The base moved. Update from base first.", { exact: true }),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Merge locally", exact: true })).toBeDisabled();
});

for (const reason of [
  "branch_drift",
  "rewritten_history",
  "dirty",
  "operation_in_progress",
  "conflict_markers",
  "other",
  null,
] as const) {
  test(`recovery follows refusalReason: ${reason}`, async ({ page }) => {
    const f = assemblyFixture(["unlanded"]);
    const part = f.assembly.parts[0];
    if (!part) throw new Error("Missing part");
    part.lastLanding = landing(40, {
      status: "refused",
      refusalReason: reason,
      detail: "Read the reason from the core.",
    });
    const h = await serveAssembly(page, f);
    await h.open();
    await page.getByRole("button", { name: "Actions for API contracts", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Adopt branch", exact: true })).toHaveCount(
      reason === "branch_drift" ? 1 : 0,
    );
    await expect(page.getByRole("menuitem", { name: "Re-land", exact: true })).toHaveCount(
      reason === "rewritten_history" ? 1 : 0,
    );
  });
}

test("truncated resolution requires fresh acknowledgement and sends the reviewed head", async ({
  page,
}) => {
  const f = assemblyFixture(["held"]);
  const part = f.assembly.parts[0];
  if (!part?.lastLanding) throw new Error("Missing held landing");
  part.lastLanding = { ...part.lastLanding, droppedLinesTruncated: true, droppedLinesOmitted: 37 };
  f.log = [part.lastLanding];
  const h = await serveAssembly(page, f);
  let posts = 0;
  await page.route(`**/parts/${partId(0)}/approve`, async (route) => {
    posts++;
    expect(approveAssemblyPartSchema.parse(route.request().postDataJSON())).toEqual({
      landingId: 101,
      partHead: "d".repeat(40),
    });
    await route.fulfill({
      status: 409,
      json: errorBodySchema.parse({ error: "The part's HEAD changed. Review its new resolution." }),
    });
  });
  await h.open();
  const row = page.getByTestId(`part-${partId(0)}`);
  const approve = row.getByRole("button", { name: "Approve resolution", exact: true });
  await expect(row.getByText("37 dropped lines are not shown.", { exact: true })).toBeVisible();
  await expect(approve).toBeDisabled();
  await row
    .getByRole("checkbox", { name: "I have seen that 37 lines are not shown", exact: true })
    .check();
  await expect(approve).toBeEnabled();
  h.send({
    t: "assembly.updated",
    assembly: h.update({
      parts: [
        {
          ...part,
          lastLanding: {
            ...part.lastLanding,
            id: 101,
            revision: 2,
            partHead: "d".repeat(40),
            droppedLinesOmitted: 41,
          },
        },
      ],
    }),
  });
  const acknowledge = row.getByRole("checkbox", {
    name: "I have seen that 41 lines are not shown",
    exact: true,
  });
  await expect(acknowledge).not.toBeChecked();
  await expect(approve).toBeDisabled();
  await acknowledge.check();
  await approve.click();
  await expect(
    row.getByText("The part's HEAD changed. Review its new resolution.", { exact: true }),
  ).toBeVisible();
  expect(posts).toBe(1);
  await page.getByTestId("landing-100").getByText("Dropped lines", { exact: true }).click();
  await expect(
    page.getByTestId("landing-100").getByText("37 dropped lines are not shown.", { exact: true }),
  ).toBeVisible();
});

for (const way of ["merge", "pull_request"] as const) {
  test(`finish ${way} sends the reviewed tip and displays a changed-tip refusal`, async ({
    page,
  }) => {
    const h = await serveAssembly(page, assemblyFixture(["landed"]));
    const reviewedTip = h.fixture.assembly.verifiedTip;
    let posts = 0;
    await page.route(`**/assemblies/${ASSEMBLY_ID}/finish`, (route) => {
      if (route.request().method() === "GET") return route.fallback();
      posts++;
      expect(finishAssemblySchema.parse(route.request().postDataJSON())).toMatchObject({
        way,
        expectedTip: reviewedTip,
      });
      return route.fulfill({
        status: 409,
        json: errorBodySchema.parse({
          error: "The verified tip changed. Review the combined changes again.",
        }),
      });
    });
    await h.open();
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Merge into main locally", exact: true }),
    ).toBeEnabled();
    h.update({ verifiedTip: "e".repeat(40) }); // The core changed; its frame has not arrived.
    if (way === "merge") {
      await page.getByRole("button", { name: "Merge into main locally", exact: true }).click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Merge locally", exact: true })
        .dblclick();
    } else {
      await page.getByRole("tab", { name: "Pull request", exact: true }).click();
      await page.getByRole("button", { name: "Open pull request", exact: true }).dblclick();
    }
    await expect(
      page.getByText("The verified tip changed. Review the combined changes again.", {
        exact: true,
      }),
    ).toBeVisible();
    expect(posts).toBe(1);
  });
}

test("revisions order snapshots despite timestamps and PATCH sends the visible revision", async ({
  page,
}) => {
  const h = await serveAssembly(page, assemblyFixture(["landed"]));
  await page.route(`**/api/assemblies/${ASSEMBLY_ID}`, (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    expect(assemblyPatchSchema.parse(route.request().postDataJSON())).toEqual({
      expectedRevision: 10,
      contract: "My reviewed contract.",
    });
    return route.fulfill({
      status: 409,
      json: errorBodySchema.parse({
        error: "The integration changed after revision 10. Read it again.",
      }),
    });
  });
  await h.open();
  await expect(page.getByTestId("landing-100")).toBeVisible();
  const newest = {
    ...h.fixture.assembly,
    revision: 10,
    updatedAt: 1,
    contract: "The newest contract.",
  };
  h.send({ t: "assembly.updated", assembly: newest });
  h.send({
    t: "assembly.updated",
    assembly: { ...newest, revision: 9, updatedAt: Date.now(), contract: "Stale contract." },
  });
  h.send({
    t: "landing.updated",
    landing: landing(100, { revision: 10, endedAt: 1, detail: "Corrected landing detail." }),
  });
  h.send({
    t: "landing.updated",
    landing: landing(100, { revision: 9, endedAt: Date.now(), detail: "Stale landing detail." }),
  });
  await expect(
    page.getByTestId("landing-100").getByText("Corrected landing detail.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Contract", exact: true }).click();
  const contract = page.getByRole("textbox", { name: "Contract", exact: true });
  await expect(contract).toHaveValue("The newest contract.");
  await contract.fill("My reviewed contract.");
  h.send({
    t: "task.git.updated",
    taskId: ASSEMBLY_ID,
    pullRequest: null,
    git: {
      state: "uncommitted",
      uncommitted: 3,
      unpushed: 2,
      behind: 1,
      pushed: false,
      remote: null,
    },
  });
  await expect(contract).toHaveValue("My reviewed contract.");
  await page.getByRole("button", { name: "Save contract", exact: true }).click();
  await expect(
    page.getByText("The integration changed after revision 10. Read it again.", { exact: true }),
  ).toBeVisible();
  await expect(contract).toHaveValue("My reviewed contract.");
});

for (const source of ["frame", "detail"] as const) {
  test(`a reconnect keeps the newest ${source} revision over older HTTP snapshots`, async ({
    page,
  }) => {
    const h = await serveAssembly(page, assemblyFixture(["landed"]));
    const old = structuredClone(h.fixture.assembly);
    if (source === "detail")
      h.fixture.assembly = { ...old, revision: old.revision + 1, paused: true };
    await h.open();
    await expect(page.getByRole("heading", { name: "Verified tip" })).toBeVisible();
    if (source === "frame") h.send({ t: "assembly.updated", assembly: h.update({ paused: true }) });
    await expect(page.getByText("Integration paused", { exact: true })).toBeVisible();
    h.fixture.assembly = old;
    h.fixture.state.assemblies = [old];
    let reads = 0;
    await page.route("**/api/state", (route) => {
      reads++;
      return route.fulfill({ json: stateSchema.parse(h.fixture.state) });
    });
    h.disconnect();
    await expect.poll(() => reads).toBeGreaterThan(0);
    await expect(page.getByText("Integration paused", { exact: true })).toBeVisible();
  });
}

test("split creation clears only its successful draft", async ({ page }) => {
  const h = await serveAssembly(page);
  await page.route("**/api/assemblies", (route) => route.fulfill({ json: h.update() }));
  await h.open(`/tasks/${SOURCE_ID}`);
  await more(page, "Split into parts…");
  let dialog = page.getByRole("dialog", { name: "Split into parts" });
  await dialog.getByRole("textbox", { name: "Prompt", exact: true }).first().fill("API part");
  await dialog.getByRole("textbox", { name: "Prompt", exact: true }).last().fill("UI part");
  await dialog.getByRole("button", { name: "Create integration", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Integration", exact: true })).toBeVisible();
  await page.goBack();
  await more(page, "Split into parts…");
  dialog = page.getByRole("dialog", { name: "Split into parts" });
  await expect(dialog.getByRole("textbox", { name: "Prompt", exact: true }).first()).toHaveValue(
    "",
  );
});

for (const theme of ["light", "dark"] as const) {
  for (const action of ["exclude", "update-base"] as const) {
    test(`${theme}: ${action} sends the opened consent snapshot after a live update`, async ({
      page,
    }) => {
      const h = await serveAssembly(page, assemblyFixture(["unlanded"]));
      const reviewed = {
        expectedRevision: h.fixture.assembly.revision,
        expectedTip: h.fixture.assembly.verifiedTip,
      };
      let sent: unknown;
      const path = action === "exclude" ? `parts/${partId(0)}/exclude` : "update-base";
      await page.route(`**/assemblies/${ASSEMBLY_ID}/${path}`, (route) => {
        sent = (action === "exclude" ? revisionInputSchema : updateAssemblyBaseSchema).parse(
          route.request().postDataJSON(),
        );
        return route.fulfill({
          status: 409,
          json: { error: "This changed since you opened it. Reload to see the latest." },
        });
      });
      await h.open(undefined, theme);
      await expect
        .poll(() => page.locator("html").evaluate((element) => element.classList.contains("dark")))
        .toBe(theme === "dark");
      if (action === "exclude") await partMenu(page, "Exclude part…");
      else await more(page, "Update from main");
      const dialog = page.getByRole("alertdialog");
      h.send({
        t: "assembly.updated",
        assembly: h.update({
          contract: "Changed during confirmation",
          verifiedTip: "b".repeat(40),
        }),
      });
      await expect(page.locator('[aria-labelledby="verified-tip"]')).toContainText("bbbbbbb");
      await dialog
        .getByRole("button", {
          name: action === "exclude" ? "Exclude part" : "Update from main",
          exact: true,
        })
        .click();
      await expect(dialog).toContainText("This changed since you opened it.");
      expect(sent).toEqual(
        action === "exclude" ? { expectedRevision: reviewed.expectedRevision } : reviewed,
      );
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await expect(dialog).toBeVisible();
        await expect
          .poll(() => dialog.evaluate((element) => element.scrollWidth <= element.clientWidth))
          .toBe(true);
        await page.screenshot({
          path: test.info().outputPath(`consent-${action}-${theme}-${width}.png`),
          animations: "disabled",
          scale: "css",
        });
      }

      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      if (action === "exclude") await partMenu(page, "Exclude part…");
      else await more(page, "Update from main");
      await dialog
        .getByRole("button", {
          name: action === "exclude" ? "Exclude part" : "Update from main",
          exact: true,
        })
        .click();
      await expect
        .poll(() => sent)
        .toEqual(
          action === "exclude"
            ? { expectedRevision: h.fixture.assembly.revision }
            : {
                expectedRevision: h.fixture.assembly.revision,
                expectedTip: h.fixture.assembly.verifiedTip,
              },
        );
    });
  }
}
