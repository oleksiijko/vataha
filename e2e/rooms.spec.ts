import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Flow, RoomWithMembers, Task } from "../src/shared/contracts";
import {
  core,
  crewMessages,
  crewState,
  NOW,
  openCrew,
  openWithDialog,
  room,
  SELF_PAUSE_REASON,
  serveMessages,
  shoot,
} from "./crew";
import { openApp } from "./support";

const messagesRegion = (page: Page) => page.getByRole("region", { name: /^Messages in / });
const composer = (page: Page) => page.getByRole("combobox", { name: /^Message / });

test.describe("rooms, injected states", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the list shows members, the latest line, and why a room is paused", async ({ page }) => {
    const state = crewState();
    await serveMessages(page, crewMessages(state));
    await openCrew(page, "/rooms", { state });

    const list = page.getByRole("list", { name: "Rooms" });
    const live = list.getByRole("link", { name: /API change/ });
    await expect(live).toContainText("Live · 1 working");
    await expect(live).toContainText("@Chen is done and was not woken.");
    await expect(live).toContainText("Members: Ada, Bohdan, Chen");
    const paused = list.getByRole("link", { name: /Release prep/ });
    await expect(paused).toContainText("Paused");
    await expect(paused).toContainText(SELF_PAUSE_REASON);
    await expect(paused).not.toContainText("Resume the room to let the agents continue.");
    await shoot(page, "rooms-list");

    await live.click();
    await expect(page).toHaveURL(/\/rooms\/rom000000001$/);
    await expect(page.getByRole("heading", { level: 1, name: "API change" })).toBeVisible();
  });

  test("with no rooms the page says what a room is for and leads to New room", async ({ page }) => {
    const state = { ...crewState(), rooms: [] };
    for (const task of state.tasks) task.roomId = null;
    await openCrew(page, "/rooms", { state });
    await expect(page.getByRole("heading", { name: "No rooms yet" })).toBeVisible();
    await expect(
      page.getByText("agents working on separate tasks talk to each other"),
    ).toBeVisible();
    await shoot(page, "rooms-empty");

    await page.getByRole("button", { name: "New room" }).click();
    await expect(page.getByRole("dialog", { name: "New room" })).toBeVisible();
    await expect(page).toHaveURL(/\/rooms\?new=1$/);
  });

  test("New room checks the name, keeps a task to one room, and opens the room", async ({
    page,
  }) => {
    const state = crewState();
    await serveMessages(page, crewMessages(state));
    await openWithDialog(page, "/rooms?new=1", { state });
    const dialog = page.getByRole("dialog", { name: "New room" });
    await expect(dialog).toBeVisible();

    const taken = dialog.getByRole("checkbox", { name: /Upgrade the test runner/ });
    await expect(taken).toBeDisabled();
    await expect(dialog.getByText("In Release prep").first()).toBeVisible();
    await dialog.getByRole("checkbox", { name: /Draft the Q3 roadmap/ }).check();
    await shoot(page, "new-room-dialog");

    await dialog.getByRole("button", { name: "Create room" }).click();
    await expect(dialog.getByText("Name the room.")).toBeVisible();

    const made: RoomWithMembers = {
      revision: 1,
      id: "rom000000009",
      name: "Roadmap",
      paused: false,
      pauseReason: null,
      pauseKind: null,
      createdAt: NOW,
      members: [],
    };
    let sent: unknown = null;
    await page.route("**/api/rooms", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      sent = route.request().postDataJSON();
      return route.fulfill({ status: 201, json: made });
    });
    await dialog.getByLabel("Name", { exact: true }).fill("Roadmap");
    await dialog.getByRole("button", { name: "Create room" }).click();
    await expect(page).toHaveURL(/\/rooms\/rom000000009$/);
    await expect(page.getByRole("heading", { level: 1, name: "Roadmap" })).toBeVisible();
    expect(sent).toEqual({ name: "Roadmap", taskIds: ["tsk000000010"] });
  });

  test("on a phone the conversation gets the width; members open over it", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const state = crewState();
    await serveMessages(page, crewMessages(state));
    await openCrew(page, "/rooms/rom000000001", { state });
    // The room list is one tap away in the sidebar; here it would squeeze the chat away.
    await expect(page.getByRole("navigation", { name: "Rooms" })).toBeHidden();
    const conversation = page.locator('section[aria-labelledby="room-title"]');
    const wide = async () => conversation.evaluate((el) => el.getBoundingClientRect().width);
    expect(await wide()).toBeGreaterThanOrEqual(300);
    await page.getByRole("button", { name: "Show members" }).click();
    const members = page.getByRole("complementary", { name: "Members" });
    await expect(members.locator('[data-member="Ada"]')).toBeVisible();
    // Over the conversation, not beside it.
    expect(await wide()).toBeGreaterThanOrEqual(300);
    await page
      .getByRole("dialog", { name: "Room members" })
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await expect(members).toHaveCount(0);
  });

  test("a room shows who said what, mentions, quiet system lines and who read it", async ({
    page,
  }) => {
    const state = crewState();
    await serveMessages(page, crewMessages(state));
    await openCrew(page, "/rooms/rom000000001", { state });
    const messages = messagesRegion(page);

    const ada = messages.locator('[data-message-id="202"]');
    await expect(messages.getByText("Ada", { exact: true }).first()).toBeVisible();
    await expect(messages.getByText("AI", { exact: true }).first()).toBeVisible();
    await expect(
      messages
        .getByRole("link", { name: "Coordinate the API change with the mobile team" })
        .first(),
    ).toBeVisible();
    await expect(ada.locator(".bg-accent", { hasText: "@Bohdan" })).toBeVisible();

    const system = messages.locator('[data-sender="system"]').last();
    await expect(system).toHaveText(/@Chen is done and was not woken\./);
    const systemColor = await system.locator("p").evaluate((el) => getComputedStyle(el).color);
    const bodyColor = await ada
      .locator("p")
      .first()
      .evaluate((el) => getComputedStyle(el).color);
    expect(systemColor).not.toBe(bodyColor);

    await expect(messages.locator('[data-message-id="201"]')).toContainText("@Ada has read it");
    await expect(messages.locator('[data-message-id="205"]')).toContainText(
      "@Chen hasn't read it yet",
    );

    const members = page.getByRole("complementary", { name: "Members" });
    await expect(members.locator('[data-member="Bohdan"]')).toContainText("Working");
    await expect(members.locator('[data-member="Bohdan"]')).toContainText("Editing audit.ts");
    await expect(members.locator('[data-member="Chen"]')).toContainText("Review");
    await expect(members.locator('[data-member="Ada"]')).toContainText("Needs an answer");
    const remove = members.getByRole("button", { name: "Take @Ada out of the room" });
    await expect(remove).toHaveCount(0);
    await shoot(page, "room");

    await members.getByRole("link", { name: /Ada/ }).click();
    await expect(page).toHaveURL(/\/tasks\//);
  });

  test("@ completes a member from the keyboard and Escape closes the list", async ({ page }) => {
    const state = crewState();
    await serveMessages(page, crewMessages(state));
    await openCrew(page, "/rooms/rom000000001", { state });
    const field = composer(page);
    await field.click();
    await field.pressSequentially("Hey @b");
    const list = page.getByRole("listbox", { name: "Members to name" });
    await expect(list.getByRole("option")).toHaveCount(1);
    await expect(field).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Enter");
    await expect(field).toHaveValue("Hey @Bohdan ");
    await expect(list).toBeHidden();

    await field.pressSequentially("and @");
    await expect(list.getByRole("option")).toHaveCount(3);
    await page.keyboard.press("ArrowDown");
    await expect(list.getByRole("option").nth(1)).toHaveAttribute("aria-selected", "true");
    await shoot(page, "room-mention");
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await expect(field).toHaveValue("Hey @Bohdan and @");
    await expect(page).toHaveURL(/\/rooms\/rom000000001$/);

    // The injected room does not exist in the real core: the post fails and the text stays.
    await field.pressSequentially("Chen");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert")).toContainText("Not sent:");
    await expect(field).toHaveValue("Hey @Bohdan and @Chen");
  });

  test("a right-to-left mark in a name does not reorder the text around it", async ({ page }) => {
    const state = crewState();
    const live = state.rooms.find((r) => r.name === "API change");
    const ada = live?.members[0];
    const agent = state.agents.find(
      (a) => a.id === state.tasks.find((t) => t.id === ada?.taskId)?.agentId,
    );
    if (!live || !ada || !agent) throw new Error("no live room member");
    // Marks at both ends: the avatar's initial must still be the first letter.
    agent.name = "\u202BEve\u202E";
    const messages = crewMessages(state);
    messages.set(live.id, [
      ...(messages.get(live.id) ?? []),
      {
        id: 999,
        roomId: live.id,
        sender: "agent",
        senderTaskId: ada.taskId,
        text: "approved the payment",
        mentions: [],
        depth: 0,
        createdAt: Date.now(),
      },
    ]);
    await serveMessages(page, messages);
    await openCrew(page, "/rooms", { state });
    // Reading order on screen: "approved" must stay left of "payment".
    const inOrder = (container: Locator, first: string, second: string) =>
      container.evaluate(
        (el, { a, b }) => {
          const left = (word: string) => {
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              const at = node.textContent?.indexOf(word) ?? -1;
              if (at < 0) continue;
              const range = document.createRange();
              range.setStart(node, at);
              range.setEnd(node, at + word.length);
              return range.getBoundingClientRect().left;
            }
            return Number.NaN;
          };
          return left(a) < left(b);
        },
        { a: first, b: second },
      );
    const row = page.getByRole("list", { name: "Rooms" }).getByRole("link", { name: /API change/ });
    await expect(row).toContainText("approved the payment");
    expect(await inOrder(row, "approved", "payment")).toBe(true);

    await row.click();
    const field = composer(page);
    await field.click();
    await field.pressSequentially("@");
    const option = page.getByRole("option").first();
    await expect(option).toContainText("Coordinate the API change");
    expect(await inOrder(option, "Coordinate", "change")).toBe(true);
    const avatar = page
      .getByRole("complementary", { name: "Members" })
      .locator('[data-member="Ada"] [role="img"]')
      .first();
    await expect(avatar).toHaveText("E");
  });

  test("a long handle shares the member row with the name instead of hiding it", async ({
    page,
  }) => {
    const state = crewState();
    const live = state.rooms.find((r) => r.name === "API change");
    const member = live?.members[0];
    if (!member) throw new Error("no live room member");
    member.handle = "Ada-with-a-handle-long-enough-to-crowd";
    const task = state.tasks.find((t) => t.id === member.taskId);
    const agent = state.agents.find((a) => a.id === task?.agentId);
    if (!agent) throw new Error("no agent for the member");
    agent.name = "Ada Lovelace of the mobile release team";
    await serveMessages(page, crewMessages(state));
    await openCrew(page, "/rooms/rom000000001", { state });
    const row = page
      .getByRole("complementary", { name: "Members" })
      .locator(`[data-member="${member.handle}"]`);
    const sizes = await row.evaluate((el) => {
      const name = el.querySelector("[data-part=name]");
      const handle = el.querySelector("[data-part=handle]");
      if (!name || !handle?.parentElement) throw new Error("no name or handle");
      const line = handle.parentElement.getBoundingClientRect();
      return {
        name: name.getBoundingClientRect().width,
        handleRight: handle.getBoundingClientRect().right,
        line: line.width,
        lineRight: line.right,
      };
    });
    expect(sizes.name).toBeGreaterThanOrEqual(sizes.line / 2 - 1);
    expect(sizes.handleRight).toBeLessThanOrEqual(sizes.lineRight + 1);
  });

  test("the member stack never runs into the room name", async ({ page }) => {
    const state = crewState();
    const live = state.rooms.find((r) => r.name === "API change");
    if (!live) throw new Error("no live room");
    const free = state.tasks.filter((task) => task.roomId === null).slice(0, 3);
    for (const [n, task] of free.entries()) {
      task.roomId = live.id;
      live.members.push({
        roomId: live.id,
        taskId: task.id,
        handle: `extra${n}`,
        joinedAt: NOW,
        lastReadMessageId: 0,
      });
    }
    await serveMessages(page, crewMessages(state));
    await openCrew(page, "/rooms", { state });
    const row = page.getByRole("list", { name: "Rooms" }).getByRole("link", { name: /API change/ });
    await expect(row).toContainText("+3");
    const edges = await row.evaluate((el) => {
      const stack = el.querySelector("[data-part=members]");
      const name = el.querySelector("[data-part=room-name]");
      if (!stack || !name) throw new Error("no stack or name");
      return {
        stack: stack.getBoundingClientRect().right,
        content: Math.max(
          ...[...stack.children].map((child) => child.getBoundingClientRect().right),
        ),
        name: name.getBoundingClientRect().left,
      };
    });
    expect(edges.content).toBeLessThanOrEqual(edges.stack + 0.5);
    expect(edges.stack).toBeLessThan(edges.name);
  });

  test("a cut-off room name shows in full on hover, and a whole one has no tooltip", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 700 });
    const state = crewState();
    const live = state.rooms.find((r) => r.name === "API change");
    if (!live) throw new Error("no live room");
    const long = "API change for the mobile release that ships on Thursday with the audit field";
    await serveMessages(page, crewMessages(state));
    live.name = long;
    await openCrew(page, `/rooms/${live.id}`, { state });
    const tooltip = page.getByRole("tooltip");

    await page.getByRole("heading", { level: 1 }).hover();
    await expect(tooltip).toHaveText(long);
    // Several moves: the tooltip lets the pointer cross to it before it closes.
    await page.mouse.move(0, 0, { steps: 5 });
    await expect(tooltip).toBeHidden();

    const rooms = page.getByRole("navigation", { name: "Rooms" });
    await rooms.getByText(long).hover();
    await expect(tooltip).toHaveText(long);
    // Several moves: the tooltip lets the pointer cross to it before it closes.
    await page.mouse.move(0, 0, { steps: 5 });
    await expect(tooltip).toBeHidden();

    await rooms.getByText("Release prep").hover();
    await page.waitForTimeout(600);
    await expect(tooltip).toHaveCount(0);
  });

  test("older messages load as the user scrolls up", async ({ page }) => {
    const state = crewState();
    await serveMessages(page, crewMessages(state));
    await openCrew(page, "/rooms/rom000000001", { state });
    const messages = messagesRegion(page);
    await expect(messages.getByRole("button", { name: "Load earlier messages" })).toBeAttached();
    await expect(messages.getByText("Checked part 1 of", { exact: false })).toHaveCount(0);
    await messages.evaluate((el) => el.scrollTo({ top: 0 }));
    await expect(messages.getByText("This is the start of API change.")).toBeVisible();
    await expect(messages.getByText("Checked part 1 of the endpoint list")).toBeAttached();
    await expect(page.getByRole("button", { name: /Jump to latest/ })).toBeVisible();
    await page.getByRole("button", { name: /Jump to latest/ }).click();
    await expect(page.getByRole("button", { name: /Jump to latest/ })).toBeHidden();
  });

  test("a room that paused itself says what happened and what resuming does", async ({ page }) => {
    const state = crewState();
    await serveMessages(page, crewMessages(state));
    await openCrew(page, "/rooms/rom000000002", { state });
    const banner = page.getByTestId("pause-banner");
    await expect(banner).toContainText("The room paused itself");
    await expect(banner).toContainText(SELF_PAUSE_REASON);
    await expect(banner).toContainText("Resuming lets the agents wake each other again");
    await expect(banner.getByRole("button", { name: "Resume" })).toBeVisible();
    // The label says what the button does; it is not also a pressed toggle.
    await expect(page.getByRole("button", { name: "Resume the room" })).not.toHaveAttribute(
      "aria-pressed",
    );
    await expect(composer(page)).toHaveAttribute("placeholder", /nobody is woken/);
    await shoot(page, "room-paused");
  });

  test("a room someone paused says that naming wakes nobody", async ({ page }) => {
    const state = crewState();
    const live = room(state, "API change");
    live.paused = true;
    live.pauseReason = "Paused by the user.";
    await serveMessages(page, crewMessages(state));
    await openCrew(page, "/rooms/rom000000001", { state });
    const banner = page.getByTestId("pause-banner");
    await expect(banner).toContainText("The room is paused");
    await expect(banner).toContainText("Paused by the user.");
    await expect(banner).toContainText("naming a member wakes nobody until you resume");
  });

  test("Add a task lists open tasks and keeps tasks in other rooms out", async ({ page }) => {
    const state = crewState();
    await serveMessages(page, crewMessages(state));
    await openCrew(page, "/rooms/rom000000001", { state });
    await page.getByRole("button", { name: "Add a task to the room" }).click();
    const option = page.getByRole("option", { name: /Upgrade the test runner/ });
    await expect(option).toHaveAttribute("aria-disabled", "true");
    await expect(option).toContainText("In Release prep");
    await expect(page.getByRole("option", { name: /Draft the Q3 roadmap/ })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await shoot(page, "room-add-member");
    await page.keyboard.press("Escape");
    await expect(option).toBeHidden();
  });

  test("loading, failed and missing rooms each say so", async ({ page }) => {
    const state = crewState();
    await serveMessages(page, crewMessages(state), { delayMs: 2_500 });
    await openCrew(page, "/rooms/rom000000001", { state });
    await expect(page.getByRole("status", { name: "Loading messages" })).toBeVisible();
    await shoot(page, "room-loading");

    await page.unrouteAll({ behavior: "ignoreErrors" });
    await serveMessages(page, crewMessages(state), { status: 500 });
    await openCrew(page, "/rooms/rom000000001", { state });
    await expect(
      page.getByRole("heading", { name: "Couldn't load the conversation" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await shoot(page, "room-error");

    await page.goto("/rooms/rom999999999");
    await expect(page.getByRole("heading", { name: "Room not found" })).toBeVisible();
    await shoot(page, "room-not-found");
  });

  test("a failed state load offers to try again", async ({ page }) => {
    await page.route("**/api/state", (route) =>
      route.fulfill({ status: 500, json: { error: "The database is locked." } }),
    );
    await openApp(page, "/rooms", { sample: false });
    await expect(page.getByRole("heading", { name: "Couldn't load rooms" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await shoot(page, "rooms-error");
  });

  test("room history finds the next pin beyond the first 25 results", async ({ page }) => {
    const state = crewState();
    const { id } = room(state, "API change");
    await page.addInitScript((roomId) => {
      for (const message of [100, ...Array.from({ length: 25 }, (_, i) => 135 + i)]) {
        localStorage.setItem(`vataha.room.pin.${roomId}.${message}`, "1");
      }
    }, id);
    await serveMessages(page, crewMessages(state));
    await openCrew(page, `/rooms/${id}`, { state });
    await page.getByRole("button", { name: "Pinned messages" }).click();
    const dialog = page.getByRole("dialog", { name: "Room history" });
    await expect(dialog.getByRole("button", { name: /Checked part/ })).toHaveCount(25);
    await dialog.getByRole("button", { name: "Show more" }).click();
    await dialog.getByRole("button", { name: /Checked part 1 of/ }).click();
    await expect(messagesRegion(page).getByText(/Checked part 1 of/)).toBeInViewport();
  });

  test("room history keeps pins made in two tabs", async ({ page, context }) => {
    const state = crewState();
    const { id } = room(state, "API change");
    const other = await context.newPage();
    for (const tab of [page, other]) {
      await serveMessages(tab, crewMessages(state));
      await openCrew(tab, `/rooms/${id}`, { state });
      await expect(messagesRegion(tab).getByText(/Done in audit/)).toBeVisible();
    }
    const pins = (tab: Page) => tab.getByRole("button", { name: "Pinned messages" });
    for (const [tab, message] of [
      [page, 204],
      [other, 205],
    ] as const) {
      await messagesRegion(tab)
        .locator(`[data-message-id="${message}"]`)
        .getByRole("button", { name: "Message actions" })
        .click();
      await tab.getByRole("menuitem", { name: "Pin on this device" }).click();
      await expect(pins(tab === page ? other : page)).toBeVisible();
    }
    for (const tab of [page, other]) {
      if (tab === other) await tab.reload();
      await pins(tab).focus();
      await pins(tab).press("Enter");
      const dialog = tab.getByRole("dialog", { name: "Room history" });
      await expect(dialog.getByText(/Done in audit/)).toBeVisible();
      await expect(dialog.getByText(/Thanks/)).toBeVisible();
      if (tab === page) await shoot(page, "room-pinned-list");
      await tab.keyboard.press("Escape");
      await expect(pins(tab)).toBeFocused();
    }
  });

  test("the palette opens New room", async ({ page }) => {
    await openCrew(page, "/board", { state: crewState() });
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await page.keyboard.press("ControlOrMeta+k");
    await expect(palette).toBeVisible();
    await page.keyboard.type("new room");
    await palette.getByRole("option", { name: "New room" }).click();
    await expect(page.getByRole("dialog", { name: "New room" })).toBeVisible();
  });
});

test.describe("rooms, the real core with the fake engine", { tag: "@core" }, () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test.setTimeout(90_000);

  test("a room made from two tasks: a mention wakes a member, who answers", async ({
    page,
    request,
  }) => {
    const api = core(request);
    const tag = api.unique();
    const alpha = await api.agent(`Alpha${tag}`);
    const beta = await api.agent(`Beta${tag}`);
    const first = await api.task(alpha, `Plan the change ${tag}`, "reply: planning");
    const second = await api.task(beta, `Build the change ${tag}`, "reply: ready");
    await api.start(second);

    await openWithDialog(page, "/rooms?new=1", { sample: false });
    const dialog = page.getByRole("dialog", { name: "New room" });
    await dialog.getByLabel("Name", { exact: true }).fill(`Pair ${tag}`);
    await dialog.getByRole("checkbox", { name: new RegExp(`Plan the change ${tag}`) }).check();
    await dialog.getByRole("checkbox", { name: new RegExp(`Build the change ${tag}`) }).check();
    await dialog.getByRole("button", { name: "Create room" }).click();
    await expect(page.getByRole("heading", { level: 1, name: `Pair ${tag}` })).toBeVisible();
    const members = page.getByRole("complementary", { name: "Members" });
    await expect(members.getByText(`@Alpha${tag}`)).toBeVisible();
    await expect(members.getByText(`@Beta${tag}`)).toBeVisible();

    const field = composer(page);
    await field.click();
    await field.pressSequentially(`@Beta${tag.slice(0, 2)}`);
    await page.keyboard.press("Enter");
    await field.pressSequentially("please confirm the plan");
    await page.keyboard.press("Shift+Enter");
    await field.pressSequentially(
      'mcp:room_post {"text":"Confirmed, the plan works for the build."}',
    );
    await page.keyboard.press("Enter");
    await expect(field).toHaveValue("");

    const messages = messagesRegion(page);
    const reply = messages.locator('[data-sender="agent"]').last();
    await expect(reply.getByText("Confirmed, the plan works for the build.")).toBeVisible({
      timeout: 20_000,
    });
    await expect(reply).toContainText(`Beta${tag}`);
    await expect(messages.locator('[data-sender="user"]').last()).toContainText(
      `@Beta${tag} has read it`,
    );
    await expect(page.getByTestId("room-announcer")).toContainText(
      `Beta${tag}: Confirmed, the plan works`,
    );
    expect((await api.getTask(first.id)).status).toBe("todo");
  });

  test("a room you come back to shows what was posted while you were away", async ({
    page,
    request,
  }) => {
    const api = core(request);
    const tag = api.unique();
    const post = (roomId: string, text: string) =>
      api.call("POST", `/api/rooms/${roomId}/messages`, { text });
    const away = await api.call<RoomWithMembers>("POST", "/api/rooms", {
      name: `Away ${tag}`,
      taskIds: [],
    });
    await api.call<RoomWithMembers>("POST", "/api/rooms", {
      name: `Other ${tag}`,
      taskIds: [],
    });
    await post(away.id, "first message");

    await openApp(page, `/rooms/${away.id}`, { sample: false });
    const rooms = page.getByRole("navigation", { name: "Rooms" });
    const messages = page.getByRole("region", { name: `Messages in Away ${tag}` });
    await expect(messages.getByText("first message")).toBeVisible();

    // To another room and back.
    await rooms.getByRole("link", { name: new RegExp(`Other ${tag}`) }).click();
    await expect(page.getByRole("region", { name: `Messages in Other ${tag}` })).toBeVisible();
    await post(away.id, "posted while in another room");
    await rooms.getByRole("link", { name: new RegExp(`Away ${tag}`) }).click();
    await expect(messages.getByText("posted while in another room")).toBeVisible();

    // To the board and back.
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Board" })
      .click();
    await expect(page).toHaveURL(/\/board/);
    await post(away.id, "posted while on the board");
    await page.goBack();
    await expect(messages.getByText("posted while on the board")).toBeVisible();
    await post(away.id, "posted after coming back");
    await expect(messages.getByText("posted after coming back")).toBeVisible();
    await expect(messages.locator("[data-message-id]")).toHaveText([
      /first message/,
      /posted while in another room/,
      /posted while on the board/,
      /posted after coming back/,
    ]);
  });

  test("room messages become a reviewed flow brief across searches", async ({ page, request }) => {
    const api = core(request);
    const project = await api.project();
    const agent = await api.agent(`Moderator ${api.unique()}`);
    const flow = await api.call<Flow>("POST", "/api/flows", {
      name: `Release review ${api.unique()}`,
      graph: {
        blocks: [
          {
            id: "review",
            type: "agent",
            name: "Review",
            access: "read",
            agentId: agent.id,
            instructions: 'mcp:finish {"summary":"Compared the figures"}',
            position: { x: 0, y: 0 },
          },
        ],
        edges: [],
        startBlockId: "review",
        maxSteps: 2,
      },
    });
    const room = await api.call<RoomWithMembers>("POST", "/api/rooms", {
      name: `Release ${api.unique()}`,
      taskIds: [],
    });
    for (const text of ["199 of 200 should show 99%", "Skip this aside", "Keep 2 of 3 at 67%"]) {
      await api.call("POST", `/api/rooms/${room.id}/messages`, {
        text,
        expectedRevision: room.revision,
      });
    }
    await openApp(page, `/rooms/${room.id}`, { sample: false });
    const dialog = page.getByRole("dialog", { name: "Run flow from room" });
    await page.getByRole("button", { name: "Message actions" }).last().click();
    await page.getByRole("menuitem", { name: "Run flow from message" }).click();
    await expect(dialog.getByText(/1 message from/)).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Search room" }).click();
    const history = page.getByRole("dialog", { name: "Room history" });
    await history.getByRole("button", { name: "Select messages for a flow" }).click();
    await history.getByRole("button", { name: /Keep 2 of 3/ }).click();
    await history.getByRole("searchbox").fill("199");
    await history.getByRole("button", { name: /199 of 200/ }).click();
    await history.getByRole("searchbox").clear();
    await shoot(page, "room-select");
    await history.getByRole("button", { name: /Choose flow · 2/ }).click();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(history.getByRole("button", { pressed: true })).toHaveCount(2);
    await history.getByRole("button", { name: /Choose flow · 2/ }).click();
    const submit = dialog.getByRole("button", { name: "Run", exact: true });
    await dialog.getByText(/2 messages from/).click();
    await expect(dialog.locator("blockquote")).toHaveText([/199 of 200/, /Keep 2 of 3/]);
    await dialog.getByLabel("Flow", { exact: true }).selectOption(flow.id);
    await dialog.getByLabel("Project", { exact: true }).selectOption(project.id);
    await expect(submit).toBeDisabled();
    await dialog.getByLabel("Goal", { exact: true }).fill("Compare the two rounding rules");
    await shoot(page, "room-brief");
    await page.setViewportSize({ width: 1024, height: 700 });
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(page).toHaveURL(/\/flow-runs\//);
    await shoot(page, "room-result");
    await page.setViewportSize({ width: 1024, height: 700 });
    await page.getByText("Room context · 2").click();
    const snapshot = page.getByRole("tabpanel").locator("blockquote");
    await expect(snapshot).toContainText(/199 of 200.*Keep 2 of 3/s);
    await expect(snapshot).not.toContainText("Skip this aside");
    await page.getByRole("link", { name: "Open source room" }).click();
    await expect(page).toHaveURL(new RegExp(`/rooms/${room.id}$`));
    await expect(page.getByText("Flow goal")).toHaveCount(0);
    await page.getByRole("button", { name: "Select messages for a flow" }).click();
    await expect(history.getByRole("button", { name: /Choose flow · 0/ })).toBeDisabled();
    await page.keyboard.press("Escape");
    await page.goBack();
    await page.getByRole("tab", { name: "Room", exact: true }).click();
    await page.getByRole("link", { name: "Open full room" }).click();
    await page.getByText("Flow goal").click();
    await expect(page.locator("details[open] p")).toHaveText("Compare the two rounding rules");
    await shoot(page, "room-goal");
  });

  test("room history finds older messages, pins them and drafts an isolated task", async ({
    page,
    request,
  }) => {
    const api = core(request);
    const room = await api.call<RoomWithMembers>("POST", "/api/rooms", {
      name: `History ${api.unique()}`,
      taskIds: [],
    });
    await api.agent(`Agent ${api.unique()}`);
    await api.project();
    const post = (text: string) =>
      api.call("POST", `/api/rooms/${room.id}/messages`, { text, expectedRevision: room.revision });
    const marker = api.unique();
    await post(`Проверить отчёт @file.ts \`\`\` ${marker}`);
    for (let i = 0; i < 50; i++) await post(`Update ${i}`);
    await openApp(page, `/rooms/${room.id}`, { sample: false });
    await page.keyboard.press("n");
    const prompt = page.getByLabel("What should the agent do?");
    await prompt.fill("Do not lose my task");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Search room" }).click();
    const dialog = page.getByRole("dialog", { name: "Room history" });
    await dialog.getByRole("searchbox").fill("ОТЧЁТ");
    await dialog.getByRole("button", { name: /Проверить отчёт/ }).click();
    const row = messagesRegion(page)
      .locator("[data-message-id]")
      .filter({ hasText: "Проверить отчёт" });
    await expect(row).toBeInViewport();
    await row.getByRole("button", { name: "Message actions" }).click();
    await page.getByRole("menuitem", { name: "Pin on this device" }).click();
    await page.reload();
    await page.getByRole("button", { name: "Pinned messages" }).click();
    await expect(dialog.getByRole("button", { name: /Проверить отчёт/ })).toBeVisible();
    await shoot(page, "room-pins");
    await dialog.getByRole("button", { name: /Проверить отчёт/ }).click();
    await row.getByRole("button", { name: "Message actions" }).click();
    await page.getByRole("menuitem", { name: "Create task from message" }).click();
    await expect(prompt).toHaveValue(/````text[\s\S]*Проверить отчёт ＠file\.ts/);
    await expect(prompt).not.toHaveValue(/Do not lose/);
    const title = page.getByRole("textbox", { name: "Title", exact: true });
    await expect(title).toHaveValue(/^Проверить отчёт/);
    await title.fill("Проверить отчёт за неделю");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      page.getByRole("dialog", { name: "New task" }).getByRole("button", { name: /^Create task/ }),
    ).toBeInViewport({ ratio: 1 });
    await shoot(page, "room-create-task");
    await expect(page.getByRole("switch", { name: "Start now" })).not.toBeChecked();
    await page
      .getByRole("dialog", { name: "New task" })
      .getByRole("button", { name: /^Create task/ })
      .click();
    await expect(prompt).toBeHidden();
    const created = (await api.call<Task[]>("GET", "/api/tasks")).filter(
      (t) => t.prompt.includes(marker) && t.prompt.includes("Проверить отчёт"),
    );
    expect(created).toHaveLength(1);
    expect(created[0]?.status).toBe("todo");
    expect(created[0]?.title).toBe("Проверить отчёт за неделю");
    await page.keyboard.press("n");
    await expect(prompt).toHaveValue("Do not lose my task");
    await page.keyboard.press("Escape");
    await row.getByRole("button", { name: "Message actions" }).click();
    await page.getByRole("menuitem", { name: "Unpin" }).click();
    await expect(page.getByRole("button", { name: "Pinned messages" })).toHaveCount(0);
  });

  test("returning to a room during a post does not offer to post it twice", async ({
    page,
    request,
  }) => {
    const api = core(request);
    const room = await api.call<RoomWithMembers>("POST", "/api/rooms", {
      name: `Daily ${api.unique()}`,
      taskIds: [],
    });
    await openApp(page, `/rooms/${room.id}`, { sample: false });
    const box = composer(page);
    const gate = Promise.withResolvers<void>();
    const path = `**/api/rooms/${room.id}/messages`;
    await page.route(path, async (route) => {
      if (route.request().method() === "POST") await gate.promise;
      await route.continue();
    });
    const sent = page.waitForRequest(path);
    await box.fill("Only one update");
    await box.press("Enter");
    try {
      await sent;
      await page.getByRole("link", { name: "Home", exact: true }).click();
      await expect(box).toHaveCount(0);
      await page.goBack();
      await expect(box).toHaveValue("Only one update");
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
      await box.press("Enter");
    } finally {
      gate.resolve();
    }
    await expect(messagesRegion(page).getByText("Only one update", { exact: true })).toHaveCount(1);
    await expect(box).toHaveValue("");
    await page.reload();
    await expect(box).toHaveValue("");
  });

  test("text typed while a message is sending stays in the composer", async ({ page, request }) => {
    const api = core(request);
    const tag = api.unique();
    const made = await api.call<RoomWithMembers>("POST", "/api/rooms", {
      name: `Slow ${tag}`,
      taskIds: [],
    });
    await openApp(page, `/rooms/${made.id}`, { sample: false });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/\/api\/rooms\/[^/]+\/messages$/, async (route) => {
      if (route.request().method() === "POST") await held;
      await route.continue();
    });
    const field = composer(page);
    await field.fill("the first thought");
    await page.keyboard.press("Enter");
    await field.pressSequentially(" and a second one");
    release();
    const messages = page.getByRole("region", { name: `Messages in Slow ${tag}` });
    await expect(messages.getByText("the first thought")).toBeVisible();
    await expect(field).toHaveValue("and a second one");
  });

  test("two windows on one room: a post from the other window does not move your reading", async ({
    page,
    request,
  }) => {
    const api = core(request);
    const tag = api.unique();
    const made = await api.call<RoomWithMembers>("POST", "/api/rooms", {
      name: `Busy ${tag}`,
      taskIds: [],
    });
    for (let n = 1; n <= 48; n++) {
      await api.call("POST", `/api/rooms/${made.id}/messages`, { text: `Line ${n} of the log` });
    }
    await openApp(page, `/rooms/${made.id}`, { sample: false });
    const messages = page.getByRole("region", { name: `Messages in Busy ${tag}` });
    await expect(messages.getByText("Line 48 of the log")).toBeVisible();
    await messages.evaluate((el) => el.scrollTo({ top: 0 }));
    const reading = await messages.evaluate((el) => el.scrollTop);

    const other = await page.context().newPage();
    await openApp(other, `/rooms/${made.id}`, { sample: false });
    await composer(other).fill("sent from the other window");
    await other.keyboard.press("Enter");
    await expect(composer(other)).toHaveValue("");
    await api.call("POST", `/api/rooms/${made.id}/messages`, { text: "posted through the API" });

    await page.bringToFront();
    await expect(page.getByRole("button", { name: /2 new · Jump to latest/ })).toBeVisible();
    expect(await messages.evaluate((el) => el.scrollTop)).toBe(reading);

    // This window's own post still takes it to the bottom.
    await composer(page).fill("sent from here");
    await page.keyboard.press("Enter");
    await expect(messages.getByText("sent from here")).toBeInViewport();
  });

  test("a member whose task is done is not woken, and the room says so", async ({
    page,
    request,
  }) => {
    const api = core(request);
    const tag = api.unique();
    const done = await api.task(await api.agent(`Dana${tag}`), `Finish docs ${tag}`, "reply: done");
    const other = await api.task(await api.agent(`Omar${tag}`), `Other work ${tag}`, "reply: ok");
    await api.start(done);
    await api.call("POST", `/api/tasks/${done.id}/done`, {
      expectedRevision: (await api.getTask(done.id)).revision,
    });
    const made = await api.call<RoomWithMembers>("POST", "/api/rooms", {
      name: `Docs ${tag}`,
      taskIds: [done.id, other.id],
    });

    await openApp(page, `/rooms/${made.id}`, { sample: false });
    const field = composer(page);
    await field.click();
    await field.pressSequentially(`@Dana${tag} one more thing`);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    const line = messagesRegion(page).locator('[data-sender="system"]');
    await expect(line).toContainText(`@Dana${tag} is done and was not woken.`);
    expect((await api.getTask(done.id)).status).toBe("done");
  });

  test("the room pauses itself at its wake limit, and Resume lets it go on", async ({
    page,
    request,
  }) => {
    const api = core(request);
    const tag = api.unique();
    const worker = await api.task(await api.agent(`Wren${tag}`), `Busy work ${tag}`, "reply: ok");
    const quiet = await api.task(await api.agent(`Quin${tag}`), `Quiet work ${tag}`, "reply: ok");
    await api.start(worker);
    const made = await api.call<RoomWithMembers>("POST", "/api/rooms", {
      name: `Limits ${tag}`,
      taskIds: [worker.id, quiet.id],
    });
    // Twelve wakes in an hour is the limit; each waits until the member is back in review.
    for (let wake = 1; wake <= 12; wake++) {
      const since = Date.now();
      await api.call("POST", `/api/rooms/${made.id}/messages`, { text: `@Wren${tag} again` });
      await api.status(worker.id, "review", since);
    }

    await openApp(page, `/rooms/${made.id}`, { sample: false });
    const field = composer(page);
    await field.click();
    await field.pressSequentially(`@Wren${tag} once more`);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");

    const banner = page.getByTestId("pause-banner");
    await expect(banner).toContainText("The room paused itself", { timeout: 15_000 });
    await expect(banner).toContainText(`@Wren${tag} was woken 12 times in the last hour.`);
    await expect(messagesRegion(page).locator('[data-sender="system"]').last()).toContainText(
      "Room paused:",
    );
    await expect(
      page.getByRole("complementary", { name: "Members" }).getByText("Room paused").first(),
    ).toBeVisible();
    await shoot(page, "room-paused-real");

    await banner.getByRole("button", { name: "Resume" }).click();
    await expect(banner).toBeHidden();
    await expect(page.getByRole("button", { name: "Pause the room" })).not.toHaveAttribute(
      "aria-pressed",
    );
    await expect(composer(page)).toHaveAttribute("placeholder", /Type @ to name a member/);
  });
});

test("reply targets only the member, keeps my draft and never posts on click", async ({ page }) => {
  const state = crewState();
  await serveMessages(page, crewMessages(state));
  await page.setViewportSize({ width: 390, height: 844 });
  await openCrew(page, "/rooms/rom000000001", { state });
  const box = composer(page);
  await box.fill("Keep the old field?");
  const reply = messagesRegion(page)
    .locator('[data-message-id="202"]')
    .getByRole("button", { name: /Reply to @Ada/i });
  await reply.click();
  await expect(box).toHaveValue(/^@ada Keep the old field\?$/i);
  await expect(box).toBeFocused();
  await reply.click();
  await expect(box).toHaveValue(/^@ada Keep the old field\?$/i);
  await expect(page.getByRole("status").filter({ hasText: /Mentioned.*@Ada/i })).toBeVisible();
  await shoot(page, "room-reply");
  await page.reload();
  await expect(box).toHaveValue(/^@ada Keep the old field\?$/i);
});
