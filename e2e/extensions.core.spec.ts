import { expect, test } from "@playwright/test";
import type { Agent, Flow, FlowGraph, FlowRunView, Project } from "../src/shared/contracts";
import { core, shoot } from "./crew";
import { saveFlow } from "./flow-support";
import { openApp, tempDir } from "./support";

let agent: Agent;
let project: Project;
const finish = 'mcp:finish {"summary":"Typed result","data":{"count":3}}';
const step = (instructions = finish): FlowGraph["blocks"][number] => ({
  id: "step",
  name: "Produce",
  type: "agent",
  position: { x: 0, y: 0 },
  agentId: agent.id,
  access: "write",
  instructions,
});
const graph = (blocks: FlowGraph["blocks"], edges: FlowGraph["edges"] = []): FlowGraph => ({
  blocks,
  edges,
  startBlockId: blocks[0]?.id ?? "",
  maxSteps: 20,
});

test.beforeAll(async ({ request }) => {
  const api = core(request);
  agent = await api.agent(`Extensions ${Date.now()}`);
  project = await api.call<Project>("POST", "/api/projects", {
    path: tempDir("extensions-"),
    name: "Flow extensions",
  });
});

for (const scenario of [
  "subflows",
  "structured outputs",
  "token budgets",
  "time budgets",
] as const) {
  test(scenario, async ({ page, request }) => {
    const api = core(request);
    let definition = graph([step()]);
    if (scenario === "subflows") {
      const child = await api.call<Flow>("POST", "/api/flows", {
        name: `Child ${Date.now()}`,
        graph: definition,
      });
      definition = graph(
        [
          {
            id: "nested",
            name: "Nested",
            type: "subflow",
            flowId: child.id,
            position: { x: 0, y: 0 },
          },
          {
            id: "approve",
            name: "Approval",
            type: "gate",
            prompt: "Approve nested result",
            position: { x: 340, y: 0 },
          },
        ],
        [{ id: "exit", from: "nested", to: "approve" }],
      );
    }
    if (scenario === "token budgets") definition = graph([step(`usage: 10 5\n${finish}`)]);
    if (scenario === "time budgets") definition = graph([step(`delay: 5000\n${finish}`)]);
    const flow = await api.call<Flow>("POST", "/api/flows", {
      name: `${scenario} ${Date.now()}`,
      graph: definition,
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openApp(page, `/flows/${flow.id}`, { sample: false });
    if (scenario === "subflows") {
      await page.getByTestId("flow-block").filter({ hasText: "Nested" }).click();
      await expect(page.getByRole("link", { name: "Open flow", exact: true })).toBeVisible();
      await shoot(page, "extensions-subflow");
    }
    if (scenario === "structured outputs") {
      await page.getByTestId("flow-block").click();
      await page.getByRole("button", { name: "Add output field" }).click();
      await page.getByLabel("Field 1", { exact: true }).fill("count");
      await page
        .getByRole("region", { name: "Output schema" })
        .getByLabel("Type", { exact: true })
        .selectOption("number");
      await saveFlow(page);
      await shoot(page, "extensions-output-schema");
    }
    await page.getByRole("button", { name: "Run", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Goal", { exact: true }).fill("Verify the flow extension");
    await dialog.getByLabel("Project", { exact: true }).selectOption(project.id);
    if (scenario === "token budgets")
      await dialog.getByLabel("Token budget (optional)", { exact: true }).fill("15");
    if (scenario === "time budgets")
      await dialog.getByLabel("Time budget in minutes (optional)", { exact: true }).fill("0.01");
    await dialog.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page).toHaveURL(/\/flow-runs\//);
    const runId = new URL(page.url()).pathname.split("/").at(-1);
    const view = () => api.call<FlowRunView>("GET", `/api/flow-runs/${runId}`);
    if (scenario === "subflows") {
      await expect(
        page.getByTestId("flow-block").filter({ hasText: "Nested › Produce" }),
      ).toBeVisible();
      await page.getByRole("button", { name: "Approve", exact: true }).click();
    }
    if (scenario.includes("budgets")) {
      await expect(page.getByText("Budget reached", { exact: true }).first()).toBeVisible();
      await expect.poll(async () => (await view()).run.state.blocked?.kind).toBe("budget");
      if (scenario === "token budgets") {
        expect(Object.values((await view()).run.state.reportedUsage ?? {})).toEqual([15]);
        await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
        await shoot(page, "extensions-budget");
        await page.getByRole("button", { name: "Retry", exact: true }).click();
      } else {
        expect((await view()).run.state.handoffs).toEqual([]);
        await page.getByRole("button", { name: "Stop", exact: true }).click();
        await expect.poll(async () => (await view()).run.status).toBe("stopped");
        return;
      }
    }
    await expect.poll(async () => (await view()).run.status).toBe("completed");
    const completed = (await view()).run;
    expect(completed.state.handoffs[0]?.data).toEqual({ count: 3 });
    if (scenario === "token budgets") expect(completed.state.budgetLimit?.maxTokens).toBe(30);
    if (scenario === "subflows")
      expect(completed.snapshot.blocks.map((block) => block.name)).toEqual([
        "Nested › Produce",
        "Approval",
      ]);
  });
}
