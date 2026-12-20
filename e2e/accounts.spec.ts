import { expect, type Page, test } from "@playwright/test";
import { type Agent, type Engine, engineSchema } from "@shared/contracts";
import { REVISION_CONFLICT } from "@shared/revision";
import { sampleEngine } from "../src/web/app/preview/sample-data";
import { core, crewState, openCrew, shoot } from "./crew";
import { openApp } from "./support";

async function manage(page: Page, name: string) {
  await page
    .getByRole("article", { name, exact: true })
    .getByRole("button", { name: /Manage|Set up/ })
    .click();
  return page.getByRole("dialog", { name, exact: true });
}

test.describe("engine accounts", { tag: "@core" }, () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("create, select for an Agent, refresh, keep a conflicted draft, and refuse removal while used", async ({
    page,
    request,
  }) => {
    const api = core(request);
    const name = `Work ${api.unique()}`;
    await openApp(page, "/settings?section=engines", { sample: false });
    await page.getByRole("button", { name: "Add engine" }).click();
    await page.getByRole("menuitem", { name: "Another account…" }).click();
    const add = page.getByRole("dialog", { name: "Add account" });
    await add.getByLabel("Account name").fill(name);
    await shoot(page, "account-add");
    await add.getByRole("button", { name: "Add account", exact: true }).click();
    const details = page.getByRole("dialog", { name: `Fake engine · ${name}`, exact: true });
    await expect(details).toBeVisible();
    await expect(details.getByLabel("Configuration folder", { exact: true })).toHaveValue(
      /accounts[/\\]account-/,
    );
    await expect(details.getByRole("button", { name: "Refresh models" })).toBeEnabled();
    await details.getByRole("button", { name: "Refresh models" }).click();
    await expect(details.getByRole("list", { name: `Fake engine · ${name} models` })).toContainText(
      "fake-small",
    );
    await shoot(page, "account-manage");
    await details.getByRole("button", { name: "Done", exact: true }).click();
    await shoot(page, "accounts-list");

    const account = engineSchema.parse(
      (await api.call<Engine[]>("GET", "/api/engines")).find(
        (engine) => engine.account?.name === name,
      ),
    );
    await page.goto("/agents");
    await page.getByRole("button", { name: "New agent", exact: true }).click();
    const agentDialog = page.getByRole("dialog", { name: "New agent" });
    await agentDialog.getByLabel("Name", { exact: true }).fill(`Account Agent ${name}`);
    await agentDialog.getByLabel("Engine", { exact: true }).click();
    await page.getByRole("option", { name: `Fake engine · ${name}`, exact: true }).click();
    await shoot(page, "agent-account-picker");
    await agentDialog.getByRole("button", { name: "Create agent" }).click();
    await expect(agentDialog).toBeHidden();
    const agent = (await api.call<Agent[]>("GET", "/api/agents")).find(
      (entry) => entry.name === `Account Agent ${name}`,
    );
    expect(agent?.engineId).toBe(account.id);

    await page.goto("/settings?section=engines");
    await (await manage(page, account.label)).getByRole("button", { name: "Edit account" }).click();
    const edit = page.getByRole("dialog", { name: "Edit account" });
    await edit.getByLabel("Account name").fill(`${name} draft`);
    await api.call("PATCH", `/api/engines/accounts/${account.id}`, {
      name: `${name} other window`,
      expectedRevision: account.revision,
    });
    await edit.getByRole("button", { name: "Save changes" }).click();
    await expect(edit.getByRole("alert")).toContainText(REVISION_CONFLICT);
    await expect(edit.getByLabel("Account name")).toHaveValue(`${name} draft`);
    await shoot(page, "account-conflict");
    await edit.getByRole("button", { name: "Reload latest · keep my draft" }).click();
    await expect(edit.getByRole("status")).toContainText(`${name} other window`);
    await expect(edit.getByLabel("Account name")).toHaveValue(`${name} draft`);
    await edit.getByRole("button", { name: "Save changes" }).click();
    const renamed = page.getByRole("dialog", { name: `Fake engine · ${name} draft`, exact: true });
    await expect(renamed).toBeVisible();
    await renamed.getByRole("button", { name: "Edit account" }).click();
    await edit.getByRole("button", { name: "Remove account…" }).click();
    const confirm = page.getByRole("alertdialog");
    await confirm.getByRole("button", { name: "Remove account", exact: true }).click();
    await expect(confirm.getByRole("alert")).toContainText("used by an Agent");
    await shoot(page, "account-removal-refused");
  });

  test("repeated saves create one account, and an unused account can be removed", async ({
    page,
    request,
  }) => {
    const api = core(request);
    const name = `Single ${api.unique()}`;
    let writes = 0;
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/engines/accounts", async (route) => {
      writes++;
      const response = await route.fetch();
      await pending;
      await route.fulfill({ response });
    });
    await openApp(page, "/settings?section=engines", { sample: false });
    await page.getByRole("button", { name: "Add engine" }).click();
    await page.getByRole("menuitem", { name: "Another account…" }).click();
    const add = page.getByRole("dialog", { name: "Add account" });
    await add.getByLabel("Account name").fill(name);
    await add.getByRole("button", { name: "Add account", exact: true }).dblclick();
    await expect(add.getByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(writes).toBe(1);
    release();
    const details = page.getByRole("dialog", { name: `Fake engine · ${name}`, exact: true });
    await details.getByRole("button", { name: "Edit account" }).click();
    await page.getByRole("button", { name: "Remove account…" }).click();
    const confirm = page.getByRole("alertdialog");
    await confirm.getByRole("button", { name: "Remove account", exact: true }).click();
    await expect(confirm).toBeHidden();
    await expect(page.getByRole("article", { name: `Fake engine · ${name}` })).toHaveCount(0);
  });
});

