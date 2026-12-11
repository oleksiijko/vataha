import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { projectConfigViewSchema, projectFileSchema, rulesViewSchema } from "../src/shared/config";
import {
  advisorViewSchema,
  agentSchema,
  noteViewSchema,
  projectSchema,
} from "../src/shared/contracts";
import { core, shoot } from "./crew";
import { openApp, tempDir } from "./support";

async function project(request: APIRequestContext, name = "Advisor history") {
  const projects = projectSchema.array().parse(await core(request).call("GET", "/api/projects"));
  const found = projects.find((entry) => entry.name === name);
  if (!found) throw new Error(`Missing seeded project ${name}`);
  return found;
}
async function visitProject(
  page: Page,
  request: APIRequestContext,
  name = "Advisor history",
  view = "",
) {
  const scope = await project(request, name);
  await openApp(page, `/projects/${scope.id}${view ? `?view=${view}` : ""}`, { sample: false });
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  return scope;
}
async function advisor(page: Page, request: APIRequestContext, name = "Advisor history") {
  const scope = await visitProject(page, request, name);
  await page.goto("/advisor");
  await expect(page.getByRole("heading", { name: "Advisor", exact: true })).toBeVisible();
  return scope;
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
}

test("Inbox shows the full reordered policy and its changed decision", async ({
  page,
  request,
}) => {
  const api = core(request);
  const scope = projectSchema.parse(
    await api.call("POST", "/api/projects", {
      name: "Review rule order",
      path: tempDir("rule-order-review-"),
    }),
  );
  const deny = { scope: {}, match: { kind: "edit", path: "secret.txt" }, decision: "deny" };
  const allow = { scope: {}, match: { kind: "edit", path: "**" }, decision: "allow" };
  const ask = {
    scope: {},
    match: { kind: "execute", command: ["git", "status"] },
    decision: "ask",
  };
  await api.call("PUT", `/api/projects/${scope.id}/rules`, { rules: [deny, allow] });
  mkdirSync(join(scope.path, ".vataha"));
  writeFileSync(
    join(scope.path, ".vataha/project.json"),
    JSON.stringify({ rules: [allow, deny, ask] }),
  );
  await openApp(page, "/inbox", { sample: false });
  const card = page.getByTestId("config-review").filter({ hasText: scope.name });
  await expect(card).toContainText("Rules are checked top to bottom; the first match decides.");
  await expect(card).toContainText("Editing secret.txt: was denied, now allowed.");
  const lists = card.locator("dd > div");
  await expect(lists.nth(0)).toContainText("1. Moved: Refuse edit requests on secret.txt");
  await expect(lists.nth(0)).toContainText("2. Moved: Allow edit requests on **");
  await expect(lists.nth(1)).toContainText("1. Moved: Allow edit requests on **");
  await expect(lists.nth(1)).toContainText("2. Moved: Refuse edit requests on secret.txt");
  await expect(lists.nth(1)).toContainText("3. Added: Ask about the command git status");
  await shoot(page, "config-policy-review", card);
  await card.getByRole("button", { name: "Reject", exact: true }).click();
  expect(
    rulesViewSchema.parse(await api.call("GET", `/api/projects/${scope.id}/rules`)).rules,
  ).toEqual([deny, allow]);
});

test("a 200-character note title fits its sheet at 390 px in both themes", async ({
  page,
  request,
}) => {
  const api = core(request);
  const scope = projectSchema.parse(
    await api.call("POST", "/api/projects", { name: "Long note", path: tempDir("long-note-") }),
  );
  const title = "A".repeat(200);
  const body = '<img src=x onerror="window.reviewInjected=true"> [click](javascript:alert(1))';
  await api.call("POST", `/api/projects/${scope.id}/notes`, { kind: "decision", title, body });
  await openApp(page, `/projects/${scope.id}`, { sample: false });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: title, exact: true }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toContainText(body);
    await expect(sheet.locator("img")).toHaveCount(0);
    expect(await sheet.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    const heading = sheet.getByRole("heading", { level: 2 });
    await expect(heading).toHaveText(title);
    expect(await heading.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    const fullTitle = sheet.getByRole("heading", { level: 3, name: title, exact: true });
    await expect(fullTitle).toBeVisible();
    expect(
      await fullTitle.evaluate(
        (element) =>
          element.getBoundingClientRect().height >
          Number.parseFloat(getComputedStyle(element).lineHeight),
      ),
    ).toBe(true);
    await noOverflow(page);
    await page.keyboard.press("Escape");
  }
  await page.getByRole("button", { name: title, exact: true }).click();
  await shoot(page, "note-long-title");
});

