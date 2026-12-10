import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Engine, PublicConnection } from "@shared/contracts";
import { sampleEngine } from "../src/web/app/preview/sample-data";
import { openApp, SAMPLE } from "./support";

const NO_MCP = "It can't use connections, post in rooms or ask you questions.";
const WORK_FREELY =
  "Your connections work only for agents set to “Work freely”; with “Ask first” their tools are refused.";

/** Engines in every state the screen has to explain; ids the real core doesn't have. */
const ENGINES: Engine[] = [
  sampleEngine("sample-missing", {
    label: "Missing CLI",
    installHint:
      "Install Missing CLI (`npm install -g missing-cli`) and sign in with `missing login`.",
    status: {
      installed: false,
      version: null,
      loggedIn: null,
      problem: '"missing" was not found on PATH',
    },
  }),
  sampleEngine("sample-signed-out", {
    label: "Signed-out CLI",
    drivers: ["exec"],
    driver: "exec",
    asksPermission: false,
    models: [{ id: "m1", name: "Model One", description: null }],
    status: {
      loggedIn: false,
      notice:
        "Not signed in. Run `gemini` once and sign in, or set GEMINI_API_KEY. Google AI Pro/Ultra sign-ins are no longer served by Gemini CLI; use Antigravity for those.",
    },
  }),
  sampleEngine("sample-old", {
    label: "Old CLI",
    status: {
      loggedIn: true,
      notice:
        "Model Two needs Old CLI 2.0.0 or newer; this one is 1.0.0. Upgrade: `npm install -g old-cli`.",
    },
  }),
  sampleEngine("sample-two", {
    label: "Two-driver CLI",
    drivers: ["exec", "acp"],
    driver: "exec",
    asksPermission: false,
    mcp: true,
    experimental: true,
  }),
  sampleEngine("sample-nomcp", {
    label: "No-MCP CLI",
    drivers: ["exec"],
    driver: "exec",
    asksPermission: false,
    mcp: false,
    status: { loggedIn: null },
  }),
  sampleEngine("sample-checking", { label: "Checking CLI", status: null }),
  sampleEngine("claude-code", {
    label: "Claude Code",
    status: {
      loggedIn: null,
      notice:
        "ANTHROPIC_API_KEY is set, so Claude Code bills that key at API rates instead of your Claude plan.",
    },
  }),
];

const CONNECTIONS: PublicConnection[] = [
  {
    id: "con000000001",
    name: "GitHub",
    transport: "stdio",
    enabled: true,
    createdAt: Date.now(),
    config: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      envKeys: ["GITHUB_TOKEN"],
    },
  },
  {
    id: "con000000002",
    name: "Linear",
    transport: "http",
    enabled: false,
    createdAt: Date.now(),
    config: { url: "https://mcp.linear.app/…", headerNames: ["Authorization"] },
  },
];

/** Serves the sample crew plus `ENGINES` (and `CONNECTIONS` when asked) instead of the core's. */
async function openWithSample(page: Page, path: string, options: { connections?: boolean } = {}) {
  const state = JSON.stringify({ ...SAMPLE, engines: ENGINES });
  await page.route("**/api/state", (route) =>
    route.fulfill({ contentType: "application/json", body: state }),
  );
  // The sample projects are not in the core; say the first is a git repository.
  await page.route("**/api/projects/*/branches", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ branches: ["main"], current: "main" }),
    }),
  );
  if (options.connections) {
    const body = JSON.stringify(CONNECTIONS);
    await page.route("**/api/connections", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ contentType: "application/json", body })
        : route.fallback(),
    );
  }
  // No live frames: a detection finishing in the real core must not replace these engines.
  await page.routeWebSocket("**/ws", () => {});
  await openApp(page, path, { sample: false });
}

const card = (page: Page, label: string) => page.getByRole("article", { name: label });

