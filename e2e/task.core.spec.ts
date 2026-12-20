import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { bunLine as testCommand } from "../src/core/platform/test-command";
import type { Agent, Project, State, Task } from "../src/shared/contracts";
import { shoot } from "./crew";
import { openApp, tempDir, token } from "./support";

/**
 * The task page against the real core and the scripted fake engine (VATAHA_FAKE_ENGINE=1,
 * set in playwright.config.ts). Each line of a prompt is a step of the engine's script; see
 * src/core/engines/fake/agent.ts. This group has its own core (project "core-task"), so its
 * live frames reach no other spec's pages. Names carry a suffix per run: projects and agents
 * keep their names unique, and `--repeat-each` runs the file again on the same core.
 */

test.describe.configure({ mode: "serial" });

const chat = (page: Page) => page.getByRole("region", { name: "Conversation" });
const header = (page: Page) => page.locator("header").first();
const userBubble = (page: Page, text: string) =>
  chat(page).locator("[data-item-kind=user_message]").filter({ hasText: text });
// Firefox's Playwright role query crashes in bulk DOM reads after a Session handoff.
// Use the same labelled region directly for bulk reads; interaction assertions use roles.
/** Every user bubble's text, in order, without the screen-reader prefix. */
const bubbleTexts = (page: Page) =>
  page
    .locator('section[aria-label="Conversation"] [data-item-kind=user_message]')
    .evaluateAll((els) =>
      els.map((el) => (el.textContent ?? "").replace(/^You said: /, "").trim()),
    );
const blockKinds = (page: Page) =>
  page
    .locator('section[aria-label="Conversation"] [data-block]')
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-block")));
const agentText = (page: Page, text: string) =>
  chat(page).locator("[data-item-kind=agent_message]").filter({ hasText: text });

let plain: Project;
let checked: Project;
let slow: Project;
let agent: Agent;

async function api<T>(
  request: APIRequestContext,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  if (method === "DELETE" && path.startsWith("/api/agents/")) {
    const agentId = path.split("/").at(-1);
    const current = (await api<Agent[]>(request, "GET", "/api/agents")).find(
      (entry) => entry.id === agentId,
    );
    body = { expectedRevision: current?.revision ?? 0 };
  }
  const response = await request.fetch(path, {
    method,
    headers: { Authorization: `Bearer ${token()}` },
    data: body,
  });
  if (!response.ok())
    throw new Error(`${method} ${path}: ${response.status()} ${await response.text()}`);
  const text = await response.text();
  return (text ? JSON.parse(text) : null) as T;
}

function gitRepo(): string {
  const dir = tempDir("repo-");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.ts"), "export const v = 1;\n");
  git("add", ".");
  git("-c", "user.email=e2e@example.com", "-c", "user.name=e2e", "commit", "-qm", "init");
  return dir;
}

const newTask = (request: APIRequestContext, project: Project, prompt: string, title: string) =>
  api<Task>(request, "POST", "/api/tasks", {
    projectId: project.id,
    agentId: agent.id,
    prompt,
    title,
  });

async function waitForStatus(request: APIRequestContext, taskId: string, status: Task["status"]) {
  await expect
    .poll(
      async () =>
        (await api<Task[]>(request, "GET", "/api/tasks")).find((t) => t.id === taskId)?.status,
      { timeout: 30_000 },
    )
    .toBe(status);
}

/** Unique per run of this file. */
const RUN = Date.now().toString(36).slice(-5);
const bunExecutable = execFileSync("bun", ["-p", "process.execPath"], { encoding: "utf8" }).trim();
const bunLine = (script: string) => testCommand(script, bunExecutable);