for (const decision of ["Approve", "Reject"] as const) {
  test(`keyboard ${decision} returns focus to Project file`, async ({ page, request }) => {
    const api = core(request);
    const scope = projectSchema.parse(
      await api.call("POST", "/api/projects", {
        name: `Focus ${decision}`,
        path: tempDir("review-focus-"),
      }),
    );
    mkdirSync(join(scope.path, ".vataha"));
    writeFileSync(
      join(scope.path, ".vataha/project.json"),
      JSON.stringify({ checkCommand: "bun test" }),
    );
    await openApp(page, `/projects/${scope.id}?view=settings`, { sample: false });
    const card = page.getByTestId("config-review");
    await card.getByRole("button", { name: decision, exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(card).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Project file", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "About the project file" })).toBeFocused();
  });
}

for (const target of ["note", "rule"] as const) {
  test(`${target} deletion keeps the core's 502 details and permits a retry`, async ({
    page,
    request,
  }) => {
    const api = core(request);
    const scope = projectSchema.parse(
      await api.call("POST", "/api/projects", {
        name: `Delete ${target}`,
        path: tempDir("delete-failure-"),
      }),
    );
    let path: string;
    if (target === "note") {
      const note = noteViewSchema.parse(
        await api.call("POST", `/api/projects/${scope.id}/notes`, {
          kind: "decision",
          title: "Delete target",
        }),
      );
      path = `**/api/notes/${note.id}`;
      await openApp(page, `/projects/${scope.id}`, { sample: false });
      await page.getByRole("button", { name: "Delete target", exact: true }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
    } else {
      path = `**/api/projects/${scope.id}/rules`;
      await api.call("PUT", `/api/projects/${scope.id}/rules`, {
        rules: [{ scope: {}, match: { kind: "edit", path: "secret.txt" }, decision: "deny" }],
      });
      await openApp(page, `/projects/${scope.id}?view=rules`, { sample: false });
      await page.getByRole("button", { name: "More for rule 1" }).click();
      await page.getByRole("menuitem", { name: "Delete rule" }).click();
    }
    const sentence = `Core could not delete the ${target}: retry after checking the project.`;
    await page.route(path, (route) =>
      route.request().method() === "GET"
        ? route.continue()
        : route.fulfill({ status: 502, json: { error: sentence } }),
    );
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("button", { name: `Delete ${target}`, exact: true }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog.getByText("Details", { exact: true })).toBeVisible();
    await dialog.getByText("Details", { exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText(sentence);
    await shoot(page, `${target}-delete-error`);
    await page.unroute(path);
    await dialog.getByRole("button", { name: `Delete ${target}`, exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });
}

test("a busy rule menu ignores pointer, click and keyboard activation", async ({
  page,
  request,
}) => {
  const api = core(request);
  const scope = projectSchema.parse(
    await api.call("POST", "/api/projects", { name: "Busy rules", path: tempDir("busy-rules-") }),
  );
  await api.call("PUT", `/api/projects/${scope.id}/rules`, {
    rules: [
      { scope: {}, match: { kind: "edit", path: "secret.txt" }, decision: "deny" },
      { scope: {}, match: { kind: "execute", command: ["git", "status"] }, decision: "ask" },
    ],
  });
  await openApp(page, `/projects/${scope.id}?view=rules`, { sample: false });
  const held = Promise.withResolvers<void>();
  const received = Promise.withResolvers<void>();
  let writes = 0;
  await page.route(`**/api/projects/${scope.id}/rules`, async (route) => {
    if (route.request().method() === "PUT") {
      writes++;
      received.resolve();
      await held.promise;
    }
    await route.continue();
  });
  const trigger = page.getByRole("button", { name: "More for rule 1", exact: true });
  await trigger.click();
  await page.getByRole("menuitem", { name: "Move down", exact: true }).click();
  await received.promise;
  try {
    await expect(trigger).toHaveAttribute("aria-disabled", "true");
    await trigger.evaluate((button: HTMLButtonElement) => button.click());
    await expect(page.getByRole("menu")).toHaveCount(0);
    await trigger.focus();
    for (const key of ["ArrowDown", "Enter", "Space"]) {
      await page.keyboard.press(key);
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
    const box = await trigger.boundingBox();
    if (!box) throw new Error("Rule menu trigger is missing");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByRole("menu")).toHaveCount(0);
    expect(writes).toBe(1);
  } finally {
    held.resolve();
  }
  await expect(trigger).not.toHaveAttribute("aria-disabled", "true");
  await trigger.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Edit rule" })).toBeVisible();
});

for (const decision of ["Approve", "Reject"] as const) {
  test(`${decision} excludes a simultaneous competing review decision`, async ({
    page,
    request,
  }) => {
    const api = core(request);
    const scope = projectSchema.parse(
      await api.call("POST", "/api/projects", {
        name: `${decision} once`,
        path: tempDir("review-once-"),
      }),
    );
    mkdirSync(join(scope.path, ".vataha"));
    writeFileSync(
      join(scope.path, ".vataha/project.json"),
      JSON.stringify({ checkCommand: "bun test" }),
    );
    await openApp(page, `/projects/${scope.id}?view=settings`, { sample: false });
    const card = page.getByTestId("config-review");
    await expect(card.getByRole("button", { name: decision, exact: true })).toBeVisible();
    let calls = 0;
    page.on("request", (req) => {
      if (req.url().endsWith("/config/approve")) calls++;
    });
    await card.evaluate((element, first) => {
      const buttons = [...element.querySelectorAll("button")];
      const selected = buttons.find((button) => button.textContent === first);
      const other = buttons.find(
        (button) => button.textContent === (first === "Approve" ? "Reject" : "Approve"),
      );
      selected?.click();
      selected?.click();
      other?.click();
    }, decision);
    await expect(card).toHaveCount(0);
    expect(calls).toBe(1);
    const config = projectConfigViewSchema.parse(
      await api.call("GET", `/api/projects/${scope.id}/config`),
    );
    expect(config.file.state).toBe(decision === "Approve" ? "approved" : "dismissed");
  });
}

for (const [target, view, label] of [
  ["note", "notes", "Save note"],
  ["rule", "rules", "Save rule"],
  ["settings", "settings", "Save"],
  ["limits", "rules", "Save limits"],
  ["file", "settings", "Save to repository"],
] as const) {
  test(`${target} saves once when submitted twice in the same turn`, async ({ page, request }) => {
    const api = core(request);
    const scope = projectSchema.parse(
      await api.call("POST", "/api/projects", {
        name: `${target} once`,
        path: tempDir("save-once-"),
      }),
    );
    await openApp(page, `/projects/${scope.id}?view=${view}`, { sample: false });
    if (target === "note") {
      await page.getByRole("button", { name: "Add note", exact: true }).click();
      await page.getByRole("dialog").getByLabel("Title", { exact: true }).fill("Saved once");
    } else if (target === "rule") {
      await page.getByRole("button", { name: "Add rule", exact: true }).click();
      await page.getByRole("dialog").getByLabel("Program", { exact: true }).fill("git");
    } else if (target === "settings") {
      await page
        .getByRole("form", { name: "Project settings" })
        .getByLabel(/^Check command/)
        .fill("bun test");
    } else if (target === "limits") {
      await page.getByLabel("Check rounds", { exact: true }).fill("4");
    }
    let calls = 0;
    page.on("request", (req) => {
      if (
        ["POST", "PUT"].includes(req.method()) &&
        req.url().includes(`/api/projects/${scope.id}/`)
      )
        calls++;
    });
    const button = page.getByRole("button", { name: label, exact: true });
    await expect(button).toBeEnabled();
    await button.evaluate((control: HTMLButtonElement, target) => {
      control.click();
      control.click();
      if (target === "settings") {
        [...document.querySelectorAll("button")]
          .find((button) => button.textContent === "Save to repository")
          ?.click();
      }
    }, target);
    if (target === "note" || target === "rule")
      await expect(page.getByRole("dialog")).toHaveCount(0);
    else if (target === "file")
      await expect(page.getByText("Using the approved project file")).toBeVisible();
    else
      await expect(
        page.getByText(target === "limits" ? "Limits saved" : "Saved.", { exact: true }),
      ).toBeVisible();
    expect(calls).toBe(1);
  });
}

test("a confirmation sends one delete for two clicks before the next render", async ({
  page,
  request,
}) => {
  const api = core(request);
  const scope = projectSchema.parse(
    await api.call("POST", "/api/projects", {
      name: "Guarded delete",
      path: tempDir("guarded-delete-"),
    }),
  );
  const note = noteViewSchema.parse(
    await api.call("POST", `/api/projects/${scope.id}/notes`, {
      kind: "decision",
      title: "Delete once",
    }),
  );
  await openApp(page, `/projects/${scope.id}`, { sample: false });
  await page.getByRole("button", { name: "Delete once", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  let calls = 0;
  page.on("request", (req) => {
    if (req.method() === "DELETE" && req.url().endsWith(`/api/notes/${note.id}`)) calls++;
  });
  const target = `**/api/notes/${note.id}`;
  await page.route(target, (route) =>
    route.fulfill({ status: 409, json: { error: "The note is busy. Try again." } }),
  );
  const confirm = page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete note", exact: true });
  await confirm.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(page.getByRole("alertdialog").getByRole("alert")).toContainText(
    "The note is busy. Try again.",
  );
  expect(calls).toBe(1);
  await page.unroute(target);
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete note", exact: true })
    .evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByText("No notes yet. Agents add them as they work.")).toBeVisible();
  expect(calls).toBe(2);
});

test("approval refreshes a review whose effective baseline changed", async ({ page, request }) => {
  const api = core(request);
  const scope = projectSchema.parse(
    await api.call("POST", "/api/projects", {
      name: "Review baseline",
      path: tempDir("review-baseline-"),
    }),
  );
  mkdirSync(join(scope.path, ".vataha"));
  writeFileSync(
    join(scope.path, ".vataha/project.json"),
    JSON.stringify({ checkCommand: "bun test" }),
  );
  await openApp(page, `/projects/${scope.id}?view=settings`, { sample: false });
  const card = page.getByTestId("config-review");
  await expect(card).toContainText("bun test");
  await page.route(`**/api/projects/${scope.id}/config/approve`, async (route) => {
    await api.call("PUT", `/api/projects/${scope.id}/rules`, {
      rules: [{ scope: {}, match: { kind: "edit", path: "secret.txt" }, decision: "deny" }],
    });
    await route.continue();
  });
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(card.getByRole("alert")).toContainText(
    "This changed since you opened it. Reload to see the latest.",
  );
  await expect(card).toContainText("Removed: Refuse edit requests on secret.txt");
  expect(
    projectConfigViewSchema.parse(await api.call("GET", `/api/projects/${scope.id}/config`))
      .effective.rules,
  ).toHaveLength(1);
  await page.unroute(`**/api/projects/${scope.id}/config/approve`);
  await shoot(page, "config-baseline-changed", card);
  await card.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(card).toHaveCount(0);
});

test("Advisor reports history, explains tips, applies and really undoes, and dismisses", async ({
  page,
  request,
}) => {
  const scope = await advisor(page, request);
  const result = advisorViewSchema.parse(
    await core(request).call("GET", `/api/advisor?projectId=${scope.id}&days=7`),
  );
  expect(result.enoughData).toBe(true);
  await expect(page.getByRole("region", { name: "Numbers" })).toContainText("12,000");
  await expect(page.getByRole("region", { name: "Numbers" })).toContainText("100%");
  const tip = page.getByTestId("advisor-tip").filter({ hasText: "Mira finished" });
  await expect(tip).toBeVisible();
  await tip.getByRole("button", { name: "More for Mira" }).click();
  await page.getByRole("menuitem", { name: "How this is counted" }).click();
  await expect(page.getByRole("dialog")).toContainText("10");
  await page.keyboard.press("Escape");
  await expect(tip.getByRole("button", { name: "More for Mira" })).toBeFocused();
  await shoot(page, "advisor");
  const agents = agentSchema.array().parse(await core(request).call("GET", "/api/agents"));
  const mira = agents.find((agent) => agent.name === "Mira");
  if (!mira) throw new Error("Missing Mira");
  // A driver can change after the tip was rendered but before its apply request arrives.
  const applyRoute = "**/api/advisor/tips/*/apply";
  await page.route(applyRoute, async (route) => {
    await core(request).call("PUT", `/api/projects/${scope.id}/rules`, {
      rules: [{ scope: {}, match: { kind: "edit", path: ".env*" }, decision: "deny" }],
    });
    await core(request).call("PATCH", `/api/agents/${mira.id}`, { engineId: "fake-two-drivers" });
    await route.continue();
  });
  await tip.getByRole("button", { name: "Set to Work freely" }).click();
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "Could not apply the tip" }),
  ).toContainText(
    "Fake two drivers does not ask before acting, so this project's rules cannot stop it.",
  );
  await page.unroute(applyRoute);
  await core(request).call("PATCH", `/api/agents/${mira.id}`, { engineId: "fake" });
  await core(request).call("PUT", `/api/projects/${scope.id}/rules`, { rules: [] });
  await expect(tip).toBeVisible();

  let applyCalls = 0;
  page.on("request", (req) => {
    if (req.url().endsWith("/apply")) applyCalls++;
  });
  await tip
    .getByRole("button", { name: "Set to Work freely" })
    .evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
  await expect(tip).toHaveCount(0);
  await expect
    .poll(
      async () =>
        agentSchema
          .array()
          .parse(await core(request).call("GET", "/api/agents"))
          .find((a) => a.id === mira.id)?.autonomy,
    )
    .toBe("free");
  expect(applyCalls).toBe(1);
  let undoCalls = 0;
  page.on("request", (req) => {
    if (req.method() === "PATCH" && req.url().endsWith(`/api/agents/${mira.id}`)) undoCalls++;
  });
  await page
    .getByRole("button", { name: "Undo", exact: true })
    .evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
  await expect(tip).toBeVisible();
  await expect
    .poll(
      async () =>
        agentSchema
          .array()
          .parse(await core(request).call("GET", "/api/agents"))
          .find((a) => a.id === mira.id)?.autonomy,
    )
    .toBe("ask");
  expect(undoCalls).toBe(1);
  await tip.getByRole("button", { name: "More for Mira" }).click();
  let dismissCalls = 0;
  page.on("request", (req) => {
    if (req.url().endsWith("/dismiss")) dismissCalls++;
  });
  await page.getByRole("menuitem", { name: "Dismiss for a week" }).evaluate((item: HTMLElement) => {
    item.click();
    item.click();
  });
  await expect(tip).toHaveCount(0);
  expect(dismissCalls).toBe(1);
  await page.reload();
  await expect(page.getByTestId("advisor-tip").filter({ hasText: "Mira finished" })).toHaveCount(0);
  await page.getByRole("radio", { name: "30 days" }).click();
  await expect(page.getByRole("radio", { name: "30 days" })).toBeChecked();
});

test("Advisor and notes have distinct empty states", async ({ page, request }) => {
  await advisor(page, request, "New project");
  await expect(page.getByText("Not enough finished work yet")).toBeVisible();
  await expect(page.getByRole("region", { name: "Numbers" })).toContainText("—");
  await shoot(page, "advisor-insufficient");
  await advisor(page, request, "Steady project");
  await expect(page.getByText("Nothing to fix")).toBeVisible();
  await shoot(page, "advisor-clear");
  await visitProject(page, request, "New project");
  await expect(page.getByText("No notes yet. Agents add them as they work.")).toBeVisible();
  await shoot(page, "notes-empty");
});

test("notes add, edit, search and delete; stale agent notes link to Changes", async ({
  page,
  request,
}) => {
  const scope = await visitProject(page, request);
  await expect(page.getByText("may be outdated")).toBeVisible();
  await shoot(page, "project-notes");
  await page.getByRole("button", { name: /Runtime contract/ }).click();
  await expect(page.getByRole("dialog")).toContainText("Written in Finished");
  await shoot(page, "note-details");
  await page.getByRole("link", { name: "README.md:1", exact: true }).click();
  await expect(page).toHaveURL(/view=changes&file=README.md/);
  await expect(page.getByRole("tab", { name: "Changes" })).toHaveAttribute("aria-selected", "true");
  await page.goto(`/projects/${scope.id}`);
  await page.getByRole("button", { name: "Add note", exact: true }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Title", { exact: true }).fill("Keep identifiers stable");
  await sheet
    .getByLabel("Text", { exact: true })
    .fill("Use backlink-key when linking related tasks.");
  await sheet.getByRole("button", { name: "Add file", exact: true }).click();
  await sheet.getByLabel("File 1", { exact: true }).fill("README.md");
  await shoot(page, "note-editor");
  await sheet.getByRole("button", { name: "Save note", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Search notes" }).fill("backlink-key");
  await page.getByRole("button", { name: /Keep identifiers stable/ }).click();
  await expect(sheet.getByRole("button", { name: "Copy README.md" })).toBeVisible();
  await sheet.getByRole("button", { name: "Edit", exact: true }).click();
  await sheet.getByLabel("Title", { exact: true }).fill("Keep public IDs stable");
  await sheet.getByRole("button", { name: "Save note", exact: true }).click();
  await page.getByRole("button", { name: /Keep public IDs stable/ }).click();
  await sheet.getByRole("button", { name: "Delete", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete note", exact: true })
    .click();
  await expect(page.getByText("No notes match")).toBeVisible();
  expect(
    noteViewSchema
      .array()
      .parse(await core(request).call("GET", `/api/projects/${scope.id}/notes`))
      .some((note) => note.title === "Keep public IDs stable"),
  ).toBe(false);
});

test("project settings preserve other config; reviews approve, reject and detect a changed file", async ({
  page,
  request,
}) => {
  const scope = await visitProject(page, request, "New project", "settings");
  const api = core(request);
  await api.call("PUT", `/api/projects/${scope.id}/config`, {
    instructions: "Keep this instruction",
    branchTemplate: "work/{id}",
    limits: { checkRounds: 3 },
  });
  await page.reload();
  const form = page.getByRole("form", { name: "Project settings" });
  await form.getByLabel(/^Setup command/).fill("bun install");
  await form.getByLabel(/^Check command/).fill("bun test");
  await form.getByLabel(/^Copy files/).fill(".env.example");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form.getByText("Saved.", { exact: true })).toBeVisible();
  const current = projectConfigViewSchema.parse(
    await api.call("GET", `/api/projects/${scope.id}/config`),
  );
  expect(current.stored.instructions).toBe("Keep this instruction");
  expect(current.stored.limits?.checkRounds).toBe(3);
  await page.getByRole("button", { name: "Save to repository" }).click();
  await expect(page.getByText("Using the approved project file")).toBeVisible();
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  await shoot(page, "project-settings");
  const file = join(scope.path, ".vataha", "project.json");
  mkdirSync(join(scope.path, ".vataha"), { recursive: true });
  const change = (checkCommand: string) =>
    writeFileSync(
      file,
      JSON.stringify(projectFileSchema.parse({ ...current.stored, checkCommand })),
    );
  change("bun run check");
  await page.getByRole("button", { name: "Read file again" }).click();
  await expect(page.getByTestId("config-review")).toContainText("bun run check");
  await shoot(
    page,
    "config-review",
    page.getByTestId("config-review").getByRole("button", { name: "Approve", exact: true }),
  );
  await page.goto("/inbox");
  await expect(
    page.getByRole("heading", { name: "Configuration changes to review" }),
  ).toBeVisible();
  await shoot(page, "inbox-config");
  await page
    .getByTestId("config-review")
    .getByRole("button", { name: "Approve", exact: true })
    .click();
  await expect(page.getByTestId("config-review")).toHaveCount(0);
  expect(
    projectConfigViewSchema.parse(await api.call("GET", `/api/projects/${scope.id}/config`))
      .effective.checkCommand,
  ).toBe("bun run check");
  change("bun run build");
  await page.goto(`/projects/${scope.id}?view=settings`);
  await expect(page.getByTestId("config-review")).toContainText("bun run build");
  await page
    .getByTestId("config-review")
    .getByRole("button", { name: "Reject", exact: true })
    .click();
  await expect(page.getByText("Changes rejected", { exact: true })).toBeVisible();
  expect(
    projectConfigViewSchema.parse(await api.call("GET", `/api/projects/${scope.id}/config`))
      .effective.checkCommand,
  ).toBe("bun run check");
  change("bun run lint");
  await page.getByRole("button", { name: "Read file again" }).click();
  await expect(page.getByTestId("config-review")).toContainText("bun run lint");
  change("bun run typecheck");
  await page
    .getByTestId("config-review")
    .getByRole("button", { name: "Approve", exact: true })
    .click();
  await expect(page.getByTestId("config-review").getByRole("alert")).toContainText("changed");
  await expect(page.getByTestId("config-review")).toContainText("bun run typecheck");
  await page
    .getByTestId("config-review")
    .getByRole("button", { name: "Reject", exact: true })
    .click();
  writeFileSync(file, "{broken");
  await page.getByRole("button", { name: "Read file again" }).click();
  await expect(page.getByTestId("config-review").getByRole("alert")).toBeVisible();
  await expect(
    page.getByTestId("config-review").getByRole("button", { name: "Approve", exact: true }),
  ).toHaveCount(0);
  await shoot(page, "config-invalid", page.getByTestId("config-review"));
  await page
    .getByTestId("config-review")
    .getByRole("button", { name: "Reject", exact: true })
    .click();
  rmSync(file);
  await page.getByRole("button", { name: "Read file again" }).click();
  await expect(page.getByTestId("config-review")).toContainText("deleted");
  await page.getByRole("button", { name: "Confirm deletion" }).click();
  await expect(page.getByText("Using settings saved on this computer")).toBeVisible();
});

test("rules edit and core refusal, limits validation, and keyboard navigation at 390 px", async ({
  page,
  request,
}) => {
  const scope = await visitProject(page, request, "Steady project", "rules");
  await page.getByRole("button", { name: "Add rule", exact: true }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Program", { exact: true }).fill("git");
  await sheet.getByRole("button", { name: "Add argument", exact: true }).click();
  await sheet.getByLabel("Argument 1", { exact: true }).fill("push");
  await shoot(page, "rule-editor");
  await sheet.getByRole("button", { name: "Save rule", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await page.getByRole("button", { name: "More for rule 1" }).click();
  await page.getByRole("menuitem", { name: "Edit rule" }).click();
  await sheet.getByLabel("Argument 1", { exact: true }).fill("status");
  await sheet.getByLabel("Decision", { exact: true }).click();
  await page.getByRole("option", { name: "Allow without asking" }).click();
  await sheet.getByRole("button", { name: "Remove argument 1", exact: true }).click();
  await sheet.getByRole("button", { name: "Save rule", exact: true }).click();
  await expect(sheet.getByRole("alert")).toContainText("Rule 1:");
  await shoot(page, "rule-refusal");
  await sheet.getByRole("button", { name: "Add argument", exact: true }).click();
  await sheet.getByLabel("Argument 1", { exact: true }).fill("status");
  await sheet.getByRole("button", { name: "Save rule", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  const rules = rulesViewSchema.parse(
    await core(request).call("GET", `/api/projects/${scope.id}/rules`),
  );
  expect(rules.rules[0]?.match.command).toEqual(["git", "status"]);
  expect(rules.rules[0]?.decision).toBe("allow");
  await page.locator("#limit-checkRounds").fill("-1");
  await page.getByRole("button", { name: "Save limits" }).click();
  await expect(page.locator("#limit-checkRounds")).toHaveAttribute("aria-invalid", "true");
  await page.locator("#limit-checkRounds").fill("3");
  await page.getByRole("button", { name: "Save limits" }).click();
  await expect(page.getByRole("button", { name: "Save limits" })).toBeDisabled();
  expect(
    projectConfigViewSchema.parse(
      await core(request).call("GET", `/api/projects/${scope.id}/config`),
    ).effective.limits.checkRounds,
  ).toBe(3);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  await shoot(page, "rules-limits", page.getByRole("heading", { name: "Limits", exact: true }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("tab", { name: "Notes", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox").fill("Project notes");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: "Notes", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("button", { name: "Add note", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(sheet.getByRole("combobox", { name: "Kind" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.type("Keyboard note");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Typed with the keyboard");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Keyboard note" })).toBeVisible();
  await noOverflow(page);
  await page.getByRole("button", { name: "Keyboard note" }).focus();
  await page.keyboard.press("Enter");
  await noOverflow(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Keyboard note" })).toBeFocused();
});

test("notes refuse duplicate titles, invalid references, and stale edits", async ({
  page,
  request,
}) => {
  const scope = await visitProject(page, request);
  await page.getByRole("button", { name: "Add note", exact: true }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Title", { exact: true }).fill("runtime CONTRACT");
  await sheet.getByRole("button", { name: "Save note" }).click();
  await expect(sheet.getByRole("alert")).toContainText("A note with this title already exists.");
  await sheet.getByLabel("Title", { exact: true }).fill("Files are checked");
  await sheet.getByRole("combobox", { name: "Kind" }).click();
  await page.getByRole("option", { name: "Fact", exact: true }).click();
  await sheet.getByRole("button", { name: "Save note" }).click();
  await expect(sheet.getByRole("alert")).toContainText("file");
  await sheet.getByRole("button", { name: "Add file" }).click();
  await sheet.getByLabel("File 1", { exact: true }).fill("missing.ts");
  await sheet.getByRole("button", { name: "Save note" }).click();
  await expect(sheet.getByRole("alert")).toContainText("missing.ts");
  await shoot(page, "note-refusal");
  await page.keyboard.press("Escape");
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  const original = noteViewSchema
    .array()
    .parse(await core(request).call("GET", `/api/projects/${scope.id}/notes`))
    .find((note) => note.title === "Runtime contract");
  if (!original) throw new Error("Missing agent note");
  await page.getByRole("button", { name: /Runtime contract/ }).click();
  await sheet.getByRole("button", { name: "Edit", exact: true }).click();
  await sheet.getByLabel("Text", { exact: true }).fill("My edit");
  await core(request).call("PATCH", `/api/notes/${original.id}`, {
    body: "Changed in another window",
    expectedRevision: original.revision,
  });
  await sheet.getByRole("button", { name: "Save note" }).click();
  await expect(sheet.getByRole("alert")).toContainText(
    "This changed since you opened it. Reload to see the latest.",
  );
  expect(
    noteViewSchema
      .array()
      .parse(await core(request).call("GET", `/api/projects/${scope.id}/notes`))
      .find((note) => note.id === original.id)?.body,
  ).toBe("Changed in another window");
});

test("navigation exposes project notes and rules, and the agent sheet shows its record", async ({
  page,
  request,
}) => {
  const scope = await visitProject(page, request);
  await page.getByRole("button", { name: "Project: Advisor history", exact: true }).click();
  await page.getByRole("menuitem", { name: "Project notes", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${scope.id}$`));
  await page.goto("/board");
  await page.getByRole("button", { name: "Project menu" }).click();
  await page.getByRole("menuitem", { name: "Project settings" }).click();
  await expect(page.getByRole("tab", { name: "Settings", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox").fill("Rules");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/view=rules/);
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox").fill("Advisor");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/advisor$/);
  await page.goto("/agents");
  await page.locator('[data-agent="Mira"]').getByRole("button").first().click();
  await expect(page.getByRole("region", { name: "Record", exact: true })).toContainText("12,000");
  await shoot(page, "agent-record", page.getByRole("heading", { name: "Record", exact: true }));
});

test("engines that do not ask show the core's rule limitation", async ({ page, request }) => {
  const scope = await project(request);
  const api = core(request);
  const agent = agentSchema.parse(
    await api.call("POST", "/api/agents", {
      name: "Exec worker",
      engineId: "fake-two-drivers",
      autonomy: "ask",
    }),
  );
  await api.call("POST", "/api/tasks", {
    title: "Exec task",
    prompt: "Do not start",
    projectId: scope.id,
    agentId: agent.id,
    isolation: "none",
  });
  await api.call("PUT", `/api/projects/${scope.id}/rules`, {
    rules: [
      { scope: {}, match: { kind: "execute", command: ["git", "push", "*"] }, decision: "deny" },
    ],
  });
  await visitProject(page, request, "Advisor history", "rules");
  const sentence =
    "Fake two drivers does not ask before acting, so this project's rules cannot stop it.";
  await expect(page.getByText(sentence, { exact: true })).toBeVisible();
  await shoot(page, "rules-engine-limit");
  await page.goto("/advisor");
  await expect(page.getByText(sentence, { exact: true })).toBeVisible();
});

test("Advisor loading and errors recover, and notes, settings and rules expose retry", async ({
  page,
  request,
}) => {
  const scope = await project(request);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/advisor?**", async (route) => {
    await gate;
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "History could not be read. Try again." }),
    });
  });
  await visitProject(page, request);
  await page.goto("/advisor");
  await expect(page.getByRole("status", { name: "Loading Waited for you" })).toBeVisible();
  release();
  await expect(page.getByText("Could not load the Advisor")).toBeVisible();
  await shoot(page, "advisor-error");
  await page.unroute("**/api/advisor?**");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("region", { name: "Numbers" })).toContainText("12,000");
  for (const [endpoint, view, headline] of [
    ["notes", "", "Could not load notes"],
    ["config", "settings", "Could not load project settings"],
    ["rules", "rules", "Could not load rules and limits"],
  ] as const) {
    const route = `**/api/projects/${scope.id}/${endpoint}`;
    await page.route(route, (intercept) =>
      intercept.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Read failed. Try again." }),
      }),
    );
    await page.goto(`/projects/${scope.id}${view ? `?view=${view}` : ""}`);
    await expect(page.getByText(headline)).toBeVisible();
    await shoot(page, `project-${endpoint}-error`);
    await page.unroute(route);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText(headline)).toHaveCount(0);
  }
});

test("rule ordering and deletion preserve a list changed in another window", async ({
  page,
  request,
}) => {
  const api = core(request);
  const scope = await api.project();
  const rules = [
    { scope: {}, match: { kind: "edit", path: ".env*" }, decision: "deny" },
    { scope: {}, match: { kind: "execute", command: ["git", "push", "*"] }, decision: "deny" },
  ];
  await api.call("POST", "/api/agents", { name: "__all", engineId: "fake", autonomy: "ask" });
  await api.call("PUT", `/api/projects/${scope.id}/rules`, { rules });
  await openApp(page, `/projects/${scope.id}?view=rules`, { sample: false });
  await page.getByRole("button", { name: "More for rule 1" }).click();
  await page.getByRole("menuitem", { name: "Delete rule" }).click();
  await api.call("PUT", `/api/projects/${scope.id}/rules`, { rules: [...rules].reverse() });
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete rule", exact: true })
    .click();
  await expect(page.getByRole("alertdialog").getByRole("alert")).toContainText(
    "This changed since you opened it. Reload to see the latest.",
  );
  expect(
    rulesViewSchema.parse(await api.call("GET", `/api/projects/${scope.id}/rules`)).rules,
  ).toHaveLength(2);
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "More for rule 1" }).click();
  await page.getByRole("menuitem", { name: "Move down" }).click();
  await expect(page.locator('[data-focus-row="rule-0"]')).toContainText(".env*");
  await page.getByRole("button", { name: "More for rule 1" }).click();
  await page.getByRole("menuitem", { name: "Delete rule" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete rule", exact: true })
    .click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.locator('[data-focus-row="rule-0"]')).toContainText("git push");
  expect(
    rulesViewSchema.parse(await api.call("GET", `/api/projects/${scope.id}/rules`)).rules,
  ).toHaveLength(1);
  await page.getByRole("button", { name: "More for rule 1" }).click();
  await page.getByRole("menuitem", { name: "Edit rule" }).click();
  await page.getByRole("dialog").getByRole("combobox", { name: "Agent", exact: true }).click();
  await page.getByRole("option", { name: "__all", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Save rule" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(
    rulesViewSchema.parse(await api.call("GET", `/api/projects/${scope.id}/rules`)).rules[0]?.scope
      .agent,
  ).toBe("__all");
});

test("every page fits 390 px and stays operable in both themes", async ({ page, request }) => {
  const scope = await visitProject(page, request);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    for (const path of [
      "/advisor",
      `/projects/${scope.id}`,
      `/projects/${scope.id}?view=settings`,
      `/projects/${scope.id}?view=rules`,
      "/inbox",
    ]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await noOverflow(page);
      if (path.endsWith("view=rules")) {
        await page.getByRole("button", { name: "Save limits" }).scrollIntoViewIfNeeded();
        await expect(page.getByRole("button", { name: "Save limits" })).toBeVisible();
      }
    }
  }
});
