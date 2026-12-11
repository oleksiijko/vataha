import { mkdirSync, readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import type { ExportDocument } from "../src/shared/config";
import type { Agent, Flow } from "../src/shared/contracts";
import { core, shoot } from "./crew";
import { openApp } from "./support";

const unique = () => Math.random().toString(36).slice(2, 8);
const share = async (page: Page, action: "Export…" | "Import…") => {
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
};

test.beforeEach(async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  if (process.env.VATAHA_SHOTS_DIR) mkdirSync(process.env.VATAHA_SHOTS_DIR, { recursive: true });
});

test("inline creation preserves the task draft, supports skills and duplicates only settings", async ({
  page,
  request,
}) => {
  const api = core(request);
  const discoveryAgent = await api.agent(`Catalog probe ${unique()}`);
  await api.start(await api.task(discoveryAgent, "Discover fake models", "reply: Ready."));
  await api.project();
  const name = `Crew specialist ${unique()}`;
  await openApp(page, "/board", { sample: false, theme: "auto" });
  await page.getByRole("button", { name: /New task/ }).click();
  const draft = "Keep this draft while choosing a specialist.";
  await page.getByLabel("What should the agent do?").fill(draft);
  await page.getByLabel("Agent", { exact: true }).click();
  await shoot(page, "crew-task-agent-picker");
  await page.getByRole("button", { name: "New agent…", exact: true }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await page.getByLabel("Engine", { exact: true }).click();
  await page.getByRole("option", { name: "Fake engine", exact: true }).click();
  await page.getByLabel("Model", { exact: true }).click();
  await page.getByRole("option", { name: "fake-small", exact: true }).click();
  await page.getByLabel("Mode", { exact: true }).click();
  await page.getByRole("option", { name: "plan", exact: true }).click();
  await page
    .getByLabel("Instructions", { exact: true })
    .fill("Review boundaries and explain failures.");
  await page.getByRole("button", { name: /fixture-review/ }).click();
  await page.getByLabel("Skills", { exact: true }).fill("/special-review");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await shoot(page, "crew-agent-editor-skills");
  await page.getByRole("button", { name: "Create agent", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "New task", exact: true })).toBeVisible();
  await expect(page.getByLabel("What should the agent do?")).toHaveValue(draft);
  await expect(page.getByLabel("Agent", { exact: true })).toContainText(name);
  await page
    .getByRole("list", { name: "Choose an agent", exact: true })
    .getByRole("button", { name: `Details for ${name}`, exact: true })
    .click();
  const details = page.getByRole("dialog", { name, exact: true });
  await expect(details).toContainText("fake-small");
  await expect(details).toContainText("/special-review");
  await shoot(page, "crew-agent-summary");
  await details.getByRole("button", { name: "Close", exact: true }).click();
  await expect(details).not.toBeVisible();
  await page.getByLabel("Agent", { exact: true }).click();
  await page.getByLabel("Find an agent", { exact: true }).fill(name);
  await page.getByLabel("Find an agent", { exact: true }).press("Enter");
  await expect(page.getByLabel("What should the agent do?")).toHaveValue(draft);
  await page
    .getByRole("dialog", { name: "New task", exact: true })
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await page.goto("/agents");
  await page.getByRole("button", { name: `More for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
    `${name} (copy)`,
  );
  await expect(page.getByLabel("Mode", { exact: true })).toContainText("plan");
  await expect(page.getByLabel("Instructions", { exact: true })).toHaveValue(
    "Review boundaries and explain failures.",
  );
  await expect(page.getByRole("list", { name: "Selected skills" })).toContainText("special-review");
  await shoot(page, "crew-agent-duplicate");
  await page.getByRole("button", { name: "Create agent", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const copy = (await api.call<Agent[]>("GET", "/api/agents")).find(
    (agent) => agent.name === `${name} (copy)`,
  );
  expect(copy?.skills).toEqual(["fixture-review", "special-review"]);
  expect(
    (await api.call<Array<{ agentId: string }>>("GET", "/api/tasks")).filter(
      (task) => task.agentId === copy?.id,
    ),
  ).toEqual([]);
  await page.getByRole("button", { name: `More for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
    `${name} (copy 2)`,
  );
});

test("launch follows the agent before start, freezes, refreshes explicitly and hands over", async ({
  page,
  request,
}) => {
  const api = core(request);
  let agent = await api.call<Agent>("POST", "/api/agents", {
    name: `Frozen reviewer ${unique()}`,
    engineId: "fake",
    model: "fake-small",
    instructions: "Original launch instructions.",
    skills: ["fixture-review"],
  });
  const task = await api.task(agent, "Inspect frozen launch", "reply: First run complete.");
  await openApp(page, `/tasks/${task.id}`, { sample: false, theme: "auto" });
  if (await page.getByRole("button", { name: "Hide details", exact: true }).isVisible())
    await page.getByRole("button", { name: "Hide details", exact: true }).click();
  await page.getByRole("button", { name: "Launch settings", exact: true }).first().click();
  await expect(page.getByRole("dialog")).toContainText("Follows the agent until the first run");
  agent = await api.call<Agent>("PATCH", `/api/agents/${agent.id}`, {
    model: "fake-large",
    engineMode: "plan",
  });
  await expect(page.getByRole("dialog")).toContainText("fake-large");
  await shoot(page, "crew-launch-before-start");
  await page.keyboard.press("Escape");
  await api.start(task);
  const original = (await api.getTask(task.id)).launch;
  expect(original?.model).toBe("fake-large");
  await expect(page.getByRole("button", { name: "Hide details", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Hide details", exact: true }).click();
  await expect(page.locator('[data-item-kind="user_message"] summary')).toHaveText(
    "Agent instructions",
  );
  await page.locator('[data-item-kind="user_message"] summary').click();
  await expect(page.locator('[data-item-kind="user_message"]')).toContainText(
    "Original launch instructions.",
  );
  await expect(page.locator('[data-item-kind="user_message"]')).not.toContainText(
    "<agent_instructions_defined_by_the_user>",
  );
  await shoot(page, "crew-chat-instructions");
  agent = await api.call<Agent>("PATCH", `/api/agents/${agent.id}`, {
    model: "fake-small",
    instructions: "Revised launch instructions.",
    skills: ["new-skill"],
  });
  await page.getByRole("button", { name: "Launch settings", exact: true }).first().click();
  const launch = page.getByRole("dialog", { name: "Launch settings", exact: true });
  await expect(launch).toContainText("The agent's current settings have changed.");
  await expect(launch).toContainText("fake-large");
  await shoot(page, "crew-launch-frozen");
  await launch
    .getByRole("button", { name: "Use the agent's current settings on the next run", exact: true })
    .click();
  await shoot(page, "crew-launch-confirm");
  await page.getByRole("button", { name: "Use current settings", exact: true }).click();
  await expect(launch).toContainText("The next run will use the approved settings");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await launch.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByPlaceholder("Message the agent").fill("reply: Refreshed run complete.");
  await page.getByPlaceholder("Message the agent").press("Enter");
  await expect
    .poll(async () => (await api.getTask(task.id)).launch?.agentRevision)
    .toBe(agent.revision);
  const refreshed = (await api.getTask(task.id)).launch;
  expect(refreshed?.sessionId).not.toBe(original?.sessionId);
  expect(refreshed?.skills).toEqual(["new-skill"]);
  await api.status(task.id, "review");
  const other = await api.agent(`Replacement specialist ${unique()}`);
  await page.getByRole("button", { name: "Launch settings", exact: true }).first().click();
  await launch.getByRole("button", { name: "Change agent for the next run…" }).click();
  await page.getByLabel("Agent for the next run", { exact: true }).click();
  await page.getByRole("button", { name: new RegExp(`^${other.name} ·`) }).click();
  await page.getByRole("button", { name: "Use current settings", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await launch.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByPlaceholder("Message the agent").fill("reply: Handover complete.");
  await page.getByPlaceholder("Message the agent").press("Enter");
  await expect.poll(async () => (await api.getTask(task.id)).launch?.agentId).toBe(other.id);
  await api.status(task.id, "review");
  await expect(page.getByRole("region", { name: "Conversation" })).toContainText(
    "First run complete.",
  );
  await page.getByRole("button", { name: "Hide details", exact: true }).click();
  await shoot(page, "crew-task-handover");
  await page.getByRole("button", { name: "Show details", exact: true }).click();
  await page.getByRole("tab", { name: "Details", exact: true }).click();
  await shoot(page, "crew-inspector-launch");
});

test("selected flow export includes its agent; import reviews clashes, text and stale fingerprints", async ({
  page,
  request,
}) => {
  const api = core(request);
  const agent = await api.call<Agent>("POST", "/api/agents", {
    name: `Portable reviewer ${unique()}`,
    engineId: "fake",
    skills: ["fixture-review"],
    instructions: "Keep original instructions.",
  });
  const flow = await api.call<Flow>("POST", "/api/flows", {
    name: `Portable flow ${unique()}`,
    graph: {
      blocks: [
        {
          id: "review",
          name: "Review",
          type: "agent",
          position: { x: 0, y: 0 },
          agentId: agent.id,
          access: "read",
          instructions: "Review the work.",
        },
      ],
      edges: [],
      startBlockId: "review",
      maxSteps: 10,
    },
  });
  await openApp(page, "/flows", { sample: false, theme: "auto" });
  await share(page, "Export…");
  await page.getByRole("checkbox", { name: flow.name, exact: true }).check();
  await expect(
    page.getByRole("checkbox", { name: `${agent.name} Required`, exact: true }),
  ).toBeChecked();
  await expect(
    page.getByRole("checkbox", { name: `${agent.name} Required`, exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole("button", { name: "Download file", exact: true })).toBeEnabled();
  await shoot(page, "crew-export-selection");
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download file", exact: true }).click();
  const download = await pending;
  const file = await download.path();
  expect(file).not.toBeNull();
  if (!file) throw new Error("The bundle download did not complete.");
  const bundle = JSON.parse(readFileSync(file, "utf8")) as ExportDocument;
  expect(bundle.agents).toHaveLength(1);
  expect(bundle.flows).toHaveLength(1);
  expect(bundle.agents[0]?.skills).toEqual(["fixture-review"]);
  await page.keyboard.press("Escape");
  await page.goto("/agents");
  await share(page, "Import…");
  const imported = bundle.agents[0];
  if (!imported) throw new Error("Missing exported agent.");
  imported.instructions =
    `<img src=x onerror=alert(1)>\n${"Full instruction preview. ".repeat(25)}`.trim();
  bundle.flows = [];
  await page.getByLabel("Paste a bundle", { exact: true }).fill(JSON.stringify(bundle));
  await expect(page.getByRole("button", { name: "Confirm import", exact: true })).toBeEnabled();
  await page.getByRole("region", { name: "Import preview" }).locator("summary").first().click();
  await page
    .getByRole("region", { name: "Import preview" })
    .getByText("Agent instructions", { exact: true })
    .click();
  await expect(page.getByRole("region", { name: "Import preview" })).toContainText(
    imported.instructions,
  );
  await expect(page.getByRole("region", { name: "Import preview" }).locator("img")).toHaveCount(0);
  await shoot(page, "crew-import-preview");
  await api.agent(`${agent.name} (imported)`);
  await page.getByRole("button", { name: "Confirm import", exact: true }).click();
  await expect(page.getByRole("button", { name: "Preview again", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm import", exact: true })).toBeDisabled();
  await shoot(page, "crew-import-conflict");
  await page.getByRole("button", { name: "Preview again", exact: true }).click();
  await expect(page.getByRole("region", { name: "Import preview" })).toContainText(
    `${agent.name} (imported 2)`,
  );
  await page.getByRole("button", { name: "Confirm import", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(
    (await api.call<Agent[]>("GET", "/api/agents")).find(
      (entry) => entry.name === `${agent.name} (imported 2)`,
    )?.instructions,
  ).toBe(imported.instructions);
});

test("import file, size rejection and cancellation never apply an old preview", async ({
  page,
  request,
}) => {
  const api = core(request);
  const agent = await api.agent(`File reviewer ${unique()}`);
  const bundle = await api.call<ExportDocument>("POST", "/api/export", {
    agentIds: [agent.id],
    flowIds: [],
  });
  const imported = bundle.agents[0];
  if (!imported) throw new Error("Missing exported agent.");
  imported.name = `From a file ${unique()}`;
  await openApp(page, "/agents", { sample: false, theme: "auto" });
  await share(page, "Import…");
  await page.getByLabel("Bundle file", { exact: true }).setInputFiles({
    name: "crew.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(bundle)),
  });
  await expect(page.getByRole("button", { name: "Confirm import", exact: true })).toBeEnabled();
  await page.getByLabel("Bundle file", { exact: true }).setInputFiles({
    name: "too-large.json",
    mimeType: "application/json",
    buffer: Buffer.alloc(2 * 1024 * 1024 + 1, " "),
  });
  await expect(page.getByRole("alert")).toContainText("2 MB or smaller");
  await expect(page.getByRole("button", { name: "Confirm import", exact: true })).toBeDisabled();
  await shoot(page, "crew-import-size-error");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(
    (await api.call<Agent[]>("GET", "/api/agents")).some((entry) => entry.name === imported.name),
  ).toBe(false);
});

test("a dropped bundle needs explicit mapping for an unknown engine and resets its launch options", async ({
  page,
  request,
}) => {
  const api = core(request);
  const agent = await api.agent(`Mapping source ${unique()}`);
  const bundle = await api.call<ExportDocument>("POST", "/api/export", {
    agentIds: [agent.id],
    flowIds: [],
  });
  const imported = bundle.agents[0];
  if (!imported) throw new Error("Missing exported agent.");
  imported.name = `Mapped reviewer ${unique()}`;
  imported.engineId = "remote-review";
  imported.model = "remote-model";
  imported.engineMode = "remote-mode";
  imported.args = ["--remote-option"];
  imported.skills = ["fixture-review"];
  bundle.engines = [{ id: "remote-review", kind: null, label: "Remote review engine" }];
  await openApp(page, "/agents", { sample: false, theme: "auto" });
  await share(page, "Import…");
  const transfer = await page.evaluateHandle((text) => {
    const data = new DataTransfer();
    data.items.add(new File([text], "crew.json", { type: "application/json" }));
    return data;
  }, JSON.stringify(bundle));
  await page.getByTestId("import-bundle").dispatchEvent("drop", { dataTransfer: transfer });
  await expect(page.getByRole("region", { name: "Import preview" })).toContainText(
    "Choose a local engine",
  );
  await expect(page.getByRole("button", { name: "Confirm import", exact: true })).toBeDisabled();
  await page.getByRole("combobox").selectOption("fake");
  await expect(page.getByRole("button", { name: "Confirm import", exact: true })).toBeEnabled();
  await expect(page.getByRole("region", { name: "Import preview" })).toContainText("will be reset");
  await page.getByRole("region", { name: "Import preview" }).locator("summary").first().click();
  await shoot(page, "crew-import-engine-mapping");
  await page.getByRole("button", { name: "Confirm import", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const created = (await api.call<Agent[]>("GET", "/api/agents")).find(
    (entry) => entry.name === imported.name,
  );
  expect(created).toMatchObject({
    engineId: "fake",
    model: null,
    engineMode: null,
    skills: ["fixture-review"],
  });
  await transfer.dispose();
});

test("deleting from a stale confirmation reloads the agent and requires another click", async ({
  page,
  request,
}) => {
  const api = core(request);
  const agent = await api.agent(`Delete reviewer ${unique()}`);
  await openApp(page, "/agents", { sample: false, theme: "auto" });
  await page.getByRole("button", { name: `More for ${agent.name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete…", exact: true }).click();
  const updated = await api.call<Agent>("PATCH", `/api/agents/${agent.id}`, {
    name: `Renamed reviewer ${unique()}`,
  });
  await page.getByRole("button", { name: "Delete agent", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toContainText("The latest agent is shown");
  await expect(page.getByRole("alertdialog")).toContainText(updated.name);
  expect(
    (await api.call<Agent[]>("GET", "/api/agents")).some((entry) => entry.id === agent.id),
  ).toBe(true);
  await shoot(page, "crew-agent-delete-conflict");
  await page.getByRole("button", { name: "Delete agent", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  expect(
    (await api.call<Agent[]>("GET", "/api/agents")).some((entry) => entry.id === agent.id),
  ).toBe(false);
});

test("duplicate keeps a maximum-length Unicode name valid", async ({ page, request }) => {
  const api = core(request);
  const agent = await api.agent(`${"a".repeat(70)}👩‍💻${unique().slice(0, 5)}`);
  await openApp(page, "/agents", { sample: false });
  await page.getByRole("button", { name: `More for ${agent.name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
  const name = await page.getByRole("textbox", { name: "Name", exact: true }).inputValue();
  expect(name.length).toBeLessThanOrEqual(80);
  expect(name.endsWith(" (copy)")).toBe(true);
  await page.getByRole("button", { name: "Create agent", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await api.call<Agent[]>("GET", "/api/agents")).some((entry) => entry.name === name)).toBe(
    true,
  );
});

test("launch review shows the engine's negotiated settings", async ({ page, request }) => {
  const api = core(request);
  const agent = await api.call<Agent>("POST", "/api/agents", {
    name: `Negotiated settings ${unique()}`,
    engineId: "fake",
    model: "does-not-exist",
    engineMode: "ultra",
  });
  const task = await api.task(agent, "Review applied settings", "echo-session");
  await api.start(task);
  await openApp(page, `/tasks/${task.id}`, { sample: false, theme: "auto" });
  await page.getByRole("button", { name: "Launch settings", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Launch settings", exact: true });
  await expect(dialog).toContainText("Requested does-not-exist — the engine is using fake-small");
  await expect(dialog).toContainText("Requested ultra — the engine is using default");
  await shoot(page, "crew-negotiated-launch");
});

for (const landed of [true, false]) {
  test(`a lost import answer is reconciled before retrying (committed: ${landed})`, async ({
    page,
    request,
  }) => {
    const api = core(request);
    const name = `Lost import ${unique()}`;
    const agent = await api.agent(name);
    const document = await api.call<ExportDocument>("POST", "/api/export", {
      agentIds: [agent.id],
      flowIds: [],
    });
    const first = document.agents[0];
    if (!first) throw new Error("Missing exported Agent");
    first.instructions = "Imported instructions differ.";
    let dropped = false;
    await page.route("**/api/import", async (route) => {
      const body: unknown = route.request().postDataJSON();
      if (
        body &&
        typeof body === "object" &&
        "dryRun" in body &&
        body.dryRun === false &&
        !dropped
      ) {
        dropped = true;
        if (landed) expect((await route.fetch()).status()).toBe(201);
        await route.abort("failed");
      } else await route.continue();
    });
    await openApp(page, "/agents", { sample: false, theme: "auto" });
    await share(page, "Import…");
    const dialog = page.getByTestId("import-bundle");
    await dialog.getByLabel("Paste a bundle").fill(JSON.stringify(document));
    await expect(dialog.getByRole("button", { name: "Confirm import" })).toBeEnabled();
    await dialog.getByRole("button", { name: "Confirm import" }).click();
    await expect(
      dialog.getByText("This import may have completed.", { exact: true }),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Confirm import" })).toBeDisabled();
    await dialog.getByRole("button", { name: "Preview again" }).click();
    if (landed) {
      await expect(dialog.getByText(/The refreshed plan changed/)).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Confirm import" })).toBeDisabled();
      first.name = `${name} edited`;
      await dialog.getByLabel("Paste a bundle").fill(JSON.stringify(document));
      await expect(
        dialog.getByText("This import may have completed.", { exact: true }),
      ).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Confirm import" })).toBeDisabled();
    } else {
      await expect(dialog.getByText(/Nothing was created/)).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Confirm import" })).toBeEnabled();
      await dialog.getByRole("button", { name: "Confirm import" }).click();
      await expect(dialog).toHaveCount(0);
    }
    expect(
      (await api.call<Agent[]>("GET", "/api/agents")).filter((entry) =>
        entry.name.startsWith(name),
      ),
    ).toHaveLength(2);
    if (landed) await shoot(page, "crew-import-uncertain");
  });
}

test("Duplicate detects canonically identical copy names", async ({ page, request }) => {
  const api = core(request);
  const source = await api.agent(`Case ${unique()} J\u030c`);
  await api.agent(`${source.name.toLowerCase().normalize("NFC")} (copy)`);
  await openApp(page, "/agents", { sample: false });
  await page.getByRole("button", { name: `More for ${source.name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
    `${source.name} (copy 2)`,
  );
  await page.getByRole("button", { name: "Create agent", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("import engine mapping ignores inherited object properties", async ({ page, request }) => {
  const api = core(request);
  const agent = await api.agent(`Prototype mapping ${unique()}`);
  const exported = await api.call<ExportDocument>("POST", "/api/export", {
    agentIds: [agent.id],
    flowIds: [],
  });
  await openApp(page, "/agents", { sample: false });
  await share(page, "Import…");
  {
    const id = "constructor";
    const document = {
      ...exported,
      engines: [{ id, kind: "fake", label: `Source ${id}` }],
      agents: exported.agents.map((entry) => ({ ...entry, engineId: id })),
    };
    await page.getByLabel("Paste a bundle").fill(JSON.stringify(document));
    await expect(page.getByLabel(`Source ${id} · fake`, { exact: true })).toHaveValue("fake");
    await expect(page.getByRole("button", { name: "Confirm import" })).toBeEnabled();
  }
});