test.describe("account setup states", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test("unknown models, isolated sign-in and refresh errors stay readable in both themes", async ({
    page,
  }) => {
    const engine = sampleEngine("account-preview", {
      label: "Claude Code · Work",
      builtin: false,
      account: {
        engineId: "claude-code",
        name: "Work",
        directory: "/Users/sample/Vataha accounts/Work",
        command: null,
      },
      launch: { command: "claude", args: [] },
      requires: "claude",
      setup: {
        shell: "posix",
        loginCommand:
          "env -u ANTHROPIC_API_KEY CLAUDE_CONFIG_DIR='/Users/sample/Vataha accounts/Work' claude auth login",
      },
      models: [],
      modelDiscovery: { source: "unknown", checkedAt: null, problem: null },
    });
    await openCrew(page, "/settings?section=engines", {
      state: {
        ...crewState(),
        engines: [
          engine,
          sampleEngine("preview-missing", {
            label: "Missing engine",
            installHint: "Install with `npm install -g example-cli`.",
            status: {
              installed: false,
              loggedIn: null,
              version: null,
              problem: "The engine was not found on PATH",
            },
          }),
        ],
      },
    });
    const details = await manage(page, engine.label);
    await expect(details.getByText("Models not known yet")).toBeVisible();
    await details.getByRole("button", { name: "How models are learned" }).click();
    await expect(page.getByText(/Vataha asks this account for models/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText(/Vataha asks this account for models/)).toBeHidden();
    await expect(details).toBeVisible();
    await expect(details.getByLabel("Sign-in command", { exact: true })).toHaveAttribute(
      "readonly",
    );
    // Chromium headless prompts for clipboard access; Firefox/WebKit require the click instead.
    if (test.info().project.use.browserName === "chromium") {
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    }
    await details.getByRole("button", { name: "Copy sign-in command", exact: true }).click();
    await expect(details.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
    await shoot(page, "account-sign-in-unknown-models");
    await page.route("**/api/engines/account-preview/models/refresh", (route) =>
      route.fulfill({
        status: 502,
        json: { error: "Models could not be refreshed. Sign in and try again." },
      }),
    );
    await details.getByRole("button", { name: "Refresh models" }).click();
    await expect(details.getByRole("alert")).toContainText("Sign in and try again");
    await shoot(page, "account-models-error");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await details.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    ).toBe(true);
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("article", { name: engine.label }).getByRole("button", { name: "Manage" }),
    ).toBeFocused();
    const missing = await manage(page, "Missing engine");
    await missing.getByText("Install instructions", { exact: true }).click();
    await expect(missing.getByLabel("Install command", { exact: true })).toHaveValue(
      "npm install -g example-cli",
    );
    await shoot(page, "engine-install");
  });
});

test("account removal shows named dependents in both themes @core", async ({ page, request }) => {
  const api = core(request);
  const account = await api.call<Engine>("POST", "/api/engines/accounts", {
    engineId: "fake",
    name: `Billing ${api.unique()}`,
  });
  await api.call("POST", "/api/agents", {
    name: `Billing Agent ${api.unique()}`,
    engineId: account.id,
  });
  await openApp(page, "/settings?section=engines", { sample: false });
  const details = await manage(page, account.label);
  await details.getByRole("button", { name: "Edit account" }).click();
  await page.getByRole("button", { name: "Remove account…" }).click();
  const confirm = page.getByRole("alertdialog");
  await confirm.getByRole("button", { name: "Remove account", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(confirm.getByRole("alert")).toContainText("Billing Agent");
  await shoot(page, "review-account-dependents");
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(page.getByRole("button", { name: "Remove account…" })).toBeFocused();
});

test("reported exec models remain visible after a failed refresh", async ({ page }) => {
  const engine = sampleEngine("account-exec-preview", {
    label: "Codex · Work",
    driver: "exec",
    drivers: ["exec"],
    exec: { command: "fixture-cli", args: [], adapter: "codex" },
    models: [{ id: "private-model", name: "Private model", description: null }],
    modelDiscovery: { source: "reported", checkedAt: Date.now(), problem: null },
  });
  await openCrew(page, "/settings?section=engines", {
    state: { ...crewState(), engines: [engine] },
  });
  await page.route(`**/api/engines/${engine.id}/models/refresh`, (route) =>
    route.fulfill({
      json: {
        ...engine,
        modelDiscovery: {
          ...engine.modelDiscovery,
          problem: "Models could not be refreshed. Check sign-in and try again.",
        },
      },
    }),
  );
  const details = await manage(page, engine.label);
  await details.getByRole("button", { name: "Refresh models" }).click();
  await expect(details.getByRole("alert")).toContainText("Check sign-in and try again");
  await expect(details.getByRole("list", { name: `${engine.label} models` })).toContainText(
    "Private model",
  );
  await expect(details.getByText("Models from this account", { exact: true })).toBeVisible();
  await shoot(page, "review-exec-discovery-failure");
});
