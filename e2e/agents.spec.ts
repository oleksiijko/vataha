import { expect, type Page, test } from "@playwright/test";
import { core, crewState, openCrew, openWithDialog, shoot } from "./crew";
import { openApp } from "./support";

const card = (page: Page, name: string) => page.locator(`[data-agent="${name}"]`);
const editor = (page: Page) => page.getByRole("dialog");

test.describe("agents, injected states", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the list shows each agent's engine, model and how freely it works", async ({ page }) => {
    await openCrew(page, "/agents", { state: crewState() });
    await expect(page.getByRole("heading", { level: 1, name: "Agents" })).toBeVisible();
    await expect(page.getByRole("button", { name: "New agent" })).toBeVisible();
    await expect(card(page, "Ada")).toContainText("Claude Code · Engine default");
    await expect(card(page, "Ada")).toContainText("Asks first");
    await expect(card(page, "Bohdan")).toContainText("Codex · gpt-5");
    await expect(card(page, "Bohdan")).toContainText("Works freely");
    await expect(card(page, "Bohdan")).toContainText("Codex not installed");
    await expect(card(page, "Ada")).toContainText("2 tasks");
    await shoot(page, "agents");
  });

  test("with no agents the page leads to New agent", async ({ page }) => {
    await openCrew(page, "/agents", { state: { ...crewState(), agents: [] } });
    await expect(page.getByRole("heading", { name: "No agents yet" })).toBeVisible();
    await shoot(page, "agents-empty");
    await page.getByRole("button", { name: "New agent" }).click();
    await expect(editor(page).getByRole("heading", { name: "New agent" })).toBeVisible();
    await expect(page).toHaveURL(/\/agents\?new=1$/);
  });

  test("the editor shows the engine's models and modes, and says when one can't run", async ({
    page,
  }) => {
    await openCrew(page, "/agents", { state: crewState() });
    await card(page, "Ada").getByRole("button", { name: /^Ada/ }).click();
    await expect(page).toHaveURL(/\/agents\?agent=agt000000000$/);
    const sheet = editor(page);
    await expect(sheet.getByLabel("Name", { exact: true })).toHaveValue("Ada");
    await expect(sheet.getByRole("radio", { name: "Red" })).toBeChecked();
    await expect(sheet.getByRole("radio", { name: "Ask first" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(sheet.getByText("Waits for your answer")).toBeVisible();

    await sheet.getByLabel("Model", { exact: true }).click();
    await expect(page.getByRole("option", { name: "Opus" })).toBeVisible();
    await page.getByRole("option", { name: "Sonnet" }).click();
    await expect(sheet.getByLabel("Mode", { exact: true })).toBeVisible();
    await shoot(page, "agent-editor");

    await sheet.getByLabel("Engine").click();
    await page.getByRole("option", { name: /Codex/ }).click();
    await expect(sheet.getByText("Codex isn't installed on this computer")).toBeVisible();
    await expect(sheet.getByText("npm install -g @openai/codex")).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Check again" })).toBeVisible();
    await expect(sheet.getByLabel("Mode", { exact: true })).toHaveCount(0);
    await expect(sheet.getByText("Models not known yet")).toBeVisible();
    await shoot(page, "agent-editor-not-installed");

    await page.keyboard.press("Escape");
    await page
      .getByRole("alertdialog", { name: "Discard changes?" })
      .getByRole("button", {
        name: "Discard changes",
      })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page).toHaveURL(/\/agents$/);
  });

  test("closing the editor with unsaved changes asks first", async ({ page }) => {
    await openCrew(page, "/agents", { state: crewState() });
    const open = () => card(page, "Ada").getByRole("button", { name: /^Ada/ }).click();
    const sheet = page.getByRole("dialog", { name: /^Ada/ });
    const ask = page.getByRole("alertdialog", { name: "Discard changes?" });

    // Nothing changed: Escape just closes.
    await open();
    await expect(sheet.getByLabel("Name", { exact: true })).toHaveValue("Ada");
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(ask).toHaveCount(0);

    await open();
    await sheet.getByLabel("Instructions").fill("Ten minutes of careful instructions.");
    await page.keyboard.press("Escape");
    await expect(ask).toBeVisible();
    await expect(ask).toContainText("Your changes to Ada are not saved.");
    await shoot(page, "agent-discard");
    await ask.getByRole("button", { name: "Cancel" }).click();
    await expect(ask).toBeHidden();
    await expect(sheet.getByLabel("Instructions")).toHaveValue(
      "Ten minutes of careful instructions.",
    );

    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "Cancel" }).click();
    await expect(ask).toBeHidden();
    await page.mouse.click(200, 450);
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "Discard changes" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page).toHaveURL(/\/agents$/);
  });

  test("a new agent needs a name", async ({ page }) => {
    await openWithDialog(page, "/agents?new=1", { state: crewState() });
    const sheet = editor(page);
    await sheet.getByRole("button", { name: "Create agent" }).click();
    await expect(sheet.getByText("Give the agent a name.")).toBeVisible();
    await expect(sheet.getByLabel("Name", { exact: true })).toBeFocused();
    // A name another agent has is the core's to refuse, not guessed here.
    await sheet.getByLabel("Name", { exact: true }).fill("ada ");
    await expect(sheet.getByText("Give the agent a name.")).toBeHidden();
    await expect(sheet.getByText("already exists")).toHaveCount(0);
    await sheet.getByRole("radio", { name: "Work freely" }).click();
    await expect(sheet.getByText("Allows its engine's requests")).toBeVisible();
    await shoot(page, "agent-new-invalid");
  });

  test("delete asks first and says what happens to the agent's tasks", async ({ page }) => {
    const state = crewState();
    const chen = state.agents.find((agent) => agent.name === "Chen");
    if (!chen) throw new Error("no Chen");
    await page.route("**/api/settings", (route) =>
      route.fulfill({ json: { revision: 0, defaultAgentId: chen.id } }),
    );
    await openCrew(page, "/agents", { state });
    await card(page, "Chen").getByRole("button", { name: "More for Chen" }).click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    const confirm = page.getByRole("alertdialog", { name: "Delete Chen?" });
    await expect(confirm).toContainText(
      "3 tasks use Chen. Its tasks keep their history. To start one again, choose another agent on the task's page.",
    );
    await expect(confirm).toContainText(
      "It is the default agent; new tasks will need another one.",
    );
    await shoot(page, "agent-delete");
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toBeHidden();
    await expect(card(page, "Chen")).toBeVisible();
  });

  test("the editor says an engine is signed out and offers the efforts each model takes", async ({
    page,
  }) => {
    const state = crewState();
    const effort = (id: string) => ({
      id,
      name: id[0]?.toUpperCase() + id.slice(1),
      description: null,
    });
    state.engines = state.engines.map((engine) =>
      engine.id !== "codex"
        ? engine
        : {
            ...engine,
            driver: "exec" as const,
            drivers: ["exec" as const],
            followsRules: false,
            status: {
              installed: true,
              version: "0.155.0",
              problem: null,
              loggedIn: false,
              notice: "Not signed in. Run `codex login`.",
              checkedAt: Date.now(),
            },
            models: [
              { id: "fast", name: "Fast", description: null },
              { id: "deep", name: "Deep", description: null },
            ],
            modes: [effort("low"), effort("high")],
            modeSupport: { fast: ["low"], deep: ["low", "high"] },
          },
    );
    await openCrew(page, "/agents", { state });
    await page.getByRole("button", { name: "New agent" }).click();
    const sheet = editor(page);
    await sheet.getByLabel("Engine").click();
    await page.getByRole("option", { name: /Codex/ }).click();
    await expect(
      sheet.getByText("Codex isn't signed in, so this agent can't work yet."),
    ).toBeVisible();
    await expect(sheet.getByText("codex login")).toBeVisible();

    await sheet.getByLabel("Model", { exact: true }).click();
    await page.getByRole("option", { name: "Fast" }).click();
    await sheet.getByLabel("Effort", { exact: true }).click();
    await expect(page.getByRole("option", { name: "Low" })).toBeVisible();
    await expect(page.getByRole("option", { name: "High" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await sheet.getByLabel("Model", { exact: true }).click();
    await page.getByRole("option", { name: "Deep" }).click();
    await sheet.getByLabel("Effort", { exact: true }).click();
    await expect(page.getByRole("option", { name: "High" })).toBeVisible();
  });

  test("deleting an agent from its card keeps the keyboard's place in the list", async ({
    page,
  }) => {
    await page.route("**/api/agents/*", (route) =>
      route.request().method() === "DELETE" ? route.fulfill({ status: 204 }) : route.fallback(),
    );
    await openCrew(page, "/agents", { state: crewState() });
    const more = card(page, "Chen").getByRole("button", { name: "More for Chen" });
    await more.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Delete…" }).press("Enter");
    await page
      .getByRole("alertdialog", { name: "Delete Chen?" })
      .getByRole("button", { name: "Delete agent" })
      .press("Enter");
    await expect(card(page, "Chen")).toHaveCount(0);
    // Focus lands on the card now in Chen's place, not on the page.
    await expect(page.getByRole("list", { name: "Agents" }).locator(":focus")).toHaveCount(1);
  });

  test("the palette opens New agent and an agent's editor", async ({ page }) => {
    await openCrew(page, "/board", { state: crewState() });
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await page.keyboard.press("ControlOrMeta+k");
    await expect(palette).toBeVisible();
    await page.keyboard.type("new agent");
    await palette.getByRole("option", { name: "New agent" }).click();
    await expect(page).toHaveURL(/\/agents\?new=1$/);
    await expect(editor(page).getByRole("heading", { name: "New agent" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/agents$/);
    await expect(editor(page)).toBeHidden();

    await page.keyboard.press("ControlOrMeta+k");
    await expect(palette).toBeVisible();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Freya");
    await palette.getByRole("option", { name: /Freya/ }).click();
    await expect(page).toHaveURL(/\/agents\?agent=agt000000005$/);
    await expect(editor(page).getByLabel("Name", { exact: true })).toHaveValue("Freya");
  });

  test("loading and failure each say so", async ({ page }) => {
    await page.route("**/api/state", async (route) => {
      await new Promise((r) => setTimeout(r, 2_000));
      await route.fulfill({ json: crewState() });
    });
    await openApp(page, "/agents", { sample: false });
    await expect(page.getByRole("status", { name: "Loading agents" })).toBeVisible();
    await shoot(page, "agents-loading");

    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.route("**/api/state", (route) =>
      route.fulfill({ status: 500, json: { error: "The database is locked." } }),
    );
    await page.reload();
    await expect(page.getByRole("heading", { name: "Couldn't load agents" })).toBeVisible();
    await shoot(page, "agents-error");
  });
});

test.describe("agents, the real core with the fake engine", { tag: "@core" }, () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Edit workspace is saved for Codex CLI and resets when changing engines", async ({
    page,
    request,
  }) => {
    const name = `Editor${core(request).unique()}`;
    await openWithDialog(page, "/agents?new=1", { sample: false });
    const sheet = editor(page);
    await sheet.getByLabel("Name", { exact: true }).fill(name);
    await sheet.getByLabel("Engine").click();
    await page.getByRole("option", { name: /Fake codex/i }).click();
    const workspace = sheet.getByRole("radio", { name: "Edit workspace" });
    await sheet.getByRole("radio", { name: "Ask first" }).press("ArrowRight");
    await expect(workspace).toBeFocused();
    await page.keyboard.press("Space");
    await expect(workspace).toBeChecked();
    await expect(sheet).toContainText("Review changes before committing");
    await shoot(page, "codex-workspace", workspace);
    await sheet.getByRole("button", { name: "Create agent" }).click();
    await expect(card(page, name)).toContainText("Edits workspace");
    await page.reload();
    await card(page, name)
      .getByRole("button", { name: new RegExp(`^${name}`) })
      .click();
    await expect(workspace).toBeChecked();
    await sheet.getByLabel("Engine").click();
    await page.getByRole("option", { name: /Fake engine/ }).click();
    await expect(workspace).toHaveCount(0);
    await expect(sheet.getByRole("radio", { name: "Ask first" })).toBeChecked();
  });

  test("create, edit and delete an agent", async ({ page, request }) => {
    const api = core(request);
    const name = `Iris${api.unique()}`;
    await openWithDialog(page, "/agents?new=1", { sample: false });
    const sheet = editor(page);
    await sheet.getByLabel("Name", { exact: true }).fill(name);
    await sheet
      .locator("label")
      .filter({ has: page.getByRole("radio", { name: "Teal" }) })
      .click();
    await expect(sheet.getByRole("radio", { name: "Teal" })).toBeChecked();
    await sheet.getByLabel("Engine").click();
    await page.getByRole("option", { name: /Fake engine/ }).click();
    await sheet.getByLabel("Instructions").fill("Reply briefly.");
    await sheet.getByRole("button", { name: "Create agent" }).click();
    await expect(sheet).toBeHidden();
    await expect(card(page, name)).toContainText("Fake engine");
    await expect(card(page, name)).toContainText("Asks first");

    await card(page, name)
      .getByRole("button", { name: new RegExp(`^${name}`) })
      .click();
    await sheet.getByLabel("Name", { exact: true }).fill(`${name} Two`);
    await sheet.getByRole("radio", { name: "Work freely" }).click();
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet).toBeHidden();
    await expect(card(page, `${name} Two`)).toContainText("Works freely");
    const saved = (
      await api.call<{ name: string; autonomy: string; color: string }[]>("GET", "/api/agents")
    ).find((agent) => agent.name === `${name} Two`);
    expect(saved).toMatchObject({ autonomy: "free", color: "teal" });

    await card(page, `${name} Two`)
      .getByRole("button", { name: `More for ${name} Two` })
      .click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    const confirm = page.getByRole("alertdialog", { name: `Delete ${name} Two?` });
    await expect(confirm).toContainText(`No tasks use ${name} Two.`);
    await expect(confirm).not.toContainText("default agent");
    await confirm.getByRole("button", { name: "Delete agent" }).click();
    await expect(confirm).toBeHidden();
    await expect(card(page, `${name} Two`)).toHaveCount(0);
  });

  test("a name another agent has is refused by the core and shown on the field", async ({
    page,
    request,
  }) => {
    const api = core(request);
    const name = `Juno${api.unique()}`;
    await api.agent(name);
    // The page's own list is stale on purpose, so only the core can catch the clash.
    await page.route("**/api/state", async (route) => {
      const response = await route.fetch();
      const state = await response.json();
      state.agents = state.agents.filter((agent: { name: string }) => agent.name !== name);
      await route.fulfill({ response, json: state });
    });
    await openWithDialog(page, "/agents?new=1", { sample: false });
    const sheet = editor(page);
    await sheet.getByLabel("Name", { exact: true }).fill(name);
    await sheet.getByLabel("Engine").click();
    await page.getByRole("option", { name: /Fake engine/ }).click();
    await sheet.getByRole("button", { name: "Create agent" }).click();
    await expect(sheet.getByText(`An agent named "${name}" already exists.`)).toBeVisible();
    await expect(sheet).toBeVisible();
  });

  test("two windows on one agent: saving keeps what the other window changed", async ({
    page,
    request,
  }) => {
    const api = core(request);
    const name = `Twin${api.unique()}`;
    const made = await api.call<{ id: string }>("POST", "/api/agents", {
      name,
      engineId: "fake",
      autonomy: "ask",
      instructions: "original",
    });
    await openWithDialog(page, `/agents?agent=${made.id}`, { sample: false });
    const other = await page.context().newPage();
    await openWithDialog(other, `/agents?agent=${made.id}`, { sample: false });
    const mine = editor(page);
    const theirs = editor(other);
    await expect(mine.getByLabel("Name", { exact: true })).toHaveValue(name);

    await theirs.getByLabel("Name", { exact: true }).fill(`${name} Prime`);
    await theirs.getByRole("radio", { name: "Work freely" }).click();
    await theirs.getByRole("button", { name: "Save changes" }).click();
    await expect(theirs).toBeHidden();

    await page.bringToFront();
    await mine.getByLabel("Instructions").fill("from the first window");
    await expect(mine.getByRole("status")).toContainText(
      "This agent changed. Reload the latest settings before saving; your edited fields stay.",
    );
    await mine.getByRole("button", { name: "Reload" }).click();
    await expect(mine.getByLabel("Name", { exact: true })).toHaveValue(`${name} Prime`);
    await expect(mine.getByLabel("Instructions")).toHaveValue("from the first window");
    await expect(mine.getByRole("status")).toHaveCount(0);
    await mine.getByRole("button", { name: "Save changes" }).click();
    await expect(mine).toBeHidden();

    const saved = (
      await api.call<{ id: string; name: string; autonomy: string; instructions: string }[]>(
        "GET",
        "/api/agents",
      )
    ).find((agent) => agent.id === made.id);
    expect(saved).toMatchObject({
      name: `${name} Prime`,
      autonomy: "free",
      instructions: "from the first window",
    });
  });

  test("a stale save is refused until the user reloads, preserving their draft", async ({
    page,
    request,
  }) => {
    const api = core(request);
    const name = `Echo${api.unique()}`;
    const made = await api.call<{ id: string }>("POST", "/api/agents", {
      name,
      engineId: "fake",
      autonomy: "ask",
    });
    await openWithDialog(page, `/agents?agent=${made.id}`, { sample: false });
    const mine = editor(page);
    await expect(mine.getByLabel("Name", { exact: true })).toHaveValue(name);
    await api.call("PATCH", `/api/agents/${made.id}`, { name: `${name} Prime`, autonomy: "free" });
    await expect(mine.getByRole("status")).toContainText("This agent changed.");
    await mine.getByLabel("Instructions").fill("only this");
    const refused = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/agents/${made.id}`) &&
        response.request().method() === "PATCH",
    );
    await mine.getByRole("button", { name: "Save changes" }).click();
    expect((await refused).status()).toBe(409);
    await expect(mine).toBeVisible();
    await expect(
      mine.getByText("This changed since you opened it. Reload to see the latest."),
    ).toBeVisible();
    await expect(mine.getByLabel("Instructions")).toHaveValue("only this");
    const beforeReload = await api.call<{ id: string; revision: number; instructions: string }[]>(
      "GET",
      "/api/agents",
    );
    expect(beforeReload.find((agent) => agent.id === made.id)).toMatchObject({
      revision: 1,
      instructions: "",
    });
    await shoot(page, "agent-stale-save");
    await mine.getByRole("button", { name: "Reload" }).click();
    await expect(mine.getByLabel("Name", { exact: true })).toHaveValue(`${name} Prime`);
    await expect(mine.getByLabel("Instructions")).toHaveValue("only this");
    await api.call("PATCH", `/api/agents/${made.id}`, { model: "fake-large" });
    await expect(mine.getByRole("status")).toContainText("This agent changed.");
    await mine.getByRole("button", { name: "Save changes" }).click();
    await expect(mine.getByRole("alert")).toContainText("This changed since you opened it");
    expect(
      (await api.call<{ id: string; instructions: string }[]>("GET", "/api/agents")).find(
        (agent) => agent.id === made.id,
      )?.instructions,
    ).toBe("");
    await mine.getByRole("button", { name: "Reload", exact: true }).click();
    await expect(mine.getByLabel("Instructions")).toHaveValue("only this");
    await mine.getByRole("button", { name: "Save changes" }).click();
    await expect(mine).toBeHidden();
    const saved = (
      await api.call<{ id: string; name: string; autonomy: string; instructions: string }[]>(
        "GET",
        "/api/agents",
      )
    ).find((agent) => agent.id === made.id);
    expect(saved).toMatchObject({
      name: `${name} Prime`,
      autonomy: "free",
      instructions: "only this",
      model: "fake-large",
      revision: 3,
    });
  });

  test("non-Latin case collisions are refused while an Agent can change its own case", async ({
    page,
    request,
  }) => {
    const api = core(request);
    const tag = api.unique();
    await api.agent(`Ярина${tag}`);
    await openWithDialog(page, "/agents?new=1", { sample: false });
    const sheet = editor(page);
    await sheet.getByLabel("Name", { exact: true }).fill(`ярина${tag}`);
    await sheet.getByLabel("Engine").click();
    await page.getByRole("option", { name: /Fake engine/ }).click();
    const refused = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/agents") && response.request().method() === "POST",
    );
    await sheet.getByRole("button", { name: "Create agent" }).click();
    expect((await refused).status()).toBe(409);
    await expect(sheet.getByLabel("Name", { exact: true })).toHaveValue(`ярина${tag}`);
    await expect(sheet.getByText(/already exists/)).toBeVisible();
    await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(sheet).toBeHidden();

    await card(page, `Ярина${tag}`)
      .getByRole("button", { name: new RegExp(`^Ярина${tag}`) })
      .click();
    await sheet.getByLabel("Name", { exact: true }).fill(`ярина${tag}`);
    await sheet.getByLabel("Instructions").fill("Answer in Ukrainian.");
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet).toBeHidden();
    const saved = (
      await api.call<{ name: string; instructions: string }[]>("GET", "/api/agents")
    ).find((agent) => agent.name === `ярина${tag}`);
    expect(saved?.instructions).toBe("Answer in Ukrainian.");
  });
});
