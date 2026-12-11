import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import type {
  Agent,
  Flow,
  FlowGraph,
  FlowRun,
  FlowRunView,
  Project,
  Task,
} from "../src/shared/contracts";
import { core, shoot } from "./crew";
import { saveFlow } from "./flow-support";
import { openApp } from "./support";

let agent: Agent;
let project: Project;
const gate = (id: string, x = 0) => ({
  id,
  name: id,
  type: "gate" as const,
  position: { x, y: 0 },
  prompt: `Approve ${id} only.`,
});
const graph = (): FlowGraph => ({
  blocks: [gate("Gate A"), gate("Gate B", 340)],
  edges: [{ id: "a-b", from: "Gate A", to: "Gate B" }],
  startBlockId: "Gate A",
  maxSteps: 20,
});
const view = (request: APIRequestContext, id: string) =>
  core(request).call<FlowRunView>("GET", `/api/flow-runs/${id}`);
async function create(request: APIRequestContext, value = graph()) {
  return core(request).call<Flow>("POST", "/api/flows", {
    name: `Review ${crypto.randomUUID()}`,
    graph: value,
  });
}
async function start(request: APIRequestContext, value = graph()) {
  const flow = await create(request, value);
  const run = await core(request).call<FlowRun>("POST", `/api/flows/${flow.id}/run`, {
    projectId: project.id,
    goal: "Review regression",
  });
  return { flow, run };
}
async function stop(request: APIRequestContext, id: string) {
  const { run } = await view(request, id);
  if (run.status !== "completed" && run.status !== "stopped")
    await core(request).call("POST", `/api/flow-runs/${id}/stop`, {
      expectedRevision: run.revision,
    });
}
async function open(page: Page, path: string) {
  await openApp(page, path, { sample: false });
}

test.beforeAll(async ({ request }) => {
  agent = await core(request).agent(`Review ${crypto.randomUUID()}`);
  project = await core(request).project();
});
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("4: a 160 ms double-click approves only the gate that was shown", async ({
  page,
  request,
}) => {
  const { run } = await start(request);
  await open(page, `/flow-runs/${run.id}`);
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toBeEnabled();
  let requests = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/approve")) requests++;
  });
  await approve.dblclick({ delay: 160 });
  await page.waitForTimeout(300);
  const next = await view(request, run.id);
  expect(next.run.state.waiting?.blockId).toBe("Gate B");
  expect(next.events.filter((e) => e.kind === "approved")).toHaveLength(1);
  expect(requests).toBe(1);
  // The new gate must settle before a separate gesture can consent to it.
  await expect(approve).toBeEnabled();
  await approve.dispatchEvent("click", { detail: 2 });
  await page.waitForTimeout(100);
  expect(requests).toBe(1);
  await approve.click();
  await expect(page.getByRole("slider", { name: "Replay time" })).toBeVisible();
});

