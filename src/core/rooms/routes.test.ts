import { afterEach, beforeEach, expect, test } from "bun:test";
import type { RoomMessage, RoomMessagesPage, RoomWithMembers } from "@shared/contracts";
import { createRoomService, type Rooms } from "./rooms";
import { roomRoutes } from "./routes";
import { FakeSessions, FakeTasks, type Kit, openKit, type Served, serve } from "./test-kit";

let kit: Kit;
let tasks: FakeTasks;
let rooms: Rooms;
let served: Served;

beforeEach(() => {
  kit = openKit();
  tasks = new FakeTasks();
  rooms = createRoomService({ db: kit.db, bus: kit.bus, tasks, sessions: new FakeSessions() });
  served = serve(kit.bus, roomRoutes({ rooms }));
});

afterEach(async () => {
  await served.stop();
  rooms.dispose();
  kit.close();
});

const send = (path: string, body: Record<string, unknown>) => {
  const target = /^\/api\/rooms\/([^/]+)\/(members|messages|pause|resume)$/.exec(path);
  if (target && !("expectedRevision" in body))
    body = {
      ...body,
      expectedRevision: rooms.list().find((room) => room.id === target[1])?.revision ?? 1,
    };
  return served.api(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
};

test("the rooms routes create, add, post, page, pause and resume", async () => {
  const mira = kit.task("Mira");
  const theo = kit.task("Theo");

  const created = await send("/api/rooms", { name: "Team", taskIds: [mira.id] });
  expect(created.status).toBe(201);
  const room = (await created.json()) as RoomWithMembers;
  expect(room.members.map((m) => m.handle)).toEqual(["Mira"]);

  const added = await send(`/api/rooms/${room.id}/members`, { taskId: theo.id });
  expect(added.status).toBe(201);
  expect(((await added.json()) as RoomWithMembers).members.map((m) => m.handle)).toEqual([
    "Mira",
    "Theo",
  ]);

  const posted = await send(`/api/rooms/${room.id}/messages`, { text: "@Theo start please" });
  expect(posted.status).toBe(201);
  expect(((await posted.json()) as RoomMessage).mentions).toEqual([theo.id]);
  await Bun.sleep(0);
  expect(tasks.wakes.map((w) => w.taskId)).toEqual([theo.id]);

  const page = (await (
    await served.api(`/api/rooms/${room.id}/messages?limit=10`)
  ).json()) as RoomMessagesPage;
  expect(page.messages.map((m) => m.text)).toEqual(["@Theo start please"]);

  const paused = (await (await send(`/api/rooms/${room.id}/pause`, {})).json()) as RoomWithMembers;
  expect(paused).toMatchObject({
    paused: true,
    pauseReason: "Paused by the user.",
    pauseKind: "user",
  });
  const resumed = (await (
    await send(`/api/rooms/${room.id}/resume`, {})
  ).json()) as RoomWithMembers;
  expect(resumed.paused).toBe(false);

  const list = (await (await served.api("/api/rooms")).json()) as RoomWithMembers[];
  expect(list.map((r) => r.id)).toEqual([room.id]);
});

test("the rooms routes answer clear errors", async () => {
  const mira = kit.task("Mira");
  const room = rooms.createWithMembers({ name: "Team", taskIds: [mira.id] });

  expect((await fetch(`${served.url}/api/rooms`)).status).toBe(401);
  expect((await send("/api/rooms/unknown0000/messages", { text: "x" })).status).toBe(404);
  expect((await send("/api/rooms/../x/messages", { text: "x" })).status).toBe(404);
  const empty = await send(`/api/rooms/${room.id}/messages`, { text: "" });
  expect(empty.status).toBe(400);
  const hidden = await send(`/api/rooms/${room.id}/messages`, { text: "@Mira go\u200b" });
  expect(hidden.status).toBe(400);
  expect(await hidden.text()).toContain("U+200B");
  const busy = await send(`/api/rooms/${room.id}/members`, { taskId: mira.id });
  expect(busy.status).toBe(409);
  expect(((await busy.json()) as { error: string }).error).toContain("already in this room");
  const badHandle = await send(`/api/rooms/${room.id}/members`, {
    taskId: kit.task("Theo").id,
    handle: "two words",
  });
  expect(badHandle.status).toBe(400);
});

test("review 10: stale and missing room revisions refuse every user write without effects", async () => {
  const first = kit.task("First");
  const second = kit.task("Second");
  const room = rooms.createWithMembers({ name: "Consent", taskIds: [first.id] });
  const revision = room.revision;
  rooms.addMember(room.id, second.id);
  const current = rooms.get(room.id);
  const third = kit.task("Third");
  for (const [action, fields] of [
    ["pause", { reason: "Stale pause" }],
    ["resume", {}],
    ["members", { taskId: third.id }],
    ["messages", { text: "Stale post" }],
  ] as const) {
    const refused = await send(`/api/rooms/${room.id}/${action}`, {
      ...fields,
      expectedRevision: revision,
    });
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain(
      "This changed since you opened it. Reload to see the latest.",
    );
    const missing = await served.api(`/api/rooms/${room.id}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fields),
    });
    expect(missing.status).toBe(400);
  }
  expect(rooms.get(room.id)).toEqual(current);
  expect(rooms.messages(room.id, { limit: 100 }).messages).toHaveLength(0);
  expect(tasks.wakes).toHaveLength(0);
});

test("remove member requires the shown revision and preserves messages and task status", async () => {
  const task = kit.task("Mira");
  const room = rooms.createWithMembers({ name: "Team", taskIds: [task.id] });
  rooms.postFromUser(room.id, "History stays");
  const remove = (body: Record<string, unknown>) =>
    served.api(`/api/rooms/${room.id}/members/${task.id}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  expect((await remove({})).status).toBe(400);
  rooms.pause(room.id, "Changed", "user");
  expect((await remove({ expectedRevision: room.revision })).status).toBe(409);
  expect(rooms.get(room.id).members).toHaveLength(1);
  const current = rooms.get(room.id);
  const response = await remove({ expectedRevision: current.revision });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ members: [], revision: current.revision + 1 });
  expect(kit.db.query("SELECT room_id, status FROM tasks WHERE id = ?1").get(task.id)).toEqual({
    room_id: null,
    status: task.status,
  });
  expect(rooms.messages(room.id, { limit: 10 }).messages.map((message) => message.text)).toEqual([
    "History stays",
  ]);
  expect(() =>
    rooms.post(room.id, {
      sender: "agent",
      senderTaskId: task.id,
      mentions: [],
      text: "Removed",
      depth: 0,
    }),
  ).toThrow("Only a member");
});
