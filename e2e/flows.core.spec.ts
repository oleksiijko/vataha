import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import type {
  Agent,
  Changes,
  Flow,
  FlowGraph,
  FlowRun,
  FlowRunView,
  Project,
  Task,
} from "../src/shared/contracts";
import { planBuildReview, raceTwoModels } from "../src/shared/flow-templates";
import { core, shoot } from "./crew";
import { saveFlow } from "./flow-support";
import { openApp, tempDir } from "./support";

let agent: Agent;
let other: Agent;
let project: Project;
let gitProject: Project;
const finish =
  'reply: The changes are ready.\nmcp:finish {"summary":"Updated the implementation and checked the result.","outcome":"ok"}';
const unique = () => Math.random().toString(36).slice(2, 8);
const block = (id: string, type: "agent" | "gate" = "agent") =>
  type === "agent"
    ? {
        id,
        name: id,
        type,
        position: { x: id === "Build" ? 0 : 340, y: 0 },
        agentId: agent.id,
        access: "write" as const,
        instructions: finish,
      }
    : {
        id,
        name: id,
        type,
        position: { x: 340, y: 0 },
        prompt: "Review the changes before continuing.",
      };
function approvalGraph(): FlowGraph {
  return {
    blocks: [block("Build"), block("Approval", "gate")],
    edges: [{ id: "build-approve", from: "Build", to: "Approval" }],
    startBlockId: "Build",
    maxSteps: 20,
  };
}
async function saveAndRun(
  request: Parameters<typeof core>[0],
  graph: FlowGraph,
  chosenProject = project,
) {
  const api = core(request);
  const flow = await api.call<Flow>("POST", "/api/flows", { name: `Release ${unique()}`, graph });
  const run = await api.call<FlowRun>("POST", `/api/flows/${flow.id}/run`, {
    projectId: chosenProject.id,
    goal: "Prepare the release",
  });
  return { flow, run };
}
async function runState(
  request: Parameters<typeof core>[0],
  id: string,
  status: FlowRun["status"],
) {
  await expect
    .poll(
      async () => (await core(request).call<FlowRunView>("GET", `/api/flow-runs/${id}`)).run.status,
      { timeout: 30_000 },
    )
    .toBe(status);
  return (await core(request).call<FlowRunView>("GET", `/api/flow-runs/${id}`)).run;
}
function errors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && /Maximum update depth|not initialized/.test(message.text()))
      errors.push(message.text());
  });
  return errors;
}

test.beforeAll(async ({ request }) => {
  const api = core(request);
  agent = await api.agent(`Ada ${unique()}`);
  other = await api.agent(`Mira ${unique()}`);
  const path = tempDir("flow-project-");
  project = await api.call<Project>("POST", "/api/projects", {
    path,
    name: "Flow workspace",
    checkCommand: "bun --version",
  });
  const repo = tempDir("flow-race-");
  execFileSync("git", ["init", "-b", "main", repo]);
  execFileSync("git", ["-C", repo, "config", "user.name", "Flow tests"]);
  execFileSync("git", ["-C", repo, "config", "user.email", "flows@example.test"]);
  writeFileSync(join(repo, "README.md"), "Flow fixture\n");
  execFileSync("git", ["-C", repo, "add", "README.md"]);
  execFileSync("git", ["-C", repo, "commit", "-m", "Initial fixture"]);
  gitProject = await api.call<Project>("POST", "/api/projects", {
    path: repo,
    name: "Race workspace",
  });
  if (process.env.VATAHA_SHOTS_DIR) mkdirSync(process.env.VATAHA_SHOTS_DIR, { recursive: true });
});
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("create from a template, edit, save, reload, and inspect runs", async ({ page }) => {
  const failures = errors(page);
  await openApp(page, "/flows", { sample: false });
  await shoot(page, "01-flows-empty");
  await page.getByRole("button", { name: /Add first block|New flow/, exact: true }).click();
  await shoot(page, "02-new-flow");
  await page.getByRole("button", { name: "Plan, build, review", exact: true }).click();
  for (const label of ["Planner", "Builder", "Reviewer"]) {
    await page.getByLabel(label, { exact: true }).click();
    if (label === "Planner") await shoot(page, "crew-flow-role-picker");
    await page.getByRole("button", { name: new RegExp(`^${agent.name}`) }).click();
  }
  await shoot(page, "03-template-roles");
  await page.getByRole("button", { name: "Create flow", exact: true }).click();
  await expect(page.getByTestId("flow-block")).toHaveCount(3);
  await shoot(page, "04-editor-palette");
  const renamed = `Release checklist ${unique()}`;
  await page.getByRole("textbox", { name: "Flow name" }).fill(renamed);
  await page.getByTestId("flow-block").filter({ hasText: "Build" }).click();
  await page.getByLabel("Instructions", { exact: true }).fill("Make the requested changes.");
  await page.getByLabel("Name", { exact: true }).fill("Implement");
  await shoot(page, "05-block-settings");
  await saveFlow(page);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Flow name" })).toHaveValue(renamed);
  await page.getByTestId("flow-block").filter({ hasText: "Implement" }).click();
  await expect(page.getByLabel("Instructions", { exact: true })).toHaveValue(
    "Make the requested changes.",
  );
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await shoot(page, "06-run-dialog");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Runs", exact: true }).click();
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeVisible();
  await shoot(page, "07-runs-empty");
  expect(failures).toEqual([]);
});