test.beforeAll(async ({ request }) => {
  const flag = join(tempDir("flag-"), "ran");
  const checkScript = `${flag}.ts`;
  writeFileSync(
    checkScript,
    `if (!(await Bun.file(${JSON.stringify(flag)}).exists())) { await Bun.write(${JSON.stringify(flag)}, "done"); console.log("1 fail: pages"); process.exit(1); }`,
  );
  plain = await api<Project>(request, "POST", "/api/projects", {
    path: gitRepo(),
    name: `Live plain ${RUN}`,
  });
  checked = await api<Project>(request, "POST", "/api/projects", {
    path: gitRepo(),
    name: `Live checked ${RUN}`,
    // Fails the first time, passes after: one fix round.
    checkCommand: `"${bunExecutable}" "${checkScript}"`,
  });
  // A setup command widens the window in which the task is starting.
  slow = await api<Project>(request, "POST", "/api/projects", {
    path: gitRepo(),
    name: `Live slow setup ${RUN}`,
    setupCommand: bunLine("await Bun.sleep(2000)"),
  });
  agent = await api<Agent>(request, "POST", "/api/agents", {
    name: `Faye ${RUN}`,
    engineId: "fake",
    autonomy: "ask",
    model: "fake-large",
    engineMode: "default",
  });
});

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("a turn streams to Review and opens the changes", async ({ page, request }) => {
  const task = await newTask(
    request,
    plain,
    [
      "think: Looking at a.ts first",
      "tool: Read a.ts",
      "reply: Halfway there.",
      "delay: 2000",
      "reply: All set, the change is in.",
    ].join("\n"),
    "Stream a turn",
  );
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await expect(page.getByTestId("first-prompt")).toContainText(
    `Start sends this to ${agent.name}.`,
  );
  await header(page).getByRole("button", { name: "Start", exact: true }).click();
  // The first reply shows while the turn still runs.
  await expect(agentText(page, "Halfway there.")).toBeVisible({ timeout: 20_000 });
  await expect(header(page).getByText("Working")).toBeVisible();
  await expect(page.getByTestId("live-line")).toBeVisible();
  await expect(agentText(page, "All set, the change is in.")).toBeVisible({ timeout: 20_000 });
  await expect(header(page).getByText("Review")).toBeVisible();
  await expect(
    chat(page).getByRole("button", { name: /Thought for .* · read 1 file/ }),
  ).toBeVisible();
  await expect(
    page.getByTestId("inspector").getByRole("tab", { name: "Changes", selected: true }),
  ).toBeVisible();
  await expect(page.getByTestId("announcer")).toContainText(/Ready for review|The agent says/);
});

test("a slow items request loses nothing that arrived while it loaded", async ({
  page,
  request,
}) => {
  // A slow network: every items page is answered 800 ms after the core read it.
  await page.route("**/api/tasks/*/items*", async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 800));
    await route.fulfill({ response });
  });
  const steps: string[] = [];
  for (let i = 1; i <= 30; i++) steps.push(`notice: n${i}`, "delay: 100");
  steps.push("delay: 20000", "reply: Finished.");
  const task = await newTask(request, plain, steps.join("\n"), "Slow items request");
  await api(request, "POST", `/api/tasks/${task.id}/start`);
  await waitForStatus(request, task.id, "working");
  await openApp(page, `/tasks/${task.id}`, { sample: false });

  const held = async () =>
    (
      await api<{ items: { kind: string }[] }>(request, "GET", `/api/tasks/${task.id}/items`)
    ).items.filter((item) => item.kind === "notice").length;
  await expect.poll(held, { timeout: 15_000 }).toBe(30);
  await expect(chat(page).locator("[data-block=notice]")).toHaveCount(30, { timeout: 10_000 });
  await api(request, "POST", `/api/tasks/${task.id}/stop`);
});

test("a permission is answered in place", async ({ page, request }) => {
  const task = await newTask(
    request,
    plain,
    "permission: Edit notes.txt\nreply: Done after asking",
    "Ask first",
  );
  await api(request, "POST", `/api/tasks/${task.id}/start`);
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  const card = page.getByTestId("request-card");
  await expect(card).toContainText("Edit notes.txt", { timeout: 20_000 });
  await expect(header(page).getByText("Needs an answer")).toBeVisible();
  await page.keyboard.press("1");
  await expect(card).toHaveCount(0);
  await expect(agentText(page, "Done after asking")).toBeVisible();
  await expect(header(page).getByText("Review")).toBeVisible();
});

