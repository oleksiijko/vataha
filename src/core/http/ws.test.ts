import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import {
  agentSchema,
  newTaskSchema,
  type ServerFrame,
  serverFrameSchema,
  WS_UNAUTHORIZED,
} from "@shared/contracts";
import { newId } from "@shared/ids";
import { createProject } from "../tasks/projects";
import { makeTempDir, startTestCore, type TestCore } from "../testing";

/** A test client that records every frame it receives. */
class Client {
  readonly frames: ServerFrame[] = [];
  readonly closed: Promise<number>;
  private readonly ws: WebSocket;
  private waiters: Array<() => void> = [];

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.onmessage = (event) => {
      this.frames.push(serverFrameSchema.parse(JSON.parse(String(event.data))));
      for (const wake of this.waiters.splice(0)) wake();
    };
    this.closed = new Promise((resolve) => {
      this.ws.onclose = (event) => resolve(event.code);
    });
  }

  opened(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new Error("WebSocket failed to open"));
    });
  }

  send(frame: unknown): void {
    this.ws.send(typeof frame === "string" ? frame : JSON.stringify(frame));
  }

  /** Resolves with the first frame (received so far or later) that matches. */
  async next(t: ServerFrame["t"], timeoutMs = 2_000): Promise<ServerFrame> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.frames.find((f) => f.t === t);
      if (found) return found;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`No "${t}" frame within ${timeoutMs} ms`);
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, left);
      });
    }
  }

  close(): void {
    this.ws.close();
  }
}

describe("WebSocket hub", () => {
  let core: TestCore;
  let url: string;
  beforeAll(async () => {
    core = await startTestCore();
    url = `${core.url.replace("http", "ws")}/ws`;
  });
  afterAll(() => core.dispose());

  async function authedClient(): Promise<Client> {
    const client = new Client(url);
    await client.opened();
    client.send({ t: "auth", token: core.token });
    await client.next("ready");
    return client;
  }

  /** Lets frames already sent by the server arrive before asserting their absence. */
  const settle = async (client: Client) => {
    client.send({ t: "watch", sessionId: newId() });
    await Bun.sleep(50);
  };

  test("authenticates with the first frame and gets global events", async () => {
    const client = await authedClient();
    const projectId = newId();
    core.bus.emit("project.removed", { projectId });
    expect(await client.next("project.removed")).toEqual({ t: "project.removed", projectId });
    client.close();
  });

  test("a task watch is acknowledged before events, follows new sessions, and can be removed", async () => {
    const folder = makeTempDir();
    const watcher = await authedClient();
    const other = await authedClient();
    try {
      const project = createProject(
        { db: core.db, bus: core.bus, dataDir: core.config.dataDir },
        { path: folder },
      );
      const response = await core.api("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Watcher", engineId: "fake" }),
      });
      const agent = agentSchema.parse(await response.json());
      const task = await core.services.tasks.create(
        newTaskSchema.parse({ projectId: project.id, agentId: agent.id, prompt: "Watch me" }),
      );
      watcher.send({ t: "watch.task", taskId: task.id, watchId: newId() });
      expect(await watcher.next("task.watched")).toMatchObject({ taskId: task.id });
      // Both sessions are created after the watch, as on first start and an Agent takeover.
      for (const delta of ["first", "replacement"]) {
        const session = core.services.sessions.create({
          kind: "task",
          taskId: task.id,
          engineId: "fake",
          cwd: folder,
          model: null,
          engineMode: null,
          autonomy: "ask",
          role: "crew",
          preamble: null,
        });
        watcher.frames.length = 0;
        core.bus.emit("item.delta", { sessionId: session.id, itemId: newId(), delta });
        expect(await watcher.next("task.event")).toMatchObject({
          taskId: task.id,
          event: { t: "item.delta", delta },
        });
      }
      expect(other.frames.some((frame) => frame.t === "task.event")).toBe(false);
      watcher.send({ t: "unwatch.task", taskId: task.id });
      // Acknowledgement on the same socket proves the preceding unwatch was processed.
      watcher.send({ t: "watch.task", taskId: newId(), watchId: newId() });
      await watcher.next("task.watched");
      const session = core.services.sessions.create({
        kind: "task",
        taskId: task.id,
        engineId: "fake",
        cwd: folder,
        model: null,
        engineMode: null,
        autonomy: "ask",
        role: "crew",
        preamble: null,
      });
      watcher.frames.length = 0;
      core.bus.emit("item.delta", { sessionId: session.id, itemId: newId(), delta: "hidden" });
      watcher.send({ t: "watch.task", taskId: newId(), watchId: newId() });
      await watcher.next("task.watched");
      expect(watcher.frames.some((frame) => frame.t === "task.event")).toBe(false);
    } finally {
      watcher.close();
      other.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("a wrong token, or any other first frame, closes the socket", async () => {
    const wrong = new Client(url);
    await wrong.opened();
    wrong.send({ t: "auth", token: "0".repeat(64) });
    expect(await wrong.closed).toBe(WS_UNAUTHORIZED);
    expect(wrong.frames).toEqual([{ t: "error", error: "Missing or wrong token" }]);

    const early = new Client(url);
    await early.opened();
    early.send({ t: "watch", sessionId: newId() });
    expect(await early.closed).toBe(WS_UNAUTHORIZED);
  });

  test("events never reach an unauthenticated socket", async () => {
    const silent = new Client(url);
    await silent.opened();
    core.bus.emit("project.removed", { projectId: newId() });
    await Bun.sleep(50);
    expect(silent.frames).toEqual([]);
    silent.close();
  });

  test("session events go only to clients watching that session", async () => {
    const watcher = await authedClient();
    const other = await authedClient();
    const sessionId = newId();
    watcher.send({ t: "watch", sessionId });
    await settle(watcher);

    core.bus.emit("item.delta", { sessionId, itemId: newId(), delta: "Hel" });
    expect(await watcher.next("item.delta")).toMatchObject({ sessionId, delta: "Hel" });
    await settle(other);
    expect(other.frames.some((f) => f.t === "item.delta")).toBe(false);

    watcher.send({ t: "unwatch", sessionId });
    await settle(watcher);
    core.bus.emit("item.delta", { sessionId, itemId: newId(), delta: "lo" });
    await settle(watcher);
    expect(watcher.frames.filter((f) => f.t === "item.delta")).toHaveLength(1);

    watcher.close();
    other.close();
  });

  test("an unreadable frame after auth is answered, not fatal", async () => {
    const client = await authedClient();
    client.send("not json");
    expect(await client.next("error")).toEqual({ t: "error", error: "Unreadable frame" });
    core.bus.emit("engine.removed", { engineId: "custom" });
    expect(await client.next("engine.removed")).toBeDefined();
    client.close();
  });

  test("a page on another origin cannot open the socket", async () => {
    const handshake = (origin: string) =>
      fetch(`${core.url}/ws`, {
        headers: {
          Origin: origin,
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
        },
      });
    expect((await handshake(core.url)).status).toBe(101);
    expect((await handshake("https://evil.example")).status).toBe(403);
  });
});
