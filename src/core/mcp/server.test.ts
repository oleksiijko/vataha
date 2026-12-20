import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ROOM_MAX_WAKES_PER_HOUR } from "@shared/limits";
import { revisionSchema } from "@shared/revision";
import { z } from "zod";
import { type Connections, createConnections } from "../connections/connections";
import { createRoomService, type Rooms } from "../rooms/rooms";
import { FakeSessions, FakeTasks, type Kit, openKit, type Served, serve } from "../rooms/test-kit";
import {
  createMcpServersFor,
  createMcpToolRegistry,
  defineTool,
  type McpToolRegistry,
  mcpRoutes,
  ToolError,
} from "./server";
import { registerCrewTools } from "./tools-crew";

let kit: Kit;
let tasks: FakeTasks;
let sessions: FakeSessions;
let rooms: Rooms;
let registry: McpToolRegistry;
let connections: Connections;
let served: Served;
const clients: Client[] = [];

beforeEach(() => {
  kit = openKit();
  tasks = new FakeTasks();
  sessions = new FakeSessions();
  rooms = createRoomService({ db: kit.db, bus: kit.bus, tasks, sessions });
  connections = createConnections(kit.db);
  registry = createMcpToolRegistry();
  registerCrewTools(registry, { db: kit.db, rooms, tasks, sessions });
  // A short idle timeout, so a tool call that outlives it shows up in a quick test.
  served = serve(kit.bus, mcpRoutes({ db: kit.db, registry }), { idleTimeoutSeconds: 1 });
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  await served.stop();
  rooms.dispose();
  kit.close();
});

async function connect(key: string): Promise<Client> {
  const client = new Client({ name: "test-engine", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${served.url}/mcp/${key}`)));
  clients.push(client);
  return client;
}

const keyOf = (taskId: string) => kit.sessionOf(taskId).key;

async function call(client: Client, name: string, args: Record<string, unknown>) {
  if ((name === "room_post" || name === "room_read") && !("expectedRevision" in args)) {
    const current: unknown = JSON.parse((await call(client, "room_members", {})).text);
    if (typeof current !== "object" || current === null || !("revision" in current))
      throw new Error("Missing room revision");
    args = { ...args, expectedRevision: revisionSchema.parse(current.revision) };
  }
  const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
  const first = result.content[0];
  return { text: first?.type === "text" ? first.text : "", isError: result.isError === true };
}

const toolNames = async (client: Client) =>
  (await client.listTools()).tools.map((t) => t.name).sort();

function team() {
  const mira = kit.task("Mira");
  const theo = kit.task("Theo");
  const room = rooms.createWithMembers({ name: "Team", taskIds: [mira.id, theo.id] });
  return { mira, theo, room };
}

describe("tool listing", () => {
  test("a task outside a room gets ask_user and set_status only", async () => {
    const solo = kit.task("Solo");
    expect(await toolNames(await connect(keyOf(solo.id)))).toEqual(["ask_user", "set_status"]);
  });

  test("a room member also gets the room tools", async () => {
    const { mira } = team();
    const tools = (await (await connect(keyOf(mira.id))).listTools()).tools;
    expect(tools.map((t) => t.name).sort()).toEqual([
      "ask_user",
      "room_members",
      "room_post",
      "room_read",
      "set_status",
    ]);
    const post = tools.find((t) => t.name === "room_post");
    expect(post?.description).toContain("wakes them");
    expect(post?.inputSchema.required).toEqual(["expectedRevision", "text"]);
  });

  test("the setup chat gets the setup tools, and features can add tools by role", async () => {
    const setup = kit.setupSession();
    registry.add(
      "setup",
      defineTool({
        name: "create_agent",
        description: "Creates an agent.",
        input: z.object({ name: z.string().min(1) }),
        run: (input, ctx) => `would create ${input.name} for ${ctx.session.kind}`,
      }),
    );
    const client = await connect(setup.key);
    expect(await toolNames(client)).toEqual(["create_agent"]);
    expect(await call(client, "create_agent", { name: "Mira" })).toEqual({
      text: "would create Mira for setup",
      isError: false,
    });
  });

  test("a tool name registered twice for a role is refused", () => {
    const tool = defineTool({
      name: "set_status",
      description: "x",
      input: z.object({}),
      run: () => "",
    });
    expect(() => registry.add("crew", tool)).toThrow("registered twice");
  });
});

describe("keys", () => {
  test("an unknown key or an archived task's key reveals nothing", async () => {
    const archived = kit.task("Old", { archived: true });
    for (const key of ["0".repeat(64), keyOf(archived.id), "x"]) {
      const response = await fetch(`${served.url}/mcp/${key}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        jsonrpc: "2.0",
        error: { code: -32001, message: "Not found" },
        id: null,
      });
    }
    await expect(connect("0".repeat(64))).rejects.toThrow();
  });

  test("the key also works as a Bearer token on /mcp, and only there", async () => {
    const solo = kit.task("Solo");
    const client = new Client({ name: "test-engine", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${served.url}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${keyOf(solo.id)}` } },
      }),
    );
    clients.push(client);
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("set_status");
    const bare = await fetch(`${served.url}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(bare.status).toBe(404);
  });

  test("GET and DELETE answer 405", async () => {
    const solo = kit.task("Solo");
    for (const method of ["GET", "DELETE"]) {
      const response = await fetch(`${served.url}/mcp/${keyOf(solo.id)}`, { method });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
    }
  });

  test("a key reaches only its own task's room, whatever the arguments say", async () => {
    const { mira, room } = team();
    const other = kit.task("Zed");
    const otherRoom = rooms.createWithMembers({ name: "Other", taskIds: [other.id] });
    const client = await connect(keyOf(mira.id));
    const posted = await call(client, "room_post", { text: "hello", roomId: otherRoom.id });
    expect(posted.isError).toBe(false);
    expect(rooms.messages(room.id, { limit: 10 }).messages.map((m) => m.text)).toEqual(["hello"]);
    expect(rooms.messages(otherRoom.id, { limit: 10 }).messages).toEqual([]);
    // A post is text: a bidi override is refused, nothing is posted.
    const hidden = await call(client, "room_post", { text: "done\u202e" });
    expect(hidden.isError).toBe(true);
    expect(hidden.text).toContain("U+202E");
    expect(rooms.messages(room.id, { limit: 10 }).messages).toHaveLength(1);
    rooms.postFromUser(otherRoom.id, "secret plans");
    expect((await call(client, "room_read", {})).text).not.toContain("secret plans");
  });
});