test("a question is answered from the composer", async ({ page, request }) => {
  const task = await newTask(
    request,
    plain,
    'mcp:ask_user {"question":"Which colour should the button be?","options":["Red","Blue"]}',
    "Ask a question",
  );
  await api(request, "POST", `/api/tasks/${task.id}/start`);
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await expect(page.getByTestId("request-card")).toContainText(
    "Which colour should the button be?",
    {
      timeout: 20_000,
    },
  );
  const box = page.getByPlaceholder("Answer the question above");
  await box.fill("Green, to match the logo");
  await box.press("Enter");
  await expect(page.getByTestId("request-card")).toHaveCount(0);
  await expect(agentText(page, "The user answered: Green, to match the logo")).toBeVisible({
    timeout: 20_000,
  });
});

test("a message sent during a turn is queued, then goes out", async ({ page, request }) => {
  const task = await newTask(
    request,
    plain,
    "delay: 2500\nreply: First turn done",
    "Queue a message",
  );
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await header(page).getByRole("button", { name: "Start", exact: true }).click();
  await expect(header(page).getByText("Working")).toBeVisible();
  // The core takes messages once the first prompt reached the agent.
  await expect(userBubble(page, "delay:")).toBeVisible();
  const box = page.getByPlaceholder("Queue a message for when this turn ends");
  await box.fill("reply: Second turn done");
  await box.press("Enter");
  const bubble = userBubble(page, "reply: Second turn done");
  await expect(bubble.getByText("Queued")).toBeVisible();
  await expect(agentText(page, "Second turn done")).toBeVisible({ timeout: 20_000 });
  await expect(bubble.getByText("Queued")).toHaveCount(0);
  await expect(agentText(page, "First turn done")).toBeVisible();
});

test("a message composed while starting is saved until explicitly sent", async ({
  page,
  request,
}) => {
  const task = await newTask(
    request,
    slow,
    "reply: First turn\ndelay: 1500\nreply: end",
    "Save while starting",
  );
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await header(page).getByRole("button", { name: "Start", exact: true }).click();
  await expect(header(page).getByText("Working")).toBeVisible();
  const box = page.getByRole("combobox", { name: "Message", exact: true });
  await box.fill("reply: typed while starting");
  await box.press("Enter");
  await expect(page.getByTestId("saved-message")).toContainText("typed while starting");
  await expect(box).toHaveValue("");
  await expect(agentText(page, "First turn")).toBeVisible({ timeout: 20_000 });
  await expect(userBubble(page, "reply: typed while starting")).toHaveCount(0);
  await page.getByRole("button", { name: "Send saved message now" }).click();
  await expect(agentText(page, "typed while starting")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("saved-message")).toHaveCount(0);
});

test("a task whose agent was deleted chooses another one", async ({ page, request }) => {
  const gone = await api<Agent>(request, "POST", "/api/agents", {
    name: `Gus ${RUN}`,
    engineId: "fake",
    autonomy: "ask",
    model: "fake-large",
    engineMode: "default",
  });
  const task = await api<Task>(request, "POST", "/api/tasks", {
    projectId: plain.id,
    agentId: gone.id,
    prompt: "reply: First answer.",
    title: "Agent deleted",
  });
  await api(request, "POST", `/api/tasks/${task.id}/start`);
  await waitForStatus(request, task.id, "review");
  await api(request, "DELETE", `/api/agents/${gone.id}`, { expectedRevision: gone.revision });

  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await page.getByRole("button", { name: "Agent", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(`^${agent.name}`) }).click();
  await expect
    .poll(
      async () =>
        (await api<Task[]>(request, "GET", "/api/tasks")).find((t) => t.id === task.id)?.agentId,
    )
    .toBe(agent.id);
  await expect(page.getByRole("button", { name: "Agent", exact: true })).toHaveCount(0);
});