test("5: Save locks Undo, Redo, layout, fields and graph edits until persistence", async ({
  page,
  request,
}) => {
  const flow = await create(request);
  await open(page, `/flows/${flow.id}`);
  const name = page.getByRole("textbox", { name: "Flow name" });
  const draft = `Saved ${flow.id}`;
  await name.fill(draft);
  await page.waitForTimeout(450);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  await page.route(`**/api/flows/${flow.id}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    requests++;
    await held;
    await route.continue();
  });
  try {
    await page.getByRole("button", { name: "Save flow", exact: true }).click();
    await expect.poll(() => requests).toBe(1);
    for (const label of ["Undo", "Redo", "Auto layout"]) {
      const control = page.getByRole("button", { name: label, exact: true });
      await expect(control).toHaveAttribute("aria-disabled", "true");
      await expect(control).toHaveAccessibleDescription("Saving…");
    }
    await expect(name).toBeDisabled();
    for (const label of ["Save flow", "Undo", "Redo", "Auto layout"]) {
      const control = page.getByRole("button", { name: label, exact: true });
      await control.evaluate((button: HTMLButtonElement) => button.click());
      await control.focus();
      for (const key of ["Enter", "Space", "ArrowDown"]) await page.keyboard.press(key);
      await expect(control).toBeFocused();
      const box = await control.boundingBox();
      if (!box) throw new Error(`${label} is missing`);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    }
    expect(requests).toBe(1);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(name).toHaveValue(draft);
    expect(await page.locator(".react-flow__node.draggable").count()).toBe(0);
  } finally {
    release();
  }
  await expect(page.getByRole("button", { name: "Save flow", exact: true })).toHaveAttribute(
    "data-save-state",
    "saved",
  );
  await page.reload();
  await expect(name).toHaveValue(draft);
});

test("6: an agent permission puts both the run and its block in Needs an answer", async ({
  page,
  request,
}) => {
  const asker = await core(request).call<Agent>("POST", "/api/agents", {
    name: `Asker ${crypto.randomUUID()}`,
    engineId: "fake",
    autonomy: "ask",
  });
  const { run } = await start(request, {
    blocks: [
      {
        id: "Work",
        name: "Work",
        type: "agent",
        agentId: asker.id,
        instructions: 'permission: Edit review.txt\nmcp:finish {"summary":"Done"}',
        access: "write",
        position: { x: 0, y: 0 },
      },
    ],
    edges: [],
    startBlockId: "Work",
    maxSteps: 20,
  });
  try {
    await expect
      .poll(
        async () =>
          (await core(request).call<Task[]>("GET", "/api/tasks")).find(
            (t) => t.parentTaskId === run.taskId,
          )?.attention?.kind,
      )
      .toBe("permission");
    await open(page, `/flow-runs/${run.id}`);
    await expect(page.locator("header")).toContainText("Needs an answer");
    await expect(page.getByTestId("flow-block")).toHaveAttribute("data-state", "blocked");
    await expect(page.getByTestId("flow-block")).toContainText("Needs an answer");
    await expect(page.locator(".flow-block-active")).toHaveCount(0);
    await shoot(page, "31-permission");
  } finally {
    await stop(request, run.id);
  }
});

for (const kind of ["gate", "objections"] as const) {
  test(`7: long ${kind} scrolls inside a phone decision with visible actions`, async ({
    page,
    request,
  }) => {
    const prompt = Array.from(
      { length: 30 },
      (_, i) =>
        `Check ${i + 1}: confirm that all release requirements and deployment details are ready.`,
    ).join("\n");
    const { run } = await start(request, {
      ...graph(),
      blocks: [{ ...gate("Gate A"), prompt }],
      edges: [],
    });
    if (kind === "objections") {
      const current = await view(request, run.id);
      await page.route(`**/api/flow-runs/${run.id}`, (r) =>
        r.fulfill({
          json: {
            ...current,
            run: {
              ...current.run,
              status: "blocked",
              state: {
                ...current.run.state,
                waiting: null,
                blocked: {
                  blockId: "Gate A",
                  taskId: null,
                  reason: "Review objections",
                  kind: "debate",
                  since: Date.now(),
                  objections: [prompt],
                },
              },
            },
          },
        }),
      );
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, `/flow-runs/${run.id}`);
    const action = page.getByRole("button", {
      name: kind === "gate" ? "Approve" : "Skip",
      exact: true,
    });
    await expect(action).toBeInViewport();
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeInViewport();
    const details = page.getByRole("region", { name: "Decision details" });
    expect(await details.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
    await details.focus();
    await page.keyboard.press("End");
    await expect(action).toBeInViewport();
    await shoot(page, `32-long-${kind}`);
    await stop(request, run.id);
  });
}

test("8: replay marks only the recorded port when two command edges share a target", async ({
  page,
  request,
}) => {
  const value: FlowGraph = {
    blocks: [
      {
        id: "Command",
        name: "Command",
        type: "command",
        command: "bun --version",
        timeoutMs: 10000,
        position: { x: 0, y: 0 },
      },
      gate("End", 340),
    ],
    edges: [
      { id: "failed-edge", from: "Command", to: "End", label: "failed" },
      { id: "ok-edge", from: "Command", to: "End", label: "ok" },
    ],
    startBlockId: "Command",
    maxSteps: 20,
  };
  const { run } = await start(request, value);
  await expect.poll(async () => (await view(request, run.id)).run.status).toBe("waiting");
  const waiting = await view(request, run.id);
  await core(request).call("POST", `/api/flow-runs/${run.id}/approve`, {
    expectedRevision: waiting.run.revision,
  });
  await open(page, `/flow-runs/${run.id}`);
  await expect(page.getByRole("slider", { name: "Replay time" })).toBeVisible();
  await expect(page.locator(".flow-edge-traversed")).toHaveCount(1);
  await expect(page.locator("#ok-edge")).toHaveClass(/flow-edge-traversed/);
  await expect(page.locator("#failed-edge")).not.toHaveClass(/flow-edge-traversed/);
});

test("9: one drag with a pause creates one undo step", async ({ page, request }) => {
  const flow = await create(request);
  await open(page, `/flows/${flow.id}`);
  const node = page.locator('.react-flow__node[data-id="Gate A"]');
  await expect(node).toBeVisible();
  await page.waitForTimeout(450);
  const position = () => node.evaluate((e) => (e as HTMLElement).style.transform);
  const before = await position();
  const box = await node.boundingBox();
  if (!box) throw new Error("Missing node");
  await page.mouse.move(box.x + 70, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + 60, { steps: 10 });
  await page.waitForTimeout(550);
  await expect(node).toBeVisible();
  await page.mouse.move(box.x + 240, box.y + 90, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(450);
  const after = await position();
  expect(after).not.toBe(before);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(position).toBe(before);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect.poll(position).toBe(after);
});

test("10: stopped active entries stay stopped when replay fails", async ({ page, request }) => {
  const { run } = await start(request, {
    blocks: [
      {
        id: "Work",
        name: "Work",
        type: "agent",
        agentId: agent.id,
        instructions: "delay: 30000",
        access: "write",
        position: { x: 0, y: 0 },
      },
    ],
    edges: [],
    startBlockId: "Work",
    maxSteps: 20,
  });
  await stop(request, run.id);
  await page.route(`**/api/flow-runs/${run.id}/replay?**`, (r) =>
    r.fulfill({ status: 502, json: { error: "Replay unavailable" } }),
  );
  await open(page, `/flow-runs/${run.id}`);
  await expect(page.getByRole("button", { name: "Load replay again" })).toBeVisible();
  await expect(page.getByTestId("flow-block")).toHaveAttribute("data-state", "stopped");
  await expect(page.locator(".flow-block-active")).toHaveCount(0);
  await shoot(page, "33-stopped-replay-failure");
});

test("11: a final badge is explicitly labelled while replaying the past", async ({
  page,
  request,
}) => {
  const { run } = await start(request);
  await stop(request, run.id);
  await open(page, `/flow-runs/${run.id}`);
  const slider = page.getByRole("slider", { name: "Replay time" });
  await expect(slider).toBeVisible();
  await slider.focus();
  await page.keyboard.press("Home");
  await expect(page.locator("header")).toContainText("Final result");
  await shoot(page, "34-replay-past");
});

test("12: keyboard refusal preserves the action, success moves focus to the next decision or heading", async ({
  page,
  request,
}) => {
  const { run } = await start(request);
  await page.route(`**/api/flow-runs/${run.id}/approve`, (r) =>
    r.fulfill({ status: 409, json: { error: "The run is not waiting at a gate." } }),
  );
  await open(page, `/flow-runs/${run.id}`);
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toBeEnabled();
  await approve.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("The run is not waiting at a gate.");
  await expect(approve).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeFocused();
  await page.unroute(`**/api/flow-runs/${run.id}/approve`);
  await approve.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Approve Gate B only.", { exact: true })).toBeVisible();
  await expect(approve).toBeFocused();
  await expect(approve).toBeEnabled();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
});

test("13: the save-and-reload helper waits for the PATCH and a clean editor", async ({
  page,
  request,
}) => {
  const flow = await create(request);
  await open(page, `/flows/${flow.id}`);
  const name = `Persisted ${flow.id}`;
  await page.getByRole("textbox", { name: "Flow name" }).fill(name);
  let release: () => void = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  let requests = 0;
  await page.route(`**/api/flows/${flow.id}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    requests++;
    await held;
    await route.continue();
  });
  let settled = false;
  const saved = saveFlow(page).then(() => {
    settled = true;
  });
  try {
    await expect.poll(() => requests).toBe(1);
    await page.waitForTimeout(400);
    expect(settled).toBe(false);
    expect(
      (await core(request).call<Flow[]>("GET", "/api/flows")).find((f) => f.id === flow.id)?.name,
    ).toBe(flow.name);
  } finally {
    release();
    await saved;
  }
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Flow name" })).toHaveValue(name);
});