test("What if keeps the original decision, compares the new one and separates task drafts", async ({
  page,
  request,
}) => {
  const failures = errors(page);
  const decision = "Reserve the completed state for finished tasks.";
  const acceptanceTest = "Verify 199 of 200 using @report.ts and ```markers```.";
  const { flow, run } = await saveAndRun(request, {
    startBlockId: "review",
    maxSteps: 2,
    edges: [],
    blocks: [
      {
        id: "review",
        name: "Release decision",
        type: "agent",
        access: "read",
        position: { x: 0, y: 0 },
        agentId: agent.id,
        instructions: `mcp:finish ${JSON.stringify({ summary: "Reviewed", data: { decision, acceptanceTest } })}`,
      },
    ],
  });
  await runState(request, run.id, "completed");
  await openApp(page, `/flows/${flow.id}?tab=runs`, { sample: false });
  const challenge = page.getByRole("button", { name: "What if…" });
  await challenge.click();
  const dialog = page.getByRole("dialog", { name: "What if…" });
  const submit = dialog.getByRole("button", { name: "Run", exact: true });
  await expect(submit).toBeDisabled();
  await expect(dialog.getByLabel("Project", { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel("Project", { exact: true })).toHaveValue(project.id);
  await expect(dialog).toContainText("Prepare the release");
  await expect(dialog).not.toContainText(decision);
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: /Prepare the release/ }).click();
  await challenge.click();
  const change = "A legacy client still expects an integer.";
  await dialog.getByLabel("What changes?").fill(change);
  await shoot(page, "what-if");
  await submit.click();
  const comparison = page.getByRole("heading", { name: "Compare decisions" });
  await expect(comparison).toBeVisible();
  const url = page.url();
  expect(url).not.toContain(run.id);
  const variationRun = await runState(
    request,
    new URL(url).pathname.split("/").pop() ?? "",
    "completed",
  );
  const api = core(request);
  const firstCard = await api.getTask(run.taskId);
  const nextCard = await api.getTask(variationRun.taskId);
  expect(firstCard.roomId).not.toBe(nextCard.roomId);
  const original = page.getByRole("article", { name: "Original" });
  const variation = page.getByRole("article", { name: "What if" });
  const firstRoom = original.getByRole("link", { name: "Room" });
  const nextRoom = variation.getByRole("link", { name: "Room" });
  await expect(firstRoom).toHaveAttribute("href", `/rooms/${firstCard.roomId}`);
  await expect(nextRoom).toHaveAttribute("href", `/rooms/${nextCard.roomId}`);
  const sourceUrl = `**/api/flow-runs/${run.id}`;
  await page.route(sourceUrl, (route) =>
    route.fulfill({ status: 503, json: { error: "Run temporarily unavailable." } }),
  );
  await page.reload();
  await expect(page.getByText(change, { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1024, height: 700 });
  await expect(page.getByRole("alert")).toContainText("Showing its saved decision");
  await expect(firstRoom).toHaveCount(0);
  await expect(nextRoom).toHaveAttribute("href", `/rooms/${nextCard.roomId}`);
  await expect(original).toContainText(decision);
  await expect(challenge).toHaveCount(0);
  await page.unroute(sourceUrl);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(original.getByRole("link", { name: "View run" })).toBeVisible();
  await expect(firstRoom).toHaveAttribute("href", `/rooms/${firstCard.roomId}`);
  await expect(nextRoom).toHaveAttribute("href", `/rooms/${nextCard.roomId}`);
  await expect(original).toContainText(decision);
  await expect(variation).toContainText(acceptanceTest);
  await expect(variation.getByRole("link", { name: "Room" })).toBeVisible();
  await challenge.click();
  await expect(dialog).toContainText("Prepare the release");
  await expect(dialog.getByLabel("What changes?")).toHaveValue("");
  await page.keyboard.press("Escape");
  await shoot(page, "decision-comparison");
  await page.setViewportSize({ width: 390, height: 844 });
  await variation.getByRole("button", { name: "Draft task" }).click();
  const prompt = page.getByLabel("What should the agent do?");
  await expect(prompt).toHaveValue(/\x60{4}text[\s\S]*＠report.ts/);
  await expect(prompt).toHaveValue(/A legacy client/);
  await expect(page.getByRole("switch", { name: "Start now" })).not.toBeChecked();
  await prompt.fill("Edited variation draft");
  await page.keyboard.press("Escape");
  await original.getByRole("button", { name: "Draft task" }).click();
  await expect(prompt).toHaveValue(/Reserve the completed state/);
  await expect(prompt).not.toHaveValue(/A legacy client/);
  await page.keyboard.press("Escape");
  await variation.getByRole("link", { name: "View run", exact: true }).click();
  await expect(page.getByTestId("flow-block")).toHaveCount(1);
  await page.getByRole("link", { name: "Compare", exact: true }).click();
  await expect(comparison).toBeVisible();
  await original.getByRole("link", { name: "View run" }).click();
  await expect(page).toHaveURL(new RegExp(run.id));
  expect(failures).toEqual([]);
});

test("Decision room assigns three roles across two read-only steps", async ({ page }) => {
  await openApp(page, "/flows", { sample: false });
  await page.getByRole("button", { name: /Add first block|New flow/, exact: true }).click();
  await page.getByRole("button", { name: "Decision room", exact: true }).click();
  const create = page.getByRole("button", { name: "Create flow", exact: true });
  for (const label of ["Advocate", "Skeptic", "Moderator"]) {
    await expect(create).toBeDisabled();
    await page.getByLabel(label, { exact: true }).click();
    await page.getByRole("button", { name: new RegExp(`^${agent.name}`) }).click();
  }
  await shoot(page, "decision-roles");
  await create.click();
  await expect(page.getByTestId("flow-block")).toHaveCount(2);
  await expect(
    page.getByTestId("flow-block").filter({ hasText: "Two perspectives" }),
  ).toBeVisible();
  await expect(
    page.getByTestId("flow-block").filter({ hasText: "Decision and test" }),
  ).toBeVisible();
});

test("keyboard-only add, connect, undo, delete, and guard unsaved changes", async ({
  page,
  request,
}) => {
  const flow = await core(request).call<Flow>("POST", "/api/flows", {
    name: `Keyboard ${unique()}`,
    graph: { blocks: [], edges: [], startBlockId: "", maxSteps: 20 },
  });
  await openApp(page, `/flows/${flow.id}`, { sample: false });
  await page.getByRole("button", { name: "Agent", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Block palette", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Approval", exact: true }).focus();
  await page.keyboard.press("Enter");
  const first = page.locator(".react-flow__node").filter({ hasText: "Agent" });
  await first.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Agent");
  await page.getByLabel("Connect to", { exact: true }).focus();
  await page.keyboard.press("a");
  await page.keyboard.press("a");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Connect", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  await page.getByLabel("Instructions", { exact: true }).focus();
  await page.keyboard.type("Keep this block");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Delete");
  await expect(page.getByTestId("flow-block")).toHaveCount(2);
  await first.focus();
  await page.keyboard.press("Delete");
  await expect(page.getByTestId("flow-block")).toHaveCount(1);
  await page.getByRole("button", { name: "Undo", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("flow-block")).toHaveCount(2);
  await page.getByRole("link", { name: "Back to flows", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await shoot(page, "24-unsaved-guard");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Delete");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByTestId("flow-block")).toHaveCount(2);
  await page.getByRole("link", { name: "Back to flows", exact: true }).click();
  await page.getByRole("button", { name: "Discard changes", exact: true }).click();
  await expect(page).toHaveURL(/\/flows$/);
});

test("approval, task chat, room and finished replay scrubbing", async ({ page, request }) => {
  const flow = await core(request).call<Flow>("POST", "/api/flows", {
    name: `Release ${unique()}`,
    graph: approvalGraph(),
  });
  const failures = errors(page);
  await openApp(page, `/flows/${flow.id}`, { sample: false });
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page.getByLabel("Goal", { exact: true }).fill("Prepare the release");
  await page.getByLabel("Project", { exact: true }).selectOption(project.id);
  await page.getByRole("dialog").getByRole("button", { name: "Run", exact: true }).click();
  await expect(page).toHaveURL(/\/flow-runs\//);
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  // The start notification can briefly cover the phone's decision buttons.
  if (process.env.VATAHA_SHOTS_DIR)
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 10_000 });
  await shoot(page, "08-approval");
  await page.getByTestId("flow-block").filter({ hasText: "Build" }).click();
  await expect(
    page
      .getByRole("region", { name: "Conversation" })
      .getByText("The changes are ready.", { exact: true }),
  ).toBeVisible();
  await shoot(page, "09-task-chat");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("tab", { name: "Room", exact: true }).click();
  const messageBox = page.getByRole("combobox", { name: /^Message / });
  await expect(messageBox).toBeEditable();
  await shoot(page, "10-run-room");
  await page.getByRole("tab", { name: "Timeline", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByRole("slider", { name: "Replay time" })).toBeVisible();
  await shoot(page, "11-replay");
  const slider = page.getByRole("slider", { name: "Replay time" });
  await slider.focus();
  await page.keyboard.press("Home");
  await expect(page.locator('[data-block-id="Approval"]')).toHaveAttribute("data-state", "pending");
  await slider.focus();
  await page.keyboard.press("End");
  await expect(page.locator('[data-block-id="Approval"]')).toHaveAttribute("data-state", "done");
  await page.getByRole("tab", { name: "Room", exact: true }).click();
  await expect(page.getByRole("region", { name: /^Messages in / })).toBeVisible();
  await expect(messageBox).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Reply to @/ })).toHaveCount(0);
  await page.getByRole("tab", { name: "Timeline", exact: true }).click();
  await page.getByLabel("Replay speed").selectOption("16");
  await page.getByRole("button", { name: "Play replay", exact: true }).click();
  await expect(page.getByRole("button", { name: "Play replay", exact: true })).toBeVisible({
    timeout: 10_000,
  });
  await page.goto(`/flows/${flow.id}?tab=runs`);
  await expect(page.getByRole("link", { name: /Prepare the release/ })).toBeVisible();
  await shoot(page, "12-runs");
  await page.goto("/flows");
  await shoot(page, "13-flow-list");
  expect(failures).toEqual([]);
});

test("control and crew settings save, validate, and keep their labelled ways on", async ({
  page,
  request,
}) => {
  const flow = await core(request).call<Flow>("POST", "/api/flows", {
    name: `Controls ${unique()}`,
    graph: { blocks: [], edges: [], startBlockId: "", maxSteps: 20 },
  });
  await openApp(page, `/flows/${flow.id}`, { sample: false });
  await shoot(page, "17-empty-editor");
  await page.getByRole("button", { name: "Command", exact: true }).click();
  await page.getByLabel("Command", { exact: true }).fill("bun test");
  await page.getByLabel("Time limit in seconds").fill("0");
  await page.getByRole("textbox", { name: "Flow name" }).focus();
  await expect(page.getByLabel("Time limit in seconds")).toHaveValue("0");
  await expect(page.getByRole("button", { name: "Save flow", exact: true })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.getByLabel("Time limit in seconds").fill("30");
  await shoot(page, "18-command-settings");
  for (const [name, shot] of [
    ["Condition", "19-condition-settings"],
    ["Loop", "20-loop-settings"],
    ["Team", "21-team-settings"],
    ["Race", "22-race-settings"],
    ["Debate", "23-debate-settings"],
  ]) {
    if (!name || !shot) throw new Error("Missing settings fixture");
    await page.getByRole("button", { name: "Block palette", exact: true }).click();
    await page.getByRole("button", { name, exact: true }).click();
    if (name === "Condition") {
      await page.getByLabel("What", { exact: true }).selectOption("exitCode");
      await page.getByLabel("Comparison", { exact: true }).selectOption("==");
      await page.getByLabel("Value", { exact: true }).selectOption("0");
      await expect(page.getByTestId("flow-block").filter({ hasText: "Condition" })).toContainText(
        "If tests passed",
      );
    }
    await shoot(page, shot);
  }
  await page.getByTestId("flow-block").filter({ hasText: "Command" }).click();
  await page.getByLabel("Connect to", { exact: true }).selectOption({ label: "Condition" });
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.locator(".flow-edge-label").filter({ hasText: "ok" })).toBeVisible();
  await saveFlow(page);
  await page.reload();
  await expect(page.getByTestId("flow-block")).toHaveCount(6);
  await page.getByTestId("flow-block").filter({ hasText: "Condition" }).click();
  await expect(page.getByLabel("What", { exact: true })).toHaveValue("exitCode");
  await expect(page.getByLabel("Value", { exact: true })).toHaveValue("0");
  await page.getByLabel("Name", { exact: true }).fill("Command");
  await expect(
    page.getByTestId("flow-block").filter({ hasText: 'Two blocks are named "Command".' }).first(),
  ).toBeVisible();
  await page.getByLabel("Name", { exact: true }).fill("Condition");
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
  await page.getByLabel("Value", { exact: true }).selectOption("custom");
  await page.getByLabel("Compare with", { exact: true }).fill("4.5");
  await page.getByRole("button", { name: "Combine conditions", exact: true }).click();
  await page.getByRole("button", { name: "Add condition", exact: true }).click();
  await page.getByLabel("What", { exact: true }).nth(1).selectOption("exitCode");
  await page.getByLabel("Value", { exact: true }).nth(1).selectOption("custom");
  await page.getByLabel("Compare with", { exact: true }).nth(1).fill("7.5");
  await page.getByLabel("Compare with", { exact: true }).first().fill("6.5");
  await page.getByRole("button", { name: "Remove condition", exact: true }).first().click();
  await expect(page.getByLabel("Compare with", { exact: true })).toHaveValue("7.5");
  await page.getByLabel("Compare with", { exact: true }).fill("");
  await expect(page.getByRole("button", { name: "Save flow", exact: true })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.getByRole("button", { name: "Remove condition", exact: true }).first().click();
  await page.getByRole("button", { name: "Save flow", exact: true }).click();
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
});

test("history loading and failures can recover, and missing flows and runs are explicit", async ({
  page,
  request,
}) => {
  const flow = await core(request).call<Flow>("POST", "/api/flows", {
    name: `History ${unique()}`,
    graph: approvalGraph(),
  });
  const held = Promise.withResolvers<void>();
  let failHistory = true;
  await page.route("**/api/flow-runs?**", async (route) => {
    await held.promise;
    if (failHistory)
      await route.fulfill({ status: 503, json: { error: "History is unavailable. Try again." } });
    else await route.continue();
  });
  await openApp(page, `/flows/${flow.id}?tab=runs`, { sample: false });
  await expect(page.getByRole("navigation", { name: "Flow tabs" })).toBeVisible();
  await shoot(page, "25-runs-loading");
  held.resolve();
  await expect(page.getByText("Runs could not be loaded", { exact: true })).toBeVisible();
  await shoot(page, "26-runs-error");
  failHistory = false;
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeVisible();
  await page.goto("/flow-runs/missingrun12");
  await expect(page.getByText("The run could not be loaded", { exact: true })).toBeVisible();
  await shoot(page, "27-run-error");
  await page.goto("/flows/missingflow1");
  await expect(page.getByText("Flow not found", { exact: true })).toBeVisible();
  await shoot(page, "28-flow-missing");
});

test("Describe it opens the Home draft and template agent failures can be retried", async ({
  page,
  request,
}) => {
  const flow = await core(request).call<Flow>("POST", "/api/flows", {
    name: `Draft ${unique()}`,
    graph: { blocks: [], edges: [], startBlockId: "", maxSteps: 20 },
  });
  await openApp(page, `/flows/${flow.id}`, { sample: false });
  await page.getByRole("link", { name: "Describe it", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Message the setup assistant" })).toHaveValue(
    "Create a flow that ",
  );
  await shoot(page, "29-describe-draft");
  let holdRefresh = false;
  const refreshing = Promise.withResolvers<void>();
  const releaseRefresh = Promise.withResolvers<void>();
  await page.route("**/api/state", async (route) => {
    if (holdRefresh) {
      refreshing.resolve();
      await releaseRefresh.promise;
    }
    await route.fulfill({ status: 503, json: { error: "Agents could not be loaded. Try again." } });
  });
  await page.goto("/flows?new=1");
  await page.getByRole("button", { name: "Plan, build, review", exact: true }).click();
  await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
  await shoot(page, "30-template-error");
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  await retry.focus();
  holdRefresh = true;
  try {
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await refreshing.promise;
    await expect(retry).toBeFocused();
  } finally {
    releaseRefresh.resolve();
  }
  await page.unrouteAll({ behavior: "wait" });
  await expect(retry).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Planner", { exact: true })).toBeVisible();
});

test("race contenders show summaries and Changes and a pick finishes", async ({
  page,
  request,
}) => {
  const graph = raceTwoModels({ first: agent.id, second: other.id });
  graph.blocks = graph.blocks.map((block) =>
    block.type === "race" ? { ...block, instructions: finish } : block,
  );
  const { run } = await saveAndRun(request, graph, gitProject);
  await runState(request, run.id, "waiting");
  await openApp(page, `/flow-runs/${run.id}`, { sample: false });
  await expect(page.getByRole("button", { name: "Pick this one", exact: true })).toHaveCount(2);
  await shoot(page, "14-race-pick");
  await page.getByRole("button", { name: "Pick this one", exact: true }).first().click();
  await expect(page.getByRole("slider", { name: "Replay time" })).toBeVisible();
});

test("a failed block retries with a new task, refuses stale actions, then skips", async ({
  page,
  request,
}) => {
  const graph = approvalGraph();
  graph.blocks = graph.blocks.map((block) =>
    block.type === "agent" ? { ...block, instructions: "fail: Could not finish this task" } : block,
  );
  const { run } = await saveAndRun(request, graph);
  const first = await runState(request, run.id, "blocked");
  await openApp(page, `/flow-runs/${run.id}`, { sample: false });
  await shoot(page, "15-failed-run");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect
    .poll(
      async () => {
        const view = await core(request).call<FlowRunView>("GET", `/api/flow-runs/${run.id}`);
        return (
          view.run.state.blocked?.taskId !== first.state.blocked?.taskId &&
          view.run.status === "blocked"
        );
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  await page.route(`**/api/flow-runs/${run.id}/approve`, (route) =>
    route.fulfill({ status: 409, json: { error: "The run is not waiting at a gate." } }),
  );
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("The run is not waiting at a gate.");
  await page.unroute(`**/api/flow-runs/${run.id}/approve`);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByRole("slider", { name: "Replay time" })).toBeVisible();
});

test("an edged run survives 20 frames and stale HTTP polls without update-depth errors", async ({
  page,
  request,
}) => {
  const { run } = await saveAndRun(request, approvalGraph());
  const waiting = await runState(request, run.id, "waiting");
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/ws$/, (ws) => {
    socket = ws;
    ws.connectToServer();
  });
  const failures = errors(page);
  await openApp(page, `/flow-runs/${run.id}`, { sample: false });
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  if (!socket) throw new Error("The live socket did not open");
  for (let n = 1; n <= 20; n++) {
    const response = page.waitForResponse((response) =>
      response.url().endsWith(`/api/flow-runs/${run.id}`),
    );
    socket.send(
      JSON.stringify({
        t: "flow_run.updated",
        run: { ...waiting, revision: waiting.revision + n, updatedAt: waiting.updatedAt + n },
      }),
    );
    await response;
    await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  }
  socket.send(
    JSON.stringify({
      t: "flow_run.updated",
      run: {
        ...waiting,
        status: "running",
        state: { ...waiting.state, waiting: null },
        updatedAt: waiting.updatedAt - 1,
      },
    }),
  );
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  expect(failures).toEqual([]);
});

test("390 px editing, running and replay keep controls in view in both themes", async ({
  page,
  request,
}) => {
  const graph = planBuildReview({ planner: agent.id, builder: agent.id, reviewer: other.id });
  const flow = await core(request).call<Flow>("POST", "/api/flows", {
    name: `Phone ${unique()}`,
    graph,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, `/flows/${flow.id}`, { sample: false });
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.getByRole("button", { name: "Block panel", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Add a block" })).toBeVisible();
    if (process.env.VATAHA_SHOTS_DIR)
      await page.screenshot({
        path: join(process.env.VATAHA_SHOTS_DIR, `16-mobile-panel-390-${colorScheme}.png`),
      });
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByRole("button", { name: "Run", exact: true })).toBeInViewport();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
  const floor = page.getByRole("link", { name: "Floor", exact: true });
  await floor.focus();
  await expect(floor).toHaveAttribute("href", `/floor?flow=${flow.id}`);
  await expect(floor).toBeInViewport();
  const { run } = await saveAndRun(request, approvalGraph());
  await runState(request, run.id, "waiting");
  await page.goto(`/flow-runs/${run.id}`);
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeInViewport();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByRole("slider", { name: "Replay time" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test("race Pick refuses a commit added after Changes, refreshes the review, and preserves focus", async ({
  page,
  request,
}) => {
  const graph = raceTwoModels({ first: agent.id, second: other.id });
  graph.blocks = graph.blocks.map((block) =>
    block.type === "race" ? { ...block, instructions: finish } : block,
  );
  const { run } = await saveAndRun(request, graph, gitProject);
  const waiting = await runState(request, run.id, "waiting");
  const id = waiting.state.waiting?.options?.[0];
  if (!id) throw new Error("Missing contender");
  const api = core(request);
  const tasks = await api.call<Task[]>("GET", "/api/tasks");
  const contender = tasks.find((task) => task.id === id);
  const parent = tasks.find((task) => task.id === run.taskId);
  if (!contender?.worktreePath || !parent?.worktreePath) throw new Error("Missing worktree");
  const reviewed = await api.call<Changes>("GET", `/api/tasks/${id}/changes`);
  await openApp(page, `/flow-runs/${run.id}`, { sample: false });
  const pick = page.getByRole("button", { name: "Pick this one", exact: true }).first();
  await expect(pick).toBeEnabled();
  await expect(page.getByText("No changes", { exact: true })).toHaveCount(2);
  writeFileSync(
    join(contender.worktreePath, "unseen.txt"),
    "A commit that was not in the displayed Changes.\n",
  );
  execFileSync("git", ["-C", contender.worktreePath, "add", "unseen.txt"]);
  execFileSync("git", ["-C", contender.worktreePath, "commit", "-m", "Unreviewed change"]);
  const before = await api.call<FlowRunView>("GET", `/api/flow-runs/${run.id}`);
  const sent = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith(`/flow-runs/${run.id}/pick`),
  );
  await pick.focus();
  await page.keyboard.press("Enter");
  expect((await sent).postDataJSON()).toMatchObject({
    expectedRevision: waiting.revision,
    taskId: id,
    headSha: reviewed.headSha,
    baseSha: reviewed.baseSha,
  });
  await expect(page.getByRole("alert")).toContainText("This contender changed since it was shown.");
  expect(await api.call<FlowRunView>("GET", `/api/flow-runs/${run.id}`)).toEqual(before);
  expect(
    execFileSync("git", ["-C", parent.worktreePath, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim(),
  ).toBe(reviewed.baseSha);
  await expect(pick).toBeFocused();
  await page.getByRole("button", { name: /Added:unseen.txt|Added: unseen.txt/ }).click();
  await expect(page.getByRole("figure", { name: "Changes to unseen.txt" })).toContainText(
    "A commit that was not in the displayed Changes.",
  );
  await shoot(page, "36-race-refreshed-review");
  await pick.click();
  await expect(page.getByRole("slider", { name: "Replay time" })).toBeVisible();
});

test("a reviewer sends work back from the gate and approves only the new attempt", async ({
  page,
  request,
}) => {
  const { run } = await saveAndRun(request, approvalGraph());
  await runState(request, run.id, "waiting");
  await openApp(page, `/flow-runs/${run.id}`, { sample: false, theme: "auto" });
  const changes = page.getByRole("button", { name: "Request changes" });
  await expect(changes).toBeDisabled();
  await page.getByText("Review Build", { exact: true }).click();
  await expect(
    page.getByText("Updated the implementation and checked the result.", { exact: true }).first(),
  ).toBeVisible();
  const note = page.getByLabel("Instructions for the next step");
  await note.fill("Cover the empty state too.");
  await expect(changes).toBeEnabled();
  await shoot(page, "flow-send-back", changes);
  await page.setViewportSize({ width: 1024, height: 700 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await changes.focus();
  await page.keyboard.press("Enter");
  await expect
    .poll(
      async () =>
        (await core(request).call<FlowRunView>("GET", `/api/flow-runs/${run.id}`)).run.state.steps,
    )
    .toBe(4);
  await expect(note).toHaveValue("");
  await expect(changes).toBeDisabled();
  await page.emulateMedia({ colorScheme: "light" });
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await runState(request, run.id, "completed");
});

test("reviewers can copy structured output and revisit their note after approval", async ({
  page,
  request,
}) => {
  const graph = approvalGraph();
  const build = graph.blocks[0];
  if (build?.type !== "agent") throw new Error("Missing Build block");
  const data = { record_fact: "Check <script> as text", passed: false, count: 0, missing: null };
  build.instructions = `mcp:finish ${JSON.stringify({ summary: "Report ready.", data })}`;
  const { run } = await saveAndRun(request, graph);
  await runState(request, run.id, "waiting");
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => sessionStorage.setItem("test-copy", text) },
    });
  });
  await openApp(page, `/flow-runs/${run.id}`, { sample: false, theme: "auto" });
  const review = page.getByRole("region", { name: "Decision details" });
  await review.getByText("Review Build", { exact: true }).click();
  await expect(review.getByText(data.record_fact, { exact: true })).toBeVisible();
  const copy = review.getByRole("button", { name: "Copy output as JSON" });
  await shoot(page, "flow-output", copy);
  await copy.click();
  expect(
    JSON.parse(await page.evaluate(() => sessionStorage.getItem("test-copy") ?? "null")),
  ).toEqual(data);
  const note = "Check contrast before merging.";
  await page.getByLabel("Instructions for the next step").fill(note);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await runState(request, run.id, "completed");
  const panel = page.getByRole("complementary", { name: "Run details" });
  await panel.getByText("Review note", { exact: true }).click();
  await expect(panel.getByText(note, { exact: true })).toBeVisible();
  await panel.getByText("Summary", { exact: true }).click();
  await expect(panel.getByText(data.record_fact, { exact: true })).toBeVisible();
});

test("pause before the next block survives reload without consuming the approval", async ({
  page,
  request,
}) => {
  const graph = approvalGraph();
  const build = graph.blocks[0];
  if (build?.type !== "agent") throw new Error("Missing Build block");
  build.instructions = `delay: 5000\n${finish}`;
  const { run } = await saveAndRun(request, graph);
  await openApp(page, `/flow-runs/${run.id}`, { sample: false, theme: "dark" });
  await page.getByRole("button", { name: "Pause after step" }).click();
  await expect(page.getByRole("button", { name: "Cancel pause" })).toBeVisible();
  await expect(page.getByText('Paused before "Approval".', { exact: true }).first()).toBeVisible({
    timeout: 15000,
  });
  await page.reload();
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await runState(request, run.id, "completed");
});