test("a new agent takes over in a fresh session; the chat keeps the old one", async ({
  page,
  request,
}) => {
  const hal = await api<Agent>(request, "POST", "/api/agents", {
    name: `Hal ${RUN}`,
    engineId: "fake",
    autonomy: "ask",
    model: "fake-small",
    engineMode: "default",
  });
  const task = await api<Task>(request, "POST", "/api/tasks", {
    projectId: plain.id,
    agentId: hal.id,
    prompt: "reply: Old agent answer.",
    title: "Taken over",
  });
  await api(request, "POST", `/api/tasks/${task.id}/start`);
  await waitForStatus(request, task.id, "review");
  await api(request, "DELETE", `/api/agents/${hal.id}`, { expectedRevision: hal.revision });

  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await expect(agentText(page, "Old agent answer.")).toHaveCount(1);
  await page.getByRole("button", { name: "Agent", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(`^${agent.name}`) }).click();
  const box = page.getByRole("combobox", { name: "Message" });
  await box.fill("echo-session");
  await box.press("Enter");

  // The new session runs Faye's model.
  await expect(agentText(page, '"fake-large"')).toBeVisible({ timeout: 20_000 });
  // Each message the user wrote shows once; one line says what else went to Faye.
  expect(await bubbleTexts(page)).toEqual(["reply: Old agent answer.", "echo-session"]);
  await expect(
    chat(page).getByText(
      `Sent to ${agent.name} with the task's prompt; ${agent.name} was told another agent worked here before.`,
      { exact: true },
    ),
  ).toHaveCount(1);
  // The handover record follows the message accepted by the new session.
  expect((await blockKinds(page)).slice(0, 4)).toEqual(["user", "text", "user", "notice"]);
});