test("3: a delayed remote edit refuses Save, preserves the draft and shows the current flow", async ({
  page,
  request,
}) => {
  const flow = await create(request);
  await page.routeWebSocket(/\/ws$/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (frame.t === "ready" || frame.t === "error") socket.send(message);
    });
  });
  await open(page, `/flows/${flow.id}`);
  const draft = `Local ${flow.id}`;
  await page.getByRole("textbox", { name: "Flow name" }).fill(draft);
  const remote = {
    ...flow.graph,
    blocks: [{ ...gate("Remote approval"), prompt: "Critical remote prompt" }],
    edges: [],
    startBlockId: "Remote approval",
  };
  await core(request).call("PATCH", `/api/flows/${flow.id}`, {
    expectedRevision: flow.revision,
    name: "Remote revision",
    graph: remote,
  });
  await page.getByRole("button", { name: "Save flow", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("This changed since you opened it.");
  await expect(page.getByRole("textbox", { name: "Flow name" })).toHaveValue(draft);
  await page.getByText("Review current flow", { exact: true }).click();
  await expect(page.getByText("Remote revision", { exact: true })).toBeVisible();
  await expect(page.getByText("Critical remote prompt", { exact: true })).toBeVisible();
  expect(
    (await core(request).call<Flow[]>("GET", "/api/flows")).find((f) => f.id === flow.id)?.graph,
  ).toEqual(remote);
  await shoot(page, "35-save-conflict");
});