describe("room_post", () => {
  test("posts, wakes the named teammates and carries the turn's depth", async () => {
    const { mira, theo, room } = team();
    kit.turn(kit.sessionOf(mira.id).session.id, "running", 2);
    const result = await call(await connect(keyOf(mira.id)), "room_post", {
      text: "Parser is done",
      to: ["@theo"],
    });
    expect(result).toEqual({ text: "Posted. Woken now: @Theo.", isError: false });
    const [message] = rooms.messages(room.id, { limit: 10 }).messages;
    expect(message).toMatchObject({
      sender: "agent",
      senderTaskId: mira.id,
      mentions: [theo.id],
      depth: 2,
    });
    expect(tasks.wakes.map((w) => [w.taskId, w.digest.depth])).toEqual([[theo.id, 3]]);
  });

  test("explains what is wrong with the input", async () => {
    const { mira } = team();
    const client = await connect(keyOf(mira.id));
    const empty = await call(client, "room_post", { text: "   " });
    expect(empty.isError).toBe(true);
    expect(empty.text).toContain("Write the message in text");
    const unknown = await call(client, "room_post", { text: "hi", to: ["Nobody"] });
    expect(unknown).toEqual({
      text: "Nobody in the room is called @Nobody. Teammates: @Theo.",
      isError: true,
    });
    const self = await call(client, "room_post", { text: "hi", to: ["Mira"] });
    expect(self.text).toContain("your own handle");
  });

  test("says who was woken and who was not, member by member", async () => {
    const mira = kit.task("Mira");
    const theo = kit.task("Theo");
    const zed = kit.task("Zed");
    const busy = kit.task("Busy");
    const fresh = kit.task("Fresh", { session: false });
    const room = rooms.createWithMembers({
      name: "Team",
      taskIds: [mira.id, theo.id, zed.id, busy.id, fresh.id],
    });
    sessions.busy.add(kit.sessionOf(busy.id).session.id);
    // Zed has used up its wakes for this hour.
    const now = Date.now();
    for (let i = 0; i < ROOM_MAX_WAKES_PER_HOUR; i++) {
      kit.db
        .query("INSERT INTO room_wakes (room_id, task_id, woken_at) VALUES (?1, ?2, ?3)")
        .run(room.id, zed.id, now - 1000);
    }
    const result = await call(await connect(keyOf(mira.id)), "room_post", {
      text: "review please",
      to: ["Theo", "Busy", "Fresh", "Zed"],
    });
    expect(tasks.wakes.map((w) => w.taskId)).toEqual([theo.id]);
    expect(result.text).toBe(
      `Posted. Woken now: @Theo. Woken when their current turn ends: @Busy. Not woken, because their task has not started (they read the room when it starts): @Fresh. Not woken, because the room paused itself (@Zed was woken ${ROOM_MAX_WAKES_PER_HOUR} times in the last hour.): @Zed. Carry on with your task.`,
    );
  });

  test("tells the agent when the room is paused", async () => {
    const { mira, room } = team();
    rooms.pause(room.id, "Paused by the user.", "user");
    const result = await call(await connect(keyOf(mira.id)), "room_post", {
      text: "hi",
      to: ["Theo"],
    });
    expect(result.text).toContain("The room is paused (Paused by the user.), so nobody was woken.");
    expect(tasks.wakes).toEqual([]);
  });
});