test("messages held by the old agent go to the new one with the next message", async ({
  page,
  request,
}) => {
  const ivy = await api<Agent>(request, "POST", "/api/agents", {
    name: `Ivy ${RUN}`,
    engineId: "fake",
    autonomy: "ask",
    model: "fake-small",
    engineMode: "default",
  });
  const task = await api<Task>(request, "POST", "/api/tasks", {
    projectId: plain.id,
    agentId: ivy.id,
    prompt: "delay: 4000",
    title: "Held across agents",
  });
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await header(page).getByRole("button", { name: "Start", exact: true }).click();
  await expect(userBubble(page, "delay: 4000")).toBeVisible();
  const queued = page.getByPlaceholder("Queue a message for when this turn ends");
  await queued.fill("reply: Held one.");
  await queued.press("Enter");
  await expect(chat(page).getByText("Queued", { exact: true })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Period");
  await expect(chat(page).getByText("Held", { exact: true })).toBeVisible({ timeout: 20_000 });
  await waitForStatus(request, task.id, "review");

  await api(request, "DELETE", `/api/agents/${ivy.id}`);
  await page.getByRole("button", { name: "Agent", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(`^${agent.name}`) }).click();
  await expect(page.getByRole("button", { name: "Agent", exact: true })).toHaveCount(0);
  const box = page.getByPlaceholder("Message the agent");
  await box.fill("reply: Fresh one.");
  await box.press("Enter");

  // The first prompt carried the new message, then the held one: the replies say so.
  await expect(agentText(page, "Held one.")).toBeVisible({ timeout: 20_000 });
  // Each message shows once: the held one where it was written, now unmarked.
  expect(await bubbleTexts(page)).toEqual(["delay: 4000", "reply: Held one.", "reply: Fresh one."]);
  await expect(
    chat(page).getByText(
      `Sent to ${agent.name} with the task's prompt and 1 earlier message; ${agent.name} was told another agent worked here before.`,
      { exact: true },
    ),
  ).toHaveCount(1);
  const replies = await page
    .locator('section[aria-label="Conversation"] [data-item-kind=agent_message]')
    .allInnerTexts();
  expect(replies.map((text) => text.trim())).toEqual(["Fresh one.", "Held one."]);
  await expect(chat(page).getByText("Held", { exact: true })).toHaveCount(0);
  await expect(chat(page).getByText("Queued", { exact: true })).toHaveCount(0);
});

test("the first prompt shows at once while the task starts", async ({ page, request }) => {
  const task = await newTask(request, slow, "reply: Started.", "Prompt while starting");
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await header(page).getByRole("button", { name: "Start", exact: true }).click();
  const prompt = userBubble(page, "reply: Started.");
  const waiting = chat(page).getByText("Waiting for the task to start");
  // Setup takes 2 s: the prompt shows, marked, before the turn begins.
  await expect(prompt.filter({ hasText: "Waiting for the task to start" })).toBeVisible({
    timeout: 1_500,
  });
  await expect(agentText(page, "Started.")).toBeVisible({ timeout: 20_000 });
  await expect(waiting).toHaveCount(0);
  await expect(prompt).toHaveCount(1);
});

test("Stop holds the queue; the next message sends it first", async ({ page, request }) => {
  const task = await newTask(request, plain, "delay: 30000\nreply: never", "Stop and go on");
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await header(page).getByRole("button", { name: "Start", exact: true }).click();
  await expect(header(page).getByText("Working")).toBeVisible();
  // The core takes messages once the first prompt reached the agent.
  await expect(userBubble(page, "delay:")).toBeVisible();
  const box = page.getByPlaceholder("Queue a message for when this turn ends");
  await box.fill("reply: Held one");
  await box.press("Enter");
  await expect(chat(page).getByText("Queued")).toBeVisible();

  await page.keyboard.press("ControlOrMeta+Period");
  await expect(header(page).getByText("Review")).toBeVisible({ timeout: 20_000 });
  await expect(chat(page).getByText("Held", { exact: true })).toBeVisible();
  await expect(
    page.getByText("1 held message goes out first with your next message."),
  ).toBeVisible();

  const next = page.getByPlaceholder("Message the agent");
  await next.fill("reply: After the stop");
  await next.press("Enter");
  await expect(agentText(page, "Held one")).toBeVisible({ timeout: 20_000 });
  await expect(agentText(page, "After the stop")).toBeVisible({ timeout: 20_000 });
  await expect(chat(page).getByText("Held", { exact: true })).toHaveCount(0);
});

test("a failed turn says what to do; Continue picks it up", async ({ page, request }) => {
  const task = await newTask(request, plain, "fail: the model is offline", "Fail then continue");
  await api(request, "POST", `/api/tasks/${task.id}/start`);
  await waitForStatus(request, task.id, "needs_you");
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await expect(chat(page).getByText(/The turn failed: .*the model is offline/)).toBeVisible();
  await expect(
    chat(page).getByText("Continue to try again, or send a message that changes the approach."),
  ).toBeVisible();
  await header(page).getByRole("button", { name: "Continue", exact: true }).click();
  await expect(chat(page).getByText("You asked the agent to continue")).toBeVisible({
    timeout: 20_000,
  });
  await expect(header(page).getByText("Review")).toBeVisible({ timeout: 20_000 });
});

test("a check that fails, then passes after the fix round", async ({ page, request }) => {
  const task = await newTask(request, checked, "reply: Implemented", "Check twice");
  await api(request, "POST", `/api/tasks/${task.id}/start`);
  await waitForStatus(request, task.id, "review");
  await openApp(page, `/tasks/${task.id}`, { sample: false });
  await expect(chat(page).getByText(/Check failed \(exit 1\)/)).toBeVisible();
  await expect(chat(page).getByText(/Check passed/)).toBeVisible();
  const inspector = page.getByTestId("inspector");
  await inspector.getByRole("tab", { name: "Checks" }).click();
  await expect(inspector.getByText("Checks passed after 1 fix round")).toBeVisible();
  await expect(inspector.getByText("Run 1")).toBeVisible();
  await expect(inspector.getByText("Run 2")).toBeVisible();
  await expect(inspector.getByText("1 fail: pages").first()).toBeVisible();
});

test("a 2,000-item chat scrolls through all history", async ({ page, request }) => {
  const cpuRate = Number(process.env.VATAHA_E2E_CPU_RATE ?? 1);
  if (!Number.isFinite(cpuRate) || cpuRate < 1) throw new Error("Use a CPU rate of at least 1.");
  if (cpuRate !== 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpuRate });
  }
  const lines: string[] = [];
  for (let i = 0; i < 1000; i++)
    lines.push(`tool: Read src/module-${i}.ts`, `reply: Module ${i} is tidy now.`);
  const task = await newTask(request, plain, lines.join("\n"), "Long chat");
  await api(request, "POST", `/api/tasks/${task.id}/start`);
  await waitForStatus(request, task.id, "review");

  await openApp(page, `/tasks/${task.id}`, { sample: false });
  const log = chat(page);
  await expect(agentText(page, "Module 999 is tidy now.")).toBeVisible();
  await log.hover();
  const measuresLongFrames = await page.evaluate(() =>
    PerformanceObserver.supportedEntryTypes.includes("long-animation-frame"),
  );
  if (!measuresLongFrames) {
    // Firefox/WebKit do not report this entry type. Keep the full scrolling regression,
    // but never present an empty, unsupported measurement as a performance pass.
    test.info().annotations.push({
      type: "performance",
      description: "Long Animation Frames API unavailable; scrolling coverage only.",
    });
  }
  // Playwright's role/text queries scan the transcript on the renderer thread. Keep
  // them outside the measured scroll phases so the harness cannot cause a long frame.
  const scrolling = await log.evaluateHandle((element) => {
    const frames: number[] = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) frames.push(entry.duration);
    });
    // Cross a rendered frame before starting, and drain the final scroll frame before
    // disconnecting: an assertion must neither contaminate nor truncate a measurement.
    const frameBoundary = () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    return {
      firstReplyLoaded: () =>
        element.querySelector("[data-item-kind=agent_message]")?.textContent ===
        "Module 0 is tidy now.",
      start: async () => {
        await frameBoundary();
        performance.mark("chat-scroll-start");
        if (PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")) {
          observer.observe({ type: "long-animation-frame" });
        }
      },
      stop: async () => {
        await frameBoundary();
        for (const entry of observer.takeRecords()) frames.push(entry.duration);
        observer.disconnect();
        performance.mark("chat-scroll-end");
        return frames;
      },
    };
  });
  await scrolling.evaluate((measurement) => measurement.start());
  for (
    let i = 0;
    i < 120 && !(await scrolling.evaluate((measurement) => measurement.firstReplyLoaded()));
    i++
  ) {
    await page.mouse.wheel(0, -2500);
    await page.waitForTimeout(100);
  }
  await scrolling.evaluate((measurement) => measurement.stop());
  await expect(agentText(page, "Module 0 is tidy now.")).toBeVisible();
  await scrolling.evaluate((measurement) => measurement.start());
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(0, 3000);
    await page.waitForTimeout(30);
  }
  const frames = await scrolling.evaluate((measurement) => measurement.stop());
  await scrolling.dispose();
  await test.info().attach("long-chat-frames", {
    body: JSON.stringify({ cpuRate, measuresLongFrames, frames }),
    contentType: "application/json",
  });
  expect(await page.locator("[data-item-kind=agent_message]").count()).toBeGreaterThanOrEqual(1000);
  if (measuresLongFrames) {
    expect(frames, `long frames (ms): ${frames.map(Math.round).join(", ")}`).toEqual([]);
  }
});

