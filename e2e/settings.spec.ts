import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { ProjectConfigView } from "@shared/config";
import type { Agent, Engine, Project, PublicConnection, Task } from "@shared/contracts";
import { DEFAULT_LIMITS } from "@shared/limits";
import { SAMPLE_PROJECT_ID, sampleEngine } from "../src/web/app/preview/sample-data";
import { openApp, SAMPLE, token } from "./support";

const NO_MCP = "It can't use connections, post in rooms or ask you questions.";
const WORK_FREELY =
  "It uses your connections only for agents set to “Work freely”: under “Ask first” it refuses their tools, and the session's first message says which. Vataha's own tools work either way.";
/** A Codex-style command line: refuses a connection's tools under "Ask first". */
const CODEX_LINE = { command: "codex", args: [], adapter: "codex" as const };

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
    exec: CODEX_LINE,
    followsRules: false,
    capabilities: { exec: { followsRules: false, connections: "free-only" } },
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
    exec: CODEX_LINE,
    followsRules: false,
    mcp: true,
    capabilities: {
      exec: { followsRules: false, connections: "free-only" },
      acp: { followsRules: true, connections: "always" },
    },
    experimental: true,
  }),
  sampleEngine("sample-nomcp", {
    label: "No-MCP CLI",
    drivers: ["exec"],
    driver: "exec",
    followsRules: false,
    mcp: false,
    status: { loggedIn: null },
  }),
  sampleEngine("sample-checking", { label: "Checking CLI", status: null }),
  sampleEngine("broken-tool", {
    label: "Broken tool",
    builtin: false,
    launch: { command: "/usr/bin/false", args: ["--acp"] },
    requires: "/usr/bin/false",
    installHint: 'Install "/usr/bin/false" or fix the command in Settings → Engines.',
    status: { loggedIn: null, problem: "`/usr/bin/false --version` exited with code 1" },
  }),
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
async function openWithSample(
  page: Page,
  path: string,
  options: {
    connections?: PublicConnection[] | boolean;
    engines?: Engine[];
    projects?: Project[];
  } = {},
) {
  const state = JSON.stringify({
    ...SAMPLE,
    engines: options.engines ?? ENGINES,
    projects: options.projects ?? SAMPLE.projects,
  });
  await page.route("**/api/state", (route) =>
    route.fulfill({ contentType: "application/json", body: state }),
  );
  await page.route("**/api/projects/*/config", (route) => {
    const project = (options.projects ?? SAMPLE.projects).find((p) =>
      route.request().url().includes(p.id),
    );
    if (!project) return route.fallback();
    const effective = {
      setupCommand: project.setupCommand,
      checkCommand: project.checkCommand,
      copyFiles: [],
      branchTemplate: null,
      defaultAgent: null,
      instructions: "",
      limits: DEFAULT_LIMITS,
      rules: [],
    };
    return route.fulfill({
      json: {
        projectId: project.id,
        revision: 0,
        source: "database",
        stored: {
          setupCommand: project.setupCommand ?? undefined,
          checkCommand: project.checkCommand ?? undefined,
        },
        effective,
        file: { path: `${project.path}/.vataha/project.json`, state: "missing", hash: null },
        review: null,
      },
    });
  });
  // The sample projects are not in the core; say the first is a git repository.
  await page.route("**/api/projects/*/branches", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ branches: ["main"], current: "main" }),
    }),
  );
  if (options.connections) {
    const body = JSON.stringify(options.connections === true ? CONNECTIONS : options.connections);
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

const card = (page: Page, label: string) =>
  page.getByRole("article", { name: label, includeHidden: true });

async function details(page: Page, label: string): Promise<Locator> {
  await card(page, label)
    .getByRole("button", { name: /Manage|Set up/ })
    .click();
  return page.getByRole("dialog", { name: label, exact: true });
}

/** The core's answer to `path`, with the token. */
async function coreGet<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(path, {
    headers: { Authorization: `Bearer ${token()}` },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()) as T;
}

/** Changes something in the core as another window would. */
async function coreSend<T>(page: Page, method: "POST" | "PATCH", path: string, body: unknown) {
  if (method === "PATCH" && /^\/api\/projects\/[^/]+$/.test(path)) {
    const config = await coreGet<ProjectConfigView>(page, `${path}/config`);
    body = { ...(body as Record<string, unknown>), expectedRevision: config.revision };
  }
  const response = await page.request.fetch(path, {
    method,
    headers: { Authorization: `Bearer ${token()}` },
    data: body,
  });
  expect(response.ok()).toBe(true);
  return (await response.json()) as T;
}

/**
 * Waits until the core has checked `engineId`. Detection starts with the core, and a page
 * whose state loads before its live connection opens can miss that result.
 */
async function untilChecked(page: Page, engineId: string): Promise<void> {
  await expect
    .poll(
      async () =>
        (await coreGet<Engine[]>(page, "/api/engines")).find((e) => e.id === engineId)?.status ??
        null,
      { timeout: 15_000 },
    )
    .not.toBeNull();
}

test.describe("settings, from injected state", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("each engine state has one action and setup is opt-in", async ({ page }) => {
    await openWithSample(page, "/settings?section=engines");
    await expect(page.getByRole("heading", { level: 2, name: "Engines" })).toBeVisible();
    for (const [name, status] of [
      ["Missing CLI", "Not installed"],
      ["Signed-out CLI", "Not signed in"],
      ["Old CLI", "Needs attention"],
      ["Checking CLI", "Checking…"],
      ["No-MCP CLI", "Installed"],
      ["Broken tool", "Not answering"],
    ]) {
      if (!name || !status) throw new Error("Missing fixture");
      await expect(card(page, name).getByTestId("engine-health")).toHaveText(status);
      await expect(card(page, name).getByRole("button")).toHaveCount(1);
    }
    const missing = await details(page, "Missing CLI");
    await expect(missing.getByLabel("Install command", { exact: true })).toBeHidden();
    await missing.getByText("Install instructions", { exact: true }).click();
    await expect(missing.getByLabel("Install command", { exact: true })).toHaveValue(
      "npm install -g missing-cli",
    );
    await expect(missing.getByRole("button", { name: "Copy install command" })).toBeVisible();
    await page.keyboard.press("Escape");
    const signedOut = await details(page, "Signed-out CLI");
    await expect(signedOut.getByText(/no longer served by Gemini CLI/)).toBeVisible();
    await expect(signedOut.getByText(WORK_FREELY)).toBeVisible();
    await page.keyboard.press("Escape");
    const old = await details(page, "Old CLI");
    await expect(old.locator("code", { hasText: "npm install -g old-cli" })).toBeVisible();
    await page.keyboard.press("Escape");
    const noMcp = await details(page, "No-MCP CLI");
    await expect(noMcp.getByText("Not checked — this engine doesn't say")).toBeVisible();
    await expect(noMcp.getByText(NO_MCP)).toBeVisible();
    await expect(noMcp.getByText("Install instructions")).toHaveCount(0);
    await page.keyboard.press("Escape");
    const broken = await details(page, "Broken tool");
    await expect(broken.locator("code", { hasText: "/usr/bin/false --version" })).toBeVisible();
    await broken.getByText("Install instructions", { exact: true }).click();
    await expect(broken.getByLabel("Engine command", { exact: true })).toHaveValue(
      "/usr/bin/false --acp",
    );
    await expect(broken).not.toContainText("`");
    await expect(broken).not.toContainText("Settings → Engines");
  });

  test("Claude Code says how it is billed, unless a notice says otherwise", async ({ page }) => {
    // With a notice (API-key billing, or the adapter's own Claude Code), the notice replaces the line.
    await openWithSample(page, "/settings?section=engines");
    const claude = await details(page, "Claude Code");
    const notice = claude.getByTestId("engine-notice");
    await expect(notice).toContainText("bills that key at API rates instead of your Claude plan");
    await expect(notice).toHaveClass(/bg-warning-tint/);
    await expect(page.getByTestId("claude-billing")).toHaveCount(0);

    const plain = ENGINES.map((engine) =>
      engine.id === "claude-code" && engine.status
        ? { ...engine, status: { ...engine.status, notice: null } }
        : engine,
    );
    // A page of its own: the same address again would only change the hash, not reload.
    const second = await page.context().newPage();
    await openWithSample(second, "/settings?section=engines", { engines: plain });
    const billing = (await details(second, "Claude Code")).getByTestId("claude-billing");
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
    // Only Claude Code carries the billing line.
    await expect(second.getByTestId("claude-billing")).toHaveCount(1);
  });

  test("an engine with two drivers offers both, each with what it means", async ({ page }) => {
    await openWithSample(page, "/settings?section=engines");
    const two = await details(page, "Two-driver CLI");
    await two.getByText("What each driver supports").click();
    const group = two.getByRole("radiogroup", { name: "Two-driver CLI driver" });
    await expect(group.getByRole("radio", { name: "Command line" })).toBeChecked();
    await expect(group.getByRole("radio", { name: "Agent protocol" })).not.toBeChecked();
    await expect(
      two.getByText(/Never stops to ask, so with “Ask first” it can read but not change files\./),
    ).toBeVisible();
    await expect(two.getByText(WORK_FREELY)).toBeVisible();
    await expect(two.getByText(/can stop to ask you before it acts/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(card(page, "Two-driver CLI").getByText("Experimental")).toBeVisible();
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
    // One account of who gets a connection: the box, each row and the dialog agree.
    await expect(limits).toContainText(
      "Every agent whose engine can use connections gets every connection that is on (see above).",
    );
    // The connection's row, not the GitHub section in the list of sections.
    const github = page.getByRole("listitem").filter({ hasText: "server-github" });
    await expect(github).toContainText("npx -y @modelcontextprotocol/server-github");
    await expect(github).toContainText(
      "Agents whose engine can use connections · Secret set: GITHUB_TOKEN",
    );
    await expect(page.getByText("All agents")).toHaveCount(0);
    await github.getByRole("button", { name: "Edit" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit GitHub" });
    await expect(dialog.getByText("Agents whose engine can use connections")).toBeVisible();
    await expect(dialog.getByText("All agents")).toHaveCount(0);
    await page.keyboard.press("Escape");
    // A web address shows only its origin.
    const linear = page.getByRole("listitem").filter({ hasText: "Linear" });
    await expect(linear).toContainText("https://mcp.linear.app");
    await expect(linear).not.toContainText("…");
    await expect(linear.getByRole("switch")).not.toBeChecked();
  });

  test("an error in any section is announced", async ({ page }) => {
    // A refusal the core explains is shown as it is (describeFailure); a 5xx would be the
    // one calm sentence instead.
    const fail = (route: import("@playwright/test").Route) =>
      route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({ error: "The core broke" }),
      });
    await page.route("**/api/settings/*", (route) =>
      route.request().method() === "PUT" ? fail(route) : route.fallback(),
    );
    await page.route("**/api/engines/*/driver", fail);
    await page.route(`**/api/projects/${SAMPLE_PROJECT_ID}`, (route) =>
      route.request().method() === "PATCH" ? fail(route) : route.fallback(),
    );
    await openWithSample(page, "/settings");

    await page.locator("#settings-default-agent").click();
    await page.getByRole("option").nth(1).click();
    await expect(page.getByRole("alert")).toContainText("Not saved: The core broke");

    await page.getByRole("link", { name: "Engines", exact: true }).click();
    const two = await details(page, "Two-driver CLI");
    await two.getByRole("radio", { name: "Agent protocol" }).click();
    await expect(two.getByRole("alert")).toContainText("The core broke");
    await page.keyboard.press("Escape");

    await page.getByRole("link", { name: "Connections", exact: true }).click();
    await page.getByRole("button", { name: "Add connection" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add connection" });
    await dialog.getByRole("button", { name: "Add connection" }).click();
    await expect(dialog.getByRole("alert").first()).toContainText("Give the connection a name.");
    await page.keyboard.press("Escape");

    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await page.getByRole("link", { name: /Acme web/ }).click();
    await page.getByLabel("Name", { exact: true }).fill("Acme web 2");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("Not saved: The core broke");
  });

  test("at 1024 nothing scrolls sideways, and cut-off text shows in full on hover", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    const token = "very-long-unbroken-token-".repeat(8);
    const long = sampleEngine("sample-long", {
      label: "Long CLI with a name that goes on",
      models: Array.from({ length: 30 }, (_, i) => ({
        id: `m${i}`,
        name: `Model with a long display name number ${i}`,
        description: null,
      })),
      status: {
        version: `long-cli 0.100.0-${"build.".repeat(10)}`,
        notice: `Not signed in. See https://example.com/${token} Upgrade: \`npm install -g @acme/long-cli-with-a-really-long-package-name-that-does-not-break\`.`,
      },
    });
    const name = "customer_portal_backend_service_monorepo_v2_staging_and_more";
    const project = {
      ...SAMPLE.projects[0],
      name,
      path: `/Users/sample/${"deeply/nested/".repeat(8)}${name}`,
    } as Project;
    const connection: PublicConnection = {
      id: "con000000009",
      name: "A connection with a very long name that keeps going and going",
      transport: "stdio",
      enabled: true,
      createdAt: Date.now(),
      config: { command: "npx", args: ["-y", `@acme/${token}`], envKeys: [] },
    };
    const options = { engines: [long], projects: [project], connections: [connection] };
    const overflow = () =>
      page.getByTestId("settings-scroll").evaluate((root) => ({
        sideways: root.scrollWidth > root.clientWidth + 1,
        // Anything reaching past the card, row, list, form or section it sits in.
        spilling: [...root.querySelectorAll<HTMLElement>("*")]
          .filter((e) => {
            // Cut-off text is clipped on purpose; hovering shows it whole (checked below).
            if (e.closest(".truncate")) return false;
            const box = e.parentElement?.closest("article, li, ul, form, section");
            return box && e.getBoundingClientRect().right > box.getBoundingClientRect().right + 1;
          })
          .map((e) => `${e.tagName} ${e.textContent?.slice(0, 40)}`),
        // Every cut-off text is a Truncated: a tooltip trigger, which Radix marks with data-state.
        untitled: [...root.querySelectorAll<HTMLElement>(".truncate")]
          .filter((e) => e.scrollWidth > e.clientWidth + 1 && !e.hasAttribute("data-state"))
          .map((e) => e.textContent?.slice(0, 40)),
      }));

    for (const path of [
      "/settings?section=engines",
      "/settings?section=connections",
      "/settings?section=projects",
      `/settings?section=projects&project=${project.id}`,
    ]) {
      await openWithSample(page, path, options);
      await expect(page.getByTestId("settings-scroll")).toContainText(
        path.endsWith("engines") ? "Long CLI" : path.endsWith("connections") ? "very long" : name,
      );
      expect(await overflow(), path).toEqual({ sideways: false, spilling: [], untitled: [] });
    }
    // The project page's path is cut off; hovering it shows the whole path.
    await page.getByText(project.path).hover();
    await expect(page.getByRole("tooltip")).toContainText(project.path);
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

  test("a saved engine whose argument holds an invisible character says which", async ({
    page,
  }) => {
    const old = sampleEngine("old-agent", {
      label: "Old agent",
      builtin: false,
      launch: { command: "old-agent", args: ["--acp", "--mo\u200bde"] },
    });
    await openWithSample(page, "/settings?section=engines", { engines: [...ENGINES, old] });
    await expect(
      (await details(page, "Old agent")).getByTestId("engine-args-warning"),
    ).toContainText(
      "Argument 2: Remove the invisible character U+200B (zero width space) at position 5.",
    );
    await expect(card(page, "Two-driver CLI").getByTestId("engine-args-warning")).toHaveCount(0);
  });

  test("removing a connection keeps the keyboard's place in the list", async ({ page }) => {
    await page.route("**/api/connections/*", (route) =>
      route.request().method() === "DELETE" ? route.fulfill({ status: 204 }) : route.fallback(),
    );
    await openWithSample(page, "/settings?section=connections", { connections: true });
    const list = page.getByRole("list", { name: "Connections" });
    const first = list.getByRole("listitem").first();
    const name = (await first.locator("label").textContent()) ?? "";
    await first.getByRole("button", { name: `More for ${name}` }).press("Enter");
    await page.getByRole("menuitem", { name: "Remove connection…" }).press("Enter");
    await page
      .getByRole("alertdialog", { name: `Remove ${name}?` })
      .getByRole("button", { name: "Remove connection" })
      .press("Enter");
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await expect(list.locator(":focus")).toHaveCount(1);
  });

  test("removing a section's last row puts focus on the section's heading", async ({ page }) => {
    await page.route("**/api/connections/*", (route) =>
      route.request().method() === "DELETE" ? route.fulfill({ status: 204 }) : route.fallback(),
    );
    await openWithSample(page, "/settings?section=connections", { connections: true });
    const rows = page.getByRole("list", { name: "Connections" }).getByRole("listitem");
    await expect(rows.first()).toBeVisible();
    for (let left = await rows.count(); left > 0; left--) {
      const row = rows.first();
      const name = (await row.locator("label").textContent()) ?? "";
      await row.getByRole("button", { name: `More for ${name}` }).press("Enter");
      await page.getByRole("menuitem", { name: "Remove connection…" }).press("Enter");
      await page
        .getByRole("alertdialog", { name: `Remove ${name}?` })
        .getByRole("button", { name: "Remove connection" })
        .press("Enter");
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
    }
    await expect(page.getByText("No connections yet")).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: "Connections", exact: true }),
    ).toBeFocused();
  });

  test("a pasted command with a line break is refused in the project editor", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openWithSample(page, `/settings?section=projects&project=${SAMPLE_PROJECT_ID}`);
    for (const label of ["Setup command", "Check command"]) {
      const field = page.getByLabel(label);
      const before = await field.inputValue();
      await page.evaluate(() => navigator.clipboard.writeText("bun install\ncp ../.env ."));
      await field.focus();
      await page.keyboard.press("ControlOrMeta+v");
      await expect(field).toHaveValue(before);
      await expect(field).toHaveAccessibleDescription("Use one line — join the commands with &&");
      await expect(page.getByRole("alert").filter({ hasText: "Use one line" })).toHaveCount(1);
      await field.press("End");
      await field.pressSequentially(" ");
      await expect(field).not.toHaveAttribute("aria-invalid", "true");
    }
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

    // Refused at the prompt: read again right after asking, without a reload.
    await page.evaluate(() => {
      localStorage.setItem("e2e.permission", "default");
      localStorage.setItem("e2e.answer", "denied");
    });
    await page.reload();
    const again = page.getByRole("switch", { name: "Notifications" });
    await again.click();
    await expect(again).not.toBeChecked();
    await expect(again).toBeDisabled();
    await expect(page.getByText(/Your browser blocks notifications from Vataha/)).toBeVisible();
  });
});

test.describe("settings, against the real core", { tag: "@core" }, () => {
  test.describe.configure({ mode: "serial" });
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  // A fake engine with both drivers: no spec changes a real engine's settings.
  test("a driver choice is saved and kept after a reload", async ({ page }) => {
    await untilChecked(page, "fake-two-drivers");
    await openApp(page, "/settings?section=engines", { sample: false });
    const fake = await details(page, "Fake two drivers");
    const group = fake.getByRole("radiogroup", { name: "Fake two drivers driver" });
    await expect(group.getByRole("radio", { name: "Command line" })).toBeChecked();
    await fake.getByRole("button", { name: "About drivers" }).click();
    await expect(page.getByText(/existing Sessions keep their driver/)).toBeVisible();
    await page.keyboard.press("Escape");

    await group.getByRole("radio", { name: "Agent protocol" }).click();
    await expect(
      fake.getByText(/Sessions already started keep the Command line driver/),
    ).toBeVisible();
    await page.reload();
    const reloaded = await details(page, "Fake two drivers");
    await expect(reloaded.getByRole("radio", { name: "Agent protocol" })).toBeChecked();
    await reloaded.getByRole("radio", { name: "Command line" }).click();
    await expect(reloaded.getByRole("radio", { name: "Command line" })).toBeChecked();
  });

  test("a late driver answer neither hides the live check nor lets a second click through", async ({
    page,
  }) => {
    await untilChecked(page, "fake-two-drivers");
    await openApp(page, "/settings?section=engines", { sample: false });
    const fake = await details(page, "Fake two drivers");
    // On the command line the fake reports its sign-in; on the agent protocol it says nothing.
    await expect(fake.getByTestId("engine-health")).toHaveText("Not signed in");
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/engines/fake-two-drivers/driver", async (route) => {
      const response = await route.fetch();
      await released;
      await route.fulfill({ response });
    });

    const group = fake.getByRole("radiogroup", { name: "Fake two drivers driver" });
    await group.getByRole("radio", { name: "Agent protocol" }).click();
    // While the change is pending the control is locked, and says why.
    await expect(group.getByRole("radio", { name: "Command line" })).toBeDisabled();
    await expect(fake.getByRole("button", { name: "Check again" })).toBeDisabled();
    // The live update with the new driver's check arrives before the answer.
    await expect(fake.getByTestId("engine-health")).toHaveText("Installed");
    release();
    await expect(
      fake.getByText(/Sessions already started keep the Command line driver/),
    ).toBeVisible();
    await expect(fake.getByTestId("engine-health")).toHaveText("Installed");

    await page.unroute("**/api/engines/fake-two-drivers/driver");
    await group.getByRole("radio", { name: "Command line" }).click();
    await expect(group.getByRole("radio", { name: "Command line" })).toBeChecked();
  });

  test("an added engine shows its check even when the answer comes late", async ({ page }) => {
    const fixture = (await coreGet<Engine[]>(page, "/api/engines")).find(
      (engine) => engine.id === "fake",
    );
    if (!fixture) throw new Error("The core must register the fake engine.");
    await openApp(page, "/settings?section=engines", { sample: false });
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/engines/custom", async (route) => {
      const response = await route.fetch();
      await released;
      await route.fulfill({ response });
    });
    await page.getByRole("button", { name: "Add engine" }).click();
    await page.getByRole("menuitem", { name: "Custom engine…" }).click();
    const dialog = page.getByRole("dialog", { name: "Add engine" });
    await dialog.getByLabel("Name", { exact: true }).fill("Late answer");
    await dialog.getByLabel("Command", { exact: true }).fill(fixture.launch.command);
    await dialog.getByLabel("Arguments").fill(fixture.launch.args.join("\n"));
    await dialog.getByRole("button", { name: "Add engine" }).click();
    const late = card(page, "Late answer");
    await expect(late.getByTestId("engine-health")).toHaveText("Installed");
    release();
    await expect(dialog).toBeHidden();
    await expect(late.getByTestId("engine-health")).toHaveText("Installed");

    await page.unroute("**/api/engines/custom");
    await (await details(page, "Late answer"))
      .getByRole("button", { name: "More for Late answer" })
      .click();
    await page.getByRole("menuitem", { name: "Remove engine…" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove engine" }).click();
    await expect(late).toBeHidden();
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
    await page
      .getByRole("alertdialog", { name: "Discard connection changes?" })
      .getByRole("button", { name: "Discard changes" })
      .click();

    // Turning it off is saved at once.
    await renamed.getByRole("switch").click();
    await expect(renamed.getByRole("switch")).not.toBeChecked();
    await page.reload();
    const reloaded = page.getByRole("listitem").filter({ hasText: "Test server 2" });
    await expect(reloaded.getByRole("switch")).not.toBeChecked();
    expect(await page.content()).not.toContain("another-secret");

    await reloaded.getByRole("button", { name: "More for Test server 2" }).click();
    await page.getByRole("menuitem", { name: "Remove connection…" }).click();
    const confirm = page.getByRole("alertdialog", { name: "Remove Test server 2?" });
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
      await expect(
        dialog.getByText("Paste the full path of a folder, starting with / or a drive letter."),
      ).toBeVisible();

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
      const confirm = page.getByRole("alertdialog", { name: "Remove acme-app?" });
      await expect(confirm).toContainText("stay on your computer");
      await confirm.getByRole("button", { name: "Remove project" }).click();
      await expect(page.getByText("No projects yet")).toBeVisible();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("saving a project sends only what changed here, and says when another window changed it", async ({
    page,
  }) => {
    const folder = mkdtempSync(join(tmpdir(), "vataha-race-"));
    try {
      const project = await coreSend<Project>(page, "POST", "/api/projects", {
        path: folder,
        name: "Race app",
        checkCommand: "bun run old",
      });
      await openApp(page, `/settings?section=projects&project=${project.id}`, { sample: false });
      const check = page.getByLabel("Check command");
      await expect(check).toHaveValue("bun run old");

      // Untouched, the form follows the other window.
      await coreSend(page, "PATCH", `/api/projects/${project.id}`, { setupCommand: "bun i" });
      await expect(page.getByLabel("Setup command")).toHaveValue("bun i");
      await expect(page.getByText("This project was changed in another window.")).toHaveCount(0);

      // Edited here, then changed there: said, and the save keeps their change.
      await page.getByLabel("Name", { exact: true }).fill("Race app renamed");
      await coreSend(page, "PATCH", `/api/projects/${project.id}`, {
        checkCommand: "bun run from-b",
      });
      await expect(page.getByText("This project was changed in another window.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Saved.")).toBeVisible();
      const after = (await coreGet<Project[]>(page, "/api/projects")).find(
        (p) => p.id === project.id,
      );
      expect(after?.name).toBe("Race app renamed");
      expect(after?.checkCommand).toBe("bun run from-b");
      expect(after?.setupCommand).toBe("bun i");
      await expect(check).toHaveValue("bun run from-b");

      // Reload takes the other window's version and drops the edits made here.
      await page.getByLabel("Name", { exact: true }).fill("Mine");
      await coreSend(page, "PATCH", `/api/projects/${project.id}`, { name: "Theirs" });
      await page.getByRole("button", { name: "Reload" }).click();
      await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Theirs");
      await expect(page.getByText("This project was changed in another window.")).toHaveCount(0);

      await page.request.delete(`/api/projects/${project.id}`, {
        headers: { Authorization: `Bearer ${token()}` },
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("removing a project with tasks asks the core and shows its refusal", async ({ page }) => {
    const folder = mkdtempSync(join(tmpdir(), "vataha-remove-"));
    const auth = { headers: { Authorization: `Bearer ${token()}` } };
    try {
      const project = await coreSend<Project>(page, "POST", "/api/projects", {
        path: folder,
        name: "Busy app",
      });
      const agent = await coreSend<Agent>(page, "POST", "/api/agents", {
        name: "Remover",
        engineId: "fake",
      });
      const task = await coreSend<Task>(page, "POST", "/api/tasks", {
        prompt: "Keep this project busy",
        projectId: project.id,
        agentId: agent.id,
      });
      await coreSend(page, "POST", `/api/tasks/${task.id}/archive`, {});

      await openApp(page, `/settings?section=projects&project=${project.id}`, { sample: false });
      await page.getByRole("button", { name: "More for Busy app" }).click();
      await page.getByRole("menuitem", { name: "Remove project…" }).click();
      const confirm = page.getByRole("alertdialog", { name: "Remove Busy app?" });
      await expect(confirm).toContainText(
        "A project with tasks, archived ones included, can't be removed.",
      );
      const remove = confirm.getByRole("button", { name: "Remove project" });
      await expect(remove).toBeEnabled();
      await remove.click();
      const refusal = confirm.getByRole("alert");
      await expect(refusal).toHaveText(
        "Busy app still has 1 task, archived ones included. Delete them first.",
      );
      // The sentence sits under the button.
      const [buttonBox, refusalBox] = await Promise.all([
        remove.boundingBox(),
        refusal.boundingBox(),
      ]);
      expect(refusalBox?.y ?? 0).toBeGreaterThan(buttonBox?.y ?? 0);
      await page.keyboard.press("Escape");

      await page.request.delete(`/api/tasks/${task.id}`, auth);
      await page.request.delete(`/api/agents/${agent.id}`, {
        ...auth,
        data: { expectedRevision: agent.revision },
      });
      await page.request.delete(`/api/projects/${project.id}`, auth);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("a connection removed in another window leaves the list, the dialog and the switch", async ({
    page,
  }) => {
    const auth = { headers: { Authorization: `Bearer ${token()}` } };
    const add = (name: string) =>
      coreSend<PublicConnection>(page, "POST", "/api/connections", {
        name,
        transport: "stdio",
        config: { command: "npx", args: ["-y", name] },
      });
    const removeElsewhere = (connection: PublicConnection) =>
      page.request.delete(`/api/connections/${connection.id}`, auth);
    const row = (name: string) => page.getByRole("listitem").filter({ hasText: name });

    const listed = await add("Listed elsewhere");
    const kept = await add("Kept");
    await openApp(page, "/settings?section=connections", { sample: false });
    await expect(row("Listed elsewhere")).toBeVisible();
    // Opening the section again reads the list again.
    await removeElsewhere(listed);
    await page.getByRole("link", { name: "General", exact: true }).click();
    await page.getByRole("link", { name: "Connections", exact: true }).click();
    await expect(row("Kept")).toBeVisible();
    await expect(row("Listed elsewhere")).toHaveCount(0);

    const edited = await add("Edited elsewhere");
    const toggled = await add("Toggled elsewhere");
    await page.reload();
    await expect(row("Toggled elsewhere")).toBeVisible();
    await removeElsewhere(edited);

    await row("Edited elsewhere").getByRole("button", { name: "Edit", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Edit Edited elsewhere" });
    await dialog.getByLabel("Name", { exact: true }).fill("Edited here");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("This connection was removed in another window.")).toBeVisible();
    await expect(row("Edited elsewhere")).toHaveCount(0);

    await removeElsewhere(toggled);
    await row("Toggled elsewhere").getByRole("switch").click();
    await expect(row("Toggled elsewhere")).toHaveCount(0);
    await removeElsewhere(kept);
  });

  test("a repository with no commits is told to commit once first", async ({ page }) => {
    const folder = mkdtempSync(join(tmpdir(), "vataha-empty-repo-"));
    try {
      execFileSync("git", ["init", "--quiet", folder]);
      const project = await coreSend<Project>(page, "POST", "/api/projects", {
        path: folder,
        name: "Empty repo",
      });
      await openApp(page, `/settings?section=projects&project=${project.id}`, { sample: false });
      await expect(
        page.getByText(
          "This repository has no commits yet, so Vataha can't create a task in it. Commit once before the first task.",
        ),
      ).toBeVisible();
      await page.request.delete(`/api/projects/${project.id}`, {
        headers: { Authorization: `Bearer ${token()}` },
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("General shows the data folder the core uses", async ({ page }) => {
    await openApp(page, "/settings", { sample: false });
    const dataDir = String(test.info().project.metadata.dataDir);
    await expect(page.getByTestId("data-folder")).toHaveText(dataDir);
    await expect(page.getByRole("button", { name: "Copy the data folder's path" })).toBeVisible();
    await page.getByRole("button", { name: "About the data folder" }).click();
    const help = page.getByText(/Vataha keeps tasks, settings and connection secrets/);
    await expect(help).toBeVisible();
    await expect(help).not.toContainText("~/");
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
        await page.getByRole("menuitem", { name: "Custom engine…" }).click();
        await shot("dialog-add-engine", page.getByRole("dialog"));
        await page.keyboard.press("Escape");

        await page.goto("/settings?section=connections");
        await expect(
          page.getByRole("list", { name: "Connections" }).getByText("GitHub", { exact: true }),
        ).toBeVisible();
        await shot("connections");
        await page.getByRole("button", { name: "Add connection" }).click();
        await page.getByRole("button", { name: "Add variable" }).click();
        await shot("dialog-add-connection", page.getByRole("dialog"));
        await page.keyboard.press("Escape");
        await page
          .getByRole("alertdialog", { name: "Discard connection changes?" })
          .getByRole("button", { name: "Discard changes" })
          .click();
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
        await shot("dialog-remove-project", page.getByRole("alertdialog"));
      });
    }
  }
});