describe("room_read and room_members", () => {
  test("room_read returns unread messages fenced, then nothing", async () => {
    const { mira, room } = team();
    rooms.postFromUser(room.id, "first");
    rooms.postFromUser(room.id, "second");
    const client = await connect(keyOf(mira.id));
    const read = await call(client, "room_read", {});
    expect(read.text).toMatch(
      /--- BEGIN room messages [0-9a-f]{8} ---\n\[\d\d:\d\d\] the user: first\n/,
    );
    expect(read.text).toContain("the user: second\n--- END room messages");
    expect((await call(client, "room_read", {})).text).toBe(
      'No unread messages in the room "Team".',
    );
  });

  test("room_members shows a teammate's branch only in the same project", async () => {
    const { mira, theo } = team();
    const client = await connect(keyOf(mira.id));
    kit.db.query("UPDATE tasks SET branch = 'feature/tests' WHERE id = ?1").run(theo.id);
    expect((await call(client, "room_members", {})).text).toContain("feature/tests");
    const other = "projecttests";
    kit.db
      .query("INSERT INTO projects (id, name, path, created_at) VALUES (?1, 'Other', 'other', 1)")
      .run(other);
    kit.db.query("UPDATE tasks SET project_id = ?1 WHERE id = ?2").run(other, theo.id);
    expect((await call(client, "room_members", {})).text).not.toContain("feature/tests");
  });

  test("room_members lists the teammates and marks the caller", async () => {
    const { mira } = team();
    const result = await call(await connect(keyOf(mira.id)), "room_members", {});
    const parsed = JSON.parse(result.text) as { room: string; members: Record<string, unknown>[] };
    expect(parsed.room).toBe("Team");
    expect(parsed.members).toEqual([
      {
        handle: "Mira",
        you: true,
        agent: "Mira",
        task: "Work of Mira",
        status: "working",
        activity: null,
      },
      { handle: "Theo", agent: "Theo", task: "Work of Theo", status: "working", activity: null },
    ]);
  });
});