for (const action of ["approve", "pick"] as const) {
  test(`1: stale ${action} refreshes the decision without acting on the unseen one`, async ({
    page,
    request,
  }) => {
    const value = graph();
    if (action === "pick") {
      value.blocks = value.blocks.map((block) => ({
        id: block.id,
        name: block.name,
        position: block.position,
        type: "condition",
        when: { field: "outcome", op: "==", value: "ok" },
      }));
      value.edges = value.edges.map((edge) => ({ ...edge, label: "yes" }));
      value.blocks.push(gate("End", 680));
      value.edges.push({ id: "b-end", from: "Gate B", to: "End", label: "yes" });
    }
    const { run } = await start(request, value);
    const shown = await view(request, run.id);
    await page.routeWebSocket(/\/ws$/, (socket) => {
      const server = socket.connectToServer();
      server.onMessage((message) => {
        const frame = JSON.parse(String(message));
        if (frame.t === "ready" || frame.t === "error") socket.send(message);
      });
    });
    let freeze = true;
    await page.route(`**/api/flow-runs/${run.id}`, (route) =>
      freeze ? route.fulfill({ json: shown }) : route.continue(),
    );
    await open(page, `/flow-runs/${run.id}`);
    const button = page.getByRole("button", {
      name: action === "approve" ? "Approve" : "yes",
      exact: true,
    });
    await expect(button).toBeEnabled();
    await core(request).call("POST", `/api/flow-runs/${run.id}/${action}`, {
      expectedRevision: shown.run.revision,
      ...(action === "pick" && { branch: "yes" }),
    });
    const before = await view(request, run.id);
    expect(before.run.state.waiting?.blockId).toBe("Gate B");
    freeze = false;
    await button.click();
    await expect(page.getByRole("alert")).toContainText(
      "This changed since you opened it. Reload to see the latest.",
    );
    expect(await view(request, run.id)).toEqual(before);
    if (action === "approve")
      await expect(page.getByText("Approve Gate B only.", { exact: true })).toBeVisible();
    await expect(page.locator('[data-block-id="Gate B"]')).toHaveAttribute("data-state", "blocked");
    await stop(request, run.id);
  });
}