test.describe("settings, from injected state", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("each engine state says what it is and how to fix it", async ({ page }) => {
    await openWithSample(page, "/settings?section=engines");
    await expect(page.getByRole("heading", { level: 2, name: "Engines" })).toBeVisible();

    const missing = card(page, "Missing CLI");
    await expect(missing.getByTestId("engine-health")).toHaveText("Not installed");
    await expect(missing.locator("code", { hasText: "npm install -g missing-cli" })).toBeVisible();
    await expect(
      missing.getByRole("button", { name: "Copy “npm install -g missing-cli”" }),
    ).toBeVisible();

    const signedOut = card(page, "Signed-out CLI");
    await expect(signedOut.getByTestId("engine-health")).toHaveText("Not signed in");
    await expect(signedOut.getByText("Not signed in", { exact: true }).last()).toBeVisible();
    await expect(signedOut.getByText(/no longer served by Gemini CLI/)).toBeVisible();
    await expect(signedOut.getByText(WORK_FREELY)).toBeVisible();

    const old = card(page, "Old CLI");
    await expect(old.getByTestId("engine-health")).toHaveText("Needs attention");
    await expect(old.locator("code", { hasText: "npm install -g old-cli" })).toBeVisible();

    const checking = card(page, "Checking CLI");
    await expect(checking.getByTestId("engine-health")).toHaveText("Checking…");

    // "Signed in" only when the engine itself said so.
    const noMcp = card(page, "No-MCP CLI");
    await expect(noMcp.getByTestId("engine-health")).toHaveText("Installed");
    await expect(noMcp.getByText("Not checked — this engine doesn't say")).toBeVisible();
    await expect(noMcp.getByText(NO_MCP)).toBeVisible();
  });

  test("Claude Code says how it is billed, and a billing notice sits right under it", async ({
    page,
  }) => {
    await openWithSample(page, "/settings?section=engines");
    const claude = card(page, "Claude Code");
    const billing = claude.getByTestId("claude-billing");
    await expect(billing).toContainText(
      "Runs through the Claude Agent SDK. Today this counts against your Claude plan's usage limits.",
    );
    const link = billing.getByRole("link", { name: /Learn more/ });
    await expect(link).toHaveAttribute(
      "href",
      "https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan",
    );
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    const notice = claude.getByTestId("engine-notice");
    await expect(notice).toContainText("bills that key at API rates instead of your Claude plan");
    await expect(notice).toHaveClass(/bg-warning-tint/);
    expect(await billing.evaluate((el) => el.nextElementSibling?.getAttribute("data-testid"))).toBe(
      "engine-notice",
    );
    // Only Claude Code carries the billing line.
    await expect(page.getByTestId("claude-billing")).toHaveCount(1);
  });

  test("an engine with two drivers offers both, each with what it means", async ({ page }) => {
    await openWithSample(page, "/settings?section=engines");
    const two = card(page, "Two-driver CLI");
    const group = two.getByRole("radiogroup", { name: "Two-driver CLI driver" });
    await expect(group.getByRole("radio", { name: "Command line" })).toBeChecked();
    await expect(group.getByRole("radio", { name: "Agent protocol" })).not.toBeChecked();
    await expect(
      two.getByText(/never stops to ask, so with “Ask first” it can read/),
    ).toBeVisible();
    await expect(two.getByText(WORK_FREELY)).toBeVisible();
    await expect(two.getByText(/can stop to ask you before it acts/)).toBeVisible();
    await expect(two.getByText("Experimental")).toBeVisible();
    // A one-driver engine has no choice to make.
    await expect(card(page, "Old CLI").getByRole("radiogroup")).toHaveCount(0);
  });

  test("connections name the engines that can't use them", async ({ page }) => {
    await openWithSample(page, "/settings?section=connections", { connections: true });
    const limits = page.getByTestId("connection-engine-limits");
    await expect(limits).toContainText("Agents on No-MCP CLI don't get connections");
    await expect(limits).toContainText(
      "Agents on Signed-out CLI, Two-driver CLI (Command line) get connections only when set to “Work freely”",
    );
    const github = page.getByRole("listitem").filter({ hasText: "GitHub" });
    await expect(github).toContainText("npx -y @modelcontextprotocol/server-github");
    await expect(github).toContainText("Secret set: GITHUB_TOKEN");
    // A web address shows only its origin.
    const linear = page.getByRole("listitem").filter({ hasText: "Linear" });
    await expect(linear).toContainText("https://mcp.linear.app");
    await expect(linear).not.toContainText("…");
    await expect(linear.getByRole("switch")).not.toBeChecked();
  });

  test("an unknown section is General and an unknown project says so", async ({ page }) => {
    await openWithSample(page, "/settings?section=nope");
    await expect(page.getByRole("heading", { level: 2, name: "General" })).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", {
        name: "General",
      }),
    ).toHaveAttribute("aria-current", "page");

    await page.goto("/settings?section=projects&project=prj999999999");
    await expect(page.getByText("This project no longer exists.")).toBeVisible();
    await page.getByRole("link", { name: "All projects" }).click();
    await expect(page.getByRole("link", { name: /Acme web/ })).toBeVisible();
  });

  test("notifications explain a browser that can't or won't show them", async ({ page }) => {
    await page.addInitScript(() => {
      Reflect.deleteProperty(window, "Notification");
    });
    await openWithSample(page, "/settings");
    await expect(page.getByRole("switch", { name: "Notifications" })).toBeDisabled();
    await expect(page.getByText("This browser can't show notifications.")).toBeVisible();
  });

  test("notifications are off until turned on; a refusal is explained", async ({ page }) => {
    // The browser's permission, staged: it persists like a real one and answers as told.
    await page.addInitScript(() => {
      const read = () => localStorage.getItem("e2e.permission") ?? "default";
      const fake = {
        get permission() {
          return read();
        },
        requestPermission: async () => {
          const answer = localStorage.getItem("e2e.answer") ?? "granted";
          localStorage.setItem("e2e.permission", answer);
          return answer;
        },
      };
      Object.defineProperty(window, "Notification", { value: fake, configurable: true });
    });
    await openWithSample(page, "/settings");
    const toggle = page.getByRole("switch", { name: "Notifications" });
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await page.reload();
    await expect(page.getByRole("switch", { name: "Notifications" })).toBeChecked();

    // Blocked in the browser afterwards: off, and the page says how to allow them.
    await page.evaluate(() => localStorage.setItem("e2e.permission", "denied"));
    await page.reload();
    await expect(page.getByRole("switch", { name: "Notifications" })).not.toBeChecked();
    await expect(page.getByRole("switch", { name: "Notifications" })).toBeDisabled();
    await expect(page.getByText(/Your browser blocks notifications from Vataha/)).toBeVisible();
  });
});