describe("ask_user and set_status", () => {
  test("ask_user waits for the user's answer, past the idle timeout", async () => {
    const solo = kit.task("Solo");
    const client = await connect(keyOf(solo.id));
    const pending = call(client, "ask_user", {
      question: "Which branch?",
      options: ["main", "dev"],
    });
    while (sessions.questions.length === 0) await Bun.sleep(5);
    const [question] = sessions.questions;
    // Longer than the server's idle timeout (1 s, checked every 4 s by Bun): the call must
    // still get its answer.
    await Bun.sleep(5_500);
    expect(question).toMatchObject({
      sessionId: kit.sessionOf(solo.id).session.id,
      text: "Which branch?",
      options: ["main", "dev"],
    });
    question?.answer("dev, please");
    expect(await pending).toEqual({ text: "The user answered: dev, please", isError: false });
  }, 20_000);

  test("a call that waits sends progress, which keeps an engine that gives up on silence waiting", async () => {
    const quick = serve(kit.bus, mcpRoutes({ db: kit.db, registry, progressEveryMs: 50 }));
    try {
      const solo = kit.task("Solo");
      const client = new Client({ name: "test-engine", version: "1.0.0" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${quick.url}/mcp/${keyOf(solo.id)}`)),
      );
      clients.push(client);
      const progress: number[] = [];
      const pending = client.callTool(
        { name: "ask_user", arguments: { question: "Ok?" } },
        undefined,
        {
          onprogress: (p) => progress.push(p.progress),
        },
      );
      while (progress.length < 3) await Bun.sleep(10);
      sessions.questions[0]?.answer("yes");
      await pending;
      expect(progress.slice(0, 3)).toEqual([1, 2, 3]);
      // Without a progress token (the client asked for none), the call stays quiet.
      const quiet = await connect(keyOf(solo.id));
      const answered = call(quiet, "ask_user", { question: "Again?" });
      while (sessions.questions.length < 2) await Bun.sleep(5);
      sessions.questions[1]?.answer("no");
      expect((await answered).text).toBe("The user answered: no");
    } finally {
      await quick.stop();
    }
  });

  test("ask_user reports a withdrawn question and bad input", async () => {
    const solo = kit.task("Solo");
    const client = await connect(keyOf(solo.id));
    const pending = call(client, "ask_user", { question: "Ok?" });
    while (sessions.questions.length === 0) await Bun.sleep(5);
    sessions.questions[0]?.cancel("the turn was stopped");
    expect(await pending).toEqual({
      text: "The user did not answer during this call: the turn was stopped",
      isError: true,
    });
    const tooMany = await call(client, "ask_user", {
      question: "Pick",
      options: Array.from({ length: 11 }, (_, i) => `o${i}`),
    });
    expect(tooMany.isError).toBe(true);
    expect(tooMany.text).toContain("options");
  });

  test("set_status sets one clean line", async () => {
    const solo = kit.task("Solo");
    const client = await connect(keyOf(solo.id));
    expect(await call(client, "set_status", { text: "  Reading\nthe parser " })).toEqual({
      text: "Status updated.",
      isError: false,
    });
    // A character the card cannot show is refused; a Persian word keeps its ZWNJ.
    expect(await call(client, "set_status", { text: "Reading\u200b" })).toEqual({
      text: "Remove the invisible character U+200B (zero width space) at position 8.",
      isError: true,
    });
    const persian = "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645";
    await call(client, "set_status", { text: persian });
    expect(tasks.statuses).toEqual([
      { taskId: solo.id, text: "Reading the parser" },
      { taskId: solo.id, text: persian },
    ]);
    const long = await call(client, "set_status", { text: "x".repeat(121) });
    expect(long.isError).toBe(true);
    expect((await call(client, "set_status", { text: "\u200b\u200b" })).isError).toBe(true);
  });
});

describe("errors inside tools", () => {
  test("an unexpected error is logged and the agent gets a plain message", async () => {
    registry.add(
      "crew",
      defineTool({
        name: "explode",
        description: "x",
        input: z.object({}),
        run() {
          throw new Error("token=abc123 at /Users/someone");
        },
      }),
    );
    registry.add(
      "crew",
      defineTool({
        name: "refuse",
        description: "x",
        input: z.object({}),
        run() {
          throw new ToolError("Finish the review first.");
        },
      }),
    );
    const client = await connect(keyOf(kit.task("Solo").id));
    const logged: unknown[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => logged.push(args);
    try {
      const exploded = await call(client, "explode", {});
      expect(exploded.isError).toBe(true);
      expect(exploded.text).not.toContain("abc123");
      expect(logged).toHaveLength(1);
    } finally {
      console.error = error;
    }
    expect(await call(client, "refuse", {})).toEqual({
      text: "Finish the review first.",
      isError: true,
    });
  });
});

describe("mcpServersFor", () => {
  test("lists the built-in server with the session's key, then the enabled connections", () => {
    const solo = kit.task("Solo");
    connections.create({
      name: "Git Hub!",
      transport: "http",
      enabled: true,
      config: { url: "https://mcp.example.com/x", headers: { Authorization: "Bearer s3cret" } },
    });
    connections.create({
      name: "crew",
      transport: "stdio",
      enabled: true,
      config: { command: "npx", args: ["server"], env: { KEY: "v" } },
    });
    connections.create({
      name: "Off",
      transport: "stdio",
      enabled: false,
      config: { command: "off", args: [], env: {} },
    });
    const serversFor = createMcpServersFor({ db: kit.db, baseUrl: () => served.url, connections });
    expect(serversFor(kit.sessionOf(solo.id).session)).toEqual([
      { name: "crew", transport: "http", url: `${served.url}/mcp/${keyOf(solo.id)}` },
      { name: "crew-2", transport: "stdio", command: "npx", args: ["server"], env: { KEY: "v" } },
      {
        name: "git-hub",
        transport: "http",
        url: "https://mcp.example.com/x",
        headers: { Authorization: "Bearer s3cret" },
      },
    ]);
  });
});

describe("a call the engine gives up on", () => {
  test("the tool's signal fires when the engine cancels the call or drops the connection", async () => {
    const aborted: string[] = [];
    registry.add(
      "crew",
      defineTool({
        name: "wait",
        description: "Waits until the caller gives up.",
        input: z.object({ label: z.string() }),
        run: (input, ctx) =>
          new Promise<string>((resolve) => {
            ctx.signal.addEventListener("abort", () => {
              aborted.push(input.label);
              resolve("gone");
            });
          }),
      }),
    );
    const key = keyOf(kit.task("Mira").id);

    const client = await connect(key);
    const giveUp = new AbortController();
    const call = client
      .callTool({ name: "wait", arguments: { label: "cancelled" } }, undefined, {
        signal: giveUp.signal,
      })
      .catch(() => "rejected");
    await Bun.sleep(100);
    giveUp.abort();
    expect(await call).toBe("rejected");

    const drop = new AbortController();
    const raw = fetch(`${served.url}/mcp/${key}`, {
      method: "POST",
      signal: drop.signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: { name: "wait", arguments: { label: "dropped" } },
      }),
    }).then(
      (res) => res.body?.getReader().read(),
      () => "dropped",
    );
    await Bun.sleep(100);
    drop.abort();
    await raw.catch(() => "dropped");

    const deadline = Date.now() + 3_000;
    while (aborted.length < 2 && Date.now() < deadline) await Bun.sleep(10);
    expect(aborted.sort()).toEqual(["cancelled", "dropped"]);
  });

  test("ask_user withdraws its question when the engine gives up", async () => {
    const client = await connect(keyOf(kit.task("Solo").id));
    const giveUp = new AbortController();
    const call = client
      .callTool({ name: "ask_user", arguments: { question: "Which?" } }, undefined, {
        signal: giveUp.signal,
      })
      .catch(() => "rejected");
    while (sessions.questions.length === 0) await Bun.sleep(5);
    giveUp.abort();
    expect(await call).toBe("rejected");
    const deadline = Date.now() + 3_000;
    while (sessions.withdrawn.length === 0 && Date.now() < deadline) await Bun.sleep(10);
    expect(sessions.withdrawn).toEqual(["Which?"]);
  });
});

test("review 10: MCP room writes reject stale observations and require a revision", async () => {
  const { mira, room } = team();
  const client = await connect(keyOf(mira.id));
  rooms.postFromUser(room.id, "Unread message");
  rooms.pause(room.id, "Changed elsewhere", "user");
  for (const name of ["room_post", "room_read"]) {
    const fields = name === "room_post" ? { text: "Stale message" } : {};
    const stale = await call(client, name, { ...fields, expectedRevision: room.revision });
    expect(stale.isError).toBe(true);
    expect(stale.text).toContain("This changed since you opened it. Reload to see the latest.");
    const missing = await client.callTool({ name, arguments: fields });
    expect(missing.isError).toBe(true);
  }
  expect(
    rooms.get(room.id).members.find((member) => member.taskId === mira.id)?.lastReadMessageId,
  ).toBe(0);
  expect(rooms.messages(room.id, { limit: 10 }).messages.map((message) => message.text)).toEqual([
    "Unread message",
  ]);
});