test("12: Retry, Skip and branch Pick refusals keep their own keyboard focus", async ({
  page,
  request,
}) => {
  const failed = await start(request, {
    blocks: [
      {
        id: "Work",
        name: "Work",
        type: "agent",
        agentId: agent.id,
        instructions: "fail: Retry regression",
        access: "write",
        position: { x: 0, y: 0 },
      },
    ],
    edges: [],
    startBlockId: "Work",
    maxSteps: 20,
  });
  await expect.poll(async () => (await view(request, failed.run.id)).run.status).toBe("blocked");
  await open(page, `/flow-runs/${failed.run.id}`);
  for (const action of ["retry", "skip"] as const) {
    await page.route(`**/api/flow-runs/${failed.run.id}/${action}`, (route) =>
      route.fulfill({ status: 409, json: { error: `${action} refused` } }),
    );
    const button = page.getByRole("button", {
      name: action === "retry" ? "Retry" : "Skip",
      exact: true,
    });
    await expect(button).toBeEnabled();
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert")).toContainText(`${action} refused`);
    await expect(button).toBeFocused();
  }
  await stop(request, failed.run.id);
  const condition: FlowGraph = {
    blocks: [
      {
        id: "Choice",
        name: "Choice",
        type: "condition",
        when: { field: "outcome", op: "==", value: "ok" },
        position: { x: 0, y: 0 },
      },
      gate("End", 340),
    ],
    edges: [{ id: "yes", from: "Choice", to: "End", label: "yes" }],
    startBlockId: "Choice",
    maxSteps: 20,
  };
  const { run } = await start(request, condition);
  await page.route(`**/api/flow-runs/${run.id}/pick`, (route) =>
    route.fulfill({ status: 409, json: { error: "Pick refused" } }),
  );
  await open(page, `/flow-runs/${run.id}`);
  const pick = page.getByRole("button", { name: "yes", exact: true });
  await expect(pick).toBeEnabled();
  await pick.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("Pick refused");
  await expect(pick).toBeFocused();
  await stop(request, run.id);
});

test("12: a pointer action that did not take browser focus still owns its refusal", async ({
  page,
  request,
}) => {
  const { run } = await start(request);
  await page.route(`**/api/flow-runs/${run.id}/approve`, (route) =>
    route.fulfill({ status: 409, json: { error: "Approval refused" } }),
  );
  await open(page, `/flow-runs/${run.id}`);
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toBeEnabled();
  // Safari does not normally focus a button on pointer-down. Reproduce that here.
  await approve.evaluate((button) =>
    button.addEventListener("mousedown", (event) => event.preventDefault(), { once: true }),
  );
  await approve.click();
  await expect(page.getByRole("alert")).toContainText("Approval refused");
  await expect(approve).toBeFocused();
  await stop(request, run.id);
});