test.describe("settings, against the real core", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("a driver choice is saved and kept after a reload", async ({ page }) => {
    await openApp(page, "/settings?section=engines", { sample: false });
    const gemini = card(page, "Gemini CLI");
    const group = gemini.getByRole("radiogroup", { name: "Gemini CLI driver" });
    const exec = group.getByRole("radio", { name: "Command line" });
    const acp = group.getByRole("radio", { name: "Agent protocol" });
    await expect(exec).toBeChecked();

    await acp.click();
    await expect(
      gemini.getByText(/Sessions already started keep the Command line driver/),
    ).toBeVisible();
    await page.reload();
    await expect(
      card(page, "Gemini CLI").getByRole("radio", { name: "Agent protocol" }),
    ).toBeChecked();

    // Back to the default, so other specs see the core as it started.
    await card(page, "Gemini CLI").getByRole("radio", { name: "Command line" }).click();
    await expect(
      card(page, "Gemini CLI").getByRole("radio", { name: "Command line" }),
    ).toBeChecked();
  });

  test("a connection's secret is written once and never shown again", async ({ page }) => {
    const secret = "s3cret-value-never-shown";
    await openApp(page, "/settings?section=connections", { sample: false });
    await expect(page.getByText("No connections yet")).toBeVisible();

    const add = page.getByRole("button", { name: "Add connection" });
    await add.click();
    let dialog = page.getByRole("dialog", { name: "Add connection" });
    // Escape closes it and focus goes back to the button.
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(add).toBeFocused();

    await add.click();
    dialog = page.getByRole("dialog", { name: "Add connection" });
    await dialog.getByRole("button", { name: "Add connection" }).click();
    await expect(dialog.getByText("Give the connection a name.")).toBeVisible();

    await dialog.getByLabel("Name", { exact: true }).fill("Test server");
    await dialog.getByLabel("Command", { exact: true }).fill("npx");
    await dialog.getByLabel("Arguments").fill("-y\n@acme/server");
    await dialog.getByRole("button", { name: "Add variable" }).click();
    await dialog.getByLabel("variable name").fill("API_TOKEN");
    await dialog.getByLabel("Value for API_TOKEN").fill(secret);
    await dialog.getByRole("button", { name: "Add connection" }).click();
    await expect(dialog).toBeHidden();

    const row = page.getByRole("listitem").filter({ hasText: "Test server" });
    await expect(row).toContainText("npx -y @acme/server");
    await expect(row).toContainText("Secret set: API_TOKEN");
    expect(await page.content()).not.toContain(secret);

    // Edit: the saved secret shows as set, never as text; replace it and rename.
    await row.getByRole("button", { name: "Edit" }).click();
    dialog = page.getByRole("dialog", { name: "Edit Test server" });
    const secretRow = dialog.getByTestId("secret-row");
    await expect(secretRow).toContainText("API_TOKEN");
    await expect(secretRow.getByText("Set", { exact: true })).toBeVisible();
    expect(await page.content()).not.toContain(secret);
    await secretRow.getByRole("button", { name: "Replace" }).click();
    await dialog.getByLabel("New value for API_TOKEN").fill("another-secret");
    await dialog.getByLabel("Name", { exact: true }).fill("Test server 2");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();
    const renamed = page.getByRole("listitem").filter({ hasText: "Test server 2" });
    await expect(renamed).toBeVisible();

    // A name clash is the core's refusal, shown next to the name.
    await page.getByRole("button", { name: "Add connection" }).click();
    dialog = page.getByRole("dialog", { name: "Add connection" });
    await dialog.getByLabel("Name", { exact: true }).fill("Test server 2");
    await dialog.getByLabel("Command", { exact: true }).fill("npx");
    await dialog.getByRole("button", { name: "Add connection" }).click();
    await expect(dialog.getByText("A connection with this name already exists.")).toBeVisible();
    await page.keyboard.press("Escape");

    // Turning it off is saved at once.
    await renamed.getByRole("switch").click();
    await expect(renamed.getByRole("switch")).not.toBeChecked();
    await page.reload();
    const reloaded = page.getByRole("listitem").filter({ hasText: "Test server 2" });
    await expect(reloaded.getByRole("switch")).not.toBeChecked();
    expect(await page.content()).not.toContain("another-secret");

    await reloaded.getByRole("button", { name: "More for Test server 2" }).click();
    await page.getByRole("menuitem", { name: "Remove connection…" }).click();
    const confirm = page.getByRole("dialog", { name: "Remove Test server 2?" });
    await expect(confirm).toContainText("saved secrets are deleted");
    await confirm.getByRole("button", { name: "Remove connection" }).click();
    await expect(page.getByText("No connections yet")).toBeVisible();
  });

  test("a project is added, its commands edited, and a bad folder refused", async ({ page }) => {
    const root = mkdtempSync(join(tmpdir(), "vataha-settings-"));
    const folder = join(root, "acme-app");
    mkdirSync(folder);
    try {
      await openApp(page, "/settings?section=projects", { sample: false });
      await expect(page.getByText("No projects yet")).toBeVisible();

      await page.getByRole("button", { name: "Add project" }).click();
      const dialog = page.getByRole("dialog", { name: "Add project" });
      await dialog.getByLabel("Folder").fill("code/app");
      await dialog.getByRole("button", { name: "Add project" }).click();
      await expect(dialog.getByText("Use the full path, starting with / or ~/.")).toBeVisible();

      const nowhere = join(root, "not-here");
      await dialog.getByLabel("Folder").fill(nowhere);
      await dialog.getByRole("button", { name: "Add project" }).click();
      await expect(dialog.getByText(`There is no folder at ${nowhere}`)).toBeVisible();
      await expect(dialog.getByLabel("Folder")).toHaveAttribute("aria-invalid", "true");

      await dialog.getByLabel("Folder").fill(folder);
      await dialog.getByRole("button", { name: "Add project" }).click();
      await expect(dialog).toBeHidden();
      await expect(page).toHaveURL(/section=projects&project=/);
      await expect(page.getByRole("heading", { level: 2, name: "acme-app" })).toBeVisible();
      await expect(page.getByText("This folder isn't a git repository")).toBeVisible();

      await page.getByLabel("Setup command").fill("bun install");
      await page.getByLabel("Check command").fill("bun test");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Saved.")).toBeVisible();
      await page.reload();
      await expect(page.getByLabel("Setup command")).toHaveValue("bun install");
      await expect(page.getByLabel("Check command")).toHaveValue("bun test");

      // A second project in the same folder is the core's refusal.
      await page.getByRole("link", { name: "All projects" }).click();
      await page.getByRole("button", { name: "Add project" }).click();
      await dialog.getByLabel("Folder").fill(folder);
      await dialog.getByRole("button", { name: "Add project" }).click();
      await expect(
        dialog.getByText('This folder is already the project "acme-app".'),
      ).toBeVisible();
      await page.keyboard.press("Escape");

      await page.getByRole("link", { name: /acme-app/ }).click();
      await page.getByRole("button", { name: "More for acme-app" }).click();
      await page.getByRole("menuitem", { name: "Remove project…" }).click();
      const confirm = page.getByRole("dialog", { name: "Remove acme-app?" });
      await expect(confirm).toContainText("stay on your computer");
      await confirm.getByRole("button", { name: "Remove project" }).click();
      await expect(page.getByText("No projects yet")).toBeVisible();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("the theme survives a reload", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await openApp(page, "/settings", { sample: false });
    const theme = page.getByRole("radiogroup", { name: "Theme" });
    await theme.getByRole("radio", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await page.reload();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expect(
      page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Dark" }),
    ).toBeChecked();
    await page
      .getByRole("radiogroup", { name: "Theme" })
      .getByRole("radio", { name: "Auto" })
      .click();
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  });
});

// ─── Screenshots for review: `VATAHA_SHOTS_DIR=<folder> VATAHA_E2E_PORT=… bun run e2e` ─────

const SHOTS = process.env.VATAHA_SHOTS_DIR;

test.describe("settings screenshots", () => {
  test.skip(!SHOTS, "VATAHA_SHOTS_DIR is not set");
  const sizes = [
    { name: "1440", width: 1440, height: 900 },
    { name: "390", width: 390, height: 844 },
  ];
  for (const theme of ["light", "dark"] as const) {
    for (const size of sizes) {
      test(`${theme} ${size.name}`, async ({ page }) => {
        const dir = SHOTS ?? "";
        // The page scrolls inside the content panel: grow the window to show all of it.
        const shot = async (name: string, target: Page | Locator = page) => {
          const path = join(dir, `${name}-${theme}-${size.name}.png`);
          if (target !== page) return target.screenshot({ path });
          const content = await page
            .getByTestId("settings-scroll")
            .evaluate((el) => el.scrollHeight + 80);
          await page.setViewportSize({
            width: size.width,
            height: Math.max(size.height, content),
          });
          await page.screenshot({ path, fullPage: true });
          await page.setViewportSize({ width: size.width, height: size.height });
        };
        await page.setViewportSize({ width: size.width, height: size.height });
        await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
        await openWithSample(page, "/settings", { connections: true });

        await shot("general");
        await page.goto("/settings?section=engines");
        await expect(page.getByRole("article").first()).toBeVisible();
        await shot("engines");
        await page.getByRole("button", { name: "Add engine" }).click();
        await shot("dialog-add-engine", page.getByRole("dialog"));
        await page.keyboard.press("Escape");

        await page.goto("/settings?section=connections");
        await expect(page.getByText("GitHub", { exact: true })).toBeVisible();
        await shot("connections");
        await page.getByRole("button", { name: "Add connection" }).click();
        await page.getByRole("button", { name: "Add variable" }).click();
        await shot("dialog-add-connection", page.getByRole("dialog"));
        await page.keyboard.press("Escape");
        await page
          .getByRole("listitem")
          .filter({ hasText: "Linear" })
          .getByRole("button", { name: "Edit" })
          .click();
        await shot("dialog-edit-connection", page.getByRole("dialog"));
        await page.keyboard.press("Escape");

        await page.goto("/settings?section=projects");
        await expect(page.getByRole("list", { name: "Projects" })).toContainText("Acme web");
        await shot("projects");
        await page.getByRole("button", { name: "Add project" }).click();
        await page.getByRole("dialog").getByLabel("Folder").fill("relative/path");
        await page.getByRole("dialog").getByRole("button", { name: "Add project" }).click();
        await shot("dialog-add-project", page.getByRole("dialog"));
        await page.keyboard.press("Escape");
        await page.getByRole("link", { name: /Acme web/ }).click();
        await expect(page.getByRole("heading", { level: 2, name: "Acme web" })).toBeVisible();
        await shot("project-detail");
        await page.getByRole("button", { name: "More for Acme web" }).click();
        await page.getByRole("menuitem", { name: "Remove project…" }).click();
        await shot("dialog-remove-project", page.getByRole("dialog"));
      });
    }
  }
});