async function openTaskDraft(page: Page, prompt: string) {
  await openApp(page, "/board", { sample: false, theme: "auto" });
  await page
    .getByRole("button", { name: /New task/ })
    .first()
    .click();
  await page.getByLabel("What should the agent do?").fill(prompt);
  await page.locator("#task-project").click();
  await page.getByRole("option", { name: plain.name, exact: true }).click();
  await page.getByLabel("Agent", { exact: true }).click();
  const find = page.getByLabel("Find an agent", { exact: true });
  await find.fill(agent.name);
  await find.press("Enter");
}

test("linked projects start independently and keep both results in view", async ({ page }) => {
  await openTaskDraft(page, `reply: Linked work ${RUN}`);
  await page.locator("summary").filter({ hasText: "Link other projects" }).click();
  await page.getByRole("checkbox", { name: `Link ${slow.name}` }).check();
  await page.getByRole("button", { name: /Start in 2 projects/ }).click();
  const nav = page.getByRole("navigation", { name: "Linked projects" });
  await expect(nav.getByRole("link")).toHaveCount(2);
  await expect(nav.getByRole("link", { name: /Review/ })).toHaveCount(2, { timeout: 30000 });
  const second = nav.getByRole("link", { name: new RegExp(slow.name) });
  await expect(nav.getByRole("link", { name: new RegExp(plain.name) })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await second.click();
  await expect(second).toHaveAttribute("aria-current", "page");
  await expect(agentText(page, `Linked work ${RUN}`)).toBeVisible();
  if (test.info().project.name === "core-task") await shoot(page, "linked-projects");
});

test("CLI transcript sends only the edited text and skips tool output", async ({
  page,
  request,
}) => {
  const prompt = `echo-prompt\nreply: Import ${RUN}`;
  await openTaskDraft(page, prompt);
  const input = page.getByLabel("CLI transcript file");
  const file = (text: string) => ({
    name: "session.jsonl",
    mimeType: "application/jsonl",
    buffer: Buffer.from(text),
  });
  await input.setInputFiles(file("{"));
  await expect(page.getByText(/file contains invalid JSON/)).toBeVisible();
  const transcript = file(
    [
      { type: "session_meta", payload: { id: crypto.randomUUID() } },
      { type: "event_msg", payload: { type: "user_message", message: "Omit this line" } },
      {
        type: "response_item",
        payload: { type: "function_call_output", output: "Private tool result" },
      },
      {
        type: "event_msg",
        payload: { type: "agent_message", message: "Check the pagination contract." },
      },
    ]
      .map((row) => JSON.stringify(row))
      .join("\n"),
  );
  await input.setInputFiles(transcript);
  const preview = page.getByLabel("Codex context");
  await expect(preview).toHaveValue(
    "User: Omit this line\n\nAssistant: Check the pagination contract.",
  );
  await preview.fill("Keep page numbers one-based.");
  if (test.info().project.name === "core-task") await shoot(page, "import-chat", preview);
  await page.getByRole("button", { name: /Start task/ }).click();
  await expect(page.getByRole("dialog", { name: "New task" })).toBeHidden();
  const task = (await api<Task[]>(request, "GET", "/api/tasks")).find((t) => t.prompt === prompt);
  if (!task) throw new Error("Imported task missing");
  await waitForStatus(request, task.id, "review");
  await page.goto(`/tasks/${task.id}`);
  await expect(agentText(page, "Keep page numbers one-based.")).toBeVisible();
  await expect(chat(page)).not.toContainText(/Omit this line|Private tool result/);
  await openTaskDraft(page, "Do not start a duplicate");
  await input.setInputFiles(transcript);
  await expect(preview).toBeVisible();
  await page.getByRole("button", { name: /Start task/ }).click();
  await page.getByRole("button", { name: "Open existing task" }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`));
  await expect(agentText(page, "Keep page numbers one-based.")).toBeVisible();
});

test("quota warning offers agent selection and remembers dismissal", async ({ page, request }) => {
  const task = await newTask(request, plain, "reply: Ready.", "Quota transfer");
  await api(request, "POST", `/api/tasks/${task.id}/start`, {});
  await waitForStatus(request, task.id, "review");
  const state = await api<State>(request, "GET", "/api/state");
  const engine = state.engines.find((e) => e.id === agent.engineId);
  if (!engine) throw new Error("Fake engine missing");
  engine.quota = {
    checkedAt: Date.now(),
    pools: [
      {
        poolId: "default",
        meters: [
          {
            meterId: "weekly",
            label: "Weekly",
            usedPercent: 84,
            resetsAt: new Date(Date.now() + 3600000).toISOString(),
          },
        ],
      },
    ],
  };
  await openApp(page, `/tasks/${task.id}`, { state, theme: "auto" });
  const warning = page.getByText(/84% of Weekly quota used/);
  await expect(warning).toBeVisible();
  if (test.info().project.name === "core-task") await shoot(page, "quota-warning");
  await page.getByRole("button", { name: "Change agent", exact: true }).click();
  await expect(page.getByLabel("Agent for the next run", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Dismiss quota warning" }).click();
  await expect(warning).toBeHidden();
  await page.reload();
  await expect(agentText(page, "Ready.")).toBeVisible();
  await expect(warning).toBeHidden();
});