test("shared guard: Run excludes same-turn submits and holds dismissal through a refusal", async ({
  page,
  request,
}) => {
  const flow = await create(request);
  await open(page, `/flows/${flow.id}`);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const goal = dialog.getByRole("textbox", { name: "Goal", exact: true });
  await goal.fill("Guarded run");
  await dialog.getByLabel("Project", { exact: true }).selectOption(project.id);
  const held = Promise.withResolvers<void>();
  let requests = 0;
  await page.route(`**/api/flows/${flow.id}/run`, async (route) => {
    requests++;
    await held.promise;
    await route.fulfill({ status: 409, json: { error: "Run refused for this test." } });
  });
  try {
    await dialog.locator("form").evaluate((form) => {
      // Both handlers see the same rendered state; only a synchronous guard can exclude one.
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await expect(dialog.getByRole("button", { name: "Starting…" })).toBeDisabled();
    await expect.poll(() => requests).toBe(1);
    await page.keyboard.press("Escape");
    await page.mouse.click(10, 10);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled();
    await page.waitForTimeout(200);
    expect(requests).toBe(1);
  } finally {
    held.resolve();
  }
  await expect(dialog.getByRole("alert")).toContainText("Run refused for this test.");
  await expect(goal).toHaveValue("Guarded run");
  await page.unroute(`**/api/flows/${flow.id}/run`);
  await dialog.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page).toHaveURL(/\/flow-runs\/[^/]+$/);
  const runId = new URL(page.url()).pathname.split("/").at(-1);
  if (!runId) throw new Error("No run was opened");
  await stop(request, runId);
});

for (const action of ["approve", "pick", "retry", "skip", "stop"] as const) {
  test(`shared guard: ${action} excludes competing actions through refusal recovery`, async ({
    page,
    request,
  }) => {
    const value = graph();
    if (action === "pick") {
      value.blocks[0] = {
        ...gate("Gate A"),
        type: "condition",
        when: { field: "outcome", op: "==", value: "ok" },
      };
      value.edges = value.edges.map((edge) => ({ ...edge, label: "yes" }));
    } else if (action === "retry" || action === "skip") {
      value.blocks[0] = {
        ...gate("Gate A"),
        type: "agent",
        agentId: agent.id,
        access: "write",
        instructions: "fail: Guard regression",
      };
    }
    const { run } = await start(request, value);
    await open(page, `/flow-runs/${run.id}`);
    const label = { approve: "Approve", pick: "yes", retry: "Retry", skip: "Skip", stop: "Stop" }[
      action
    ];
    const button = page.getByRole("button", { name: label, exact: true });
    await expect(button).toBeEnabled();
    const before = await view(request, run.id);
    const held = Promise.withResolvers<void>();
    const calls: string[] = [];
    const path = `**/api/flow-runs/${run.id}/*`;
    await page.route(path, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      calls.push(new URL(route.request().url()).pathname);
      await held.promise;
      await route.fulfill({ status: 409, json: { error: "Decision refused for this test." } });
    });
    if (action !== "stop") {
      await button.dispatchEvent("click", { detail: 2 });
      expect(calls).toHaveLength(0);
    }
    try {
      await button.evaluate((button: HTMLButtonElement) => {
        button.click();
        // React has not painted disabled controls; every competing action must share the lock.
        for (const other of document.querySelectorAll<HTMLButtonElement>("button[data-focus-row]"))
          other.click();
      });
      await expect.poll(() => calls.length).toBe(1);
      await expect(
        page.locator(`button[data-focus-row="${action === "pick" ? "pick-yes" : action}"]`),
      ).toHaveAttribute("aria-disabled", "true");
      await page.waitForTimeout(200);
      expect(calls).toEqual([`/api/flow-runs/${run.id}/${action}`]);
    } finally {
      held.resolve();
    }
    await expect(page.getByRole("alert")).toContainText("Decision refused for this test.");
    await expect(button).toBeFocused();
    await expect(button).toBeEnabled();
    expect(await view(request, run.id)).toEqual(before);
    // Failure releases the shared lock so the same decision can be tried deliberately again.
    await button.click();
    await expect.poll(() => calls.length).toBe(2);
    await expect(button).toBeEnabled();
    await page.unroute(path);
    await stop(request, run.id);
  });
}
