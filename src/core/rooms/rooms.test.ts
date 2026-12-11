import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { transaction } from "../db/db";
import { getTask } from "../db/rows";
import { HttpError } from "../http/server";
import {
  createRoomService,
  handleFromName,
  parseMentions,
  type Rooms,
  uniqueHandle,
} from "./rooms";
import { FakeSessions, FakeTasks, type Kit, openKit } from "./test-kit";

let kit: Kit;
let tasks: FakeTasks;
let sessions: FakeSessions;
let rooms: Rooms;

beforeEach(() => {
  kit = openKit();
  tasks = new FakeTasks();
  sessions = new FakeSessions();
  rooms = createRoomService({ db: kit.db, bus: kit.bus, tasks, sessions });
});

afterEach(() => {
  rooms.dispose();
  kit.close();
});

const status = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof HttpError) return error.status;
    throw error;
  }
  return 200;
};

describe("handles", () => {
  test("come from the agent's name", () => {
    expect(handleFromName("Mira")).toBe("Mira");
    expect(handleFromName("  Code  Reviewer ")).toBe("Code-Reviewer");
    expect(handleFromName("Ann (QA)!")).toBe("Ann-QA");
    expect(handleFromName("!!!")).toBe("agent");
    expect(handleFromName("x".repeat(60))).toHaveLength(40);
  });

  test("are made unique without regard to case", () => {
    expect(uniqueHandle("Mira", [])).toBe("Mira");
    expect(uniqueHandle("Mira", ["mira"])).toBe("Mira-2");
    expect(uniqueHandle("Mira", ["MIRA", "mira-2"])).toBe("Mira-3");
    expect(uniqueHandle("x".repeat(40), ["x".repeat(40)])).toBe(`${"x".repeat(38)}-2`);
  });

  test("are cut by characters, never in the middle of one", () => {
    const astral = "\u{20000}"; // a CJK letter outside the Basic Multilingual Plane
    const long = handleFromName(`${"a".repeat(39)}${astral}b`);
    expect([...long]).toHaveLength(40);
    expect(long.endsWith(astral)).toBe(true);
    const unique = uniqueHandle(astral.repeat(40), [astral.repeat(40)]);
    expect(unique).toBe(`${astral.repeat(38)}-2`);
    const task = kit.task(`${"a".repeat(39)}${astral}b`);
    const room = rooms.createWithMembers({ name: "Team", taskIds: [task.id] });
    expect(room.members[0]?.handle).toBe(long);
  });

  test("two tasks of one agent get distinct handles", () => {
    const a = kit.task("Reviewer");
    const b = kit.task("Reviewer");
    const room = rooms.createWithMembers({ name: "Team", taskIds: [a.id, b.id] });
    expect(room.members.map((m) => m.handle).sort()).toEqual(["Reviewer", "Reviewer-2"]);
  });

  test("a chosen handle that clashes is refused", () => {
    const a = kit.task("Mira");
    const b = kit.task("Theo");
    const room = rooms.createWithMembers({ name: "Team", taskIds: [a.id] });
    expect(status(() => rooms.addMember(room.id, b.id, "MIRA"))).toBe(409);
    expect(status(() => rooms.join(room.id, b.id, "bad handle"))).toBe(400);
    expect(rooms.addMember(room.id, b.id, "theo_2").members).toHaveLength(2);
  });
});

describe("rooms", () => {
  test("create, list and get", () => {
    const empty = rooms.create("Empty");
    expect(rooms.get(empty.id)).toMatchObject({ name: "Empty", paused: false, members: [] });
    const a = kit.task("Mira");
    const team = rooms.createWithMembers({ name: "Team", taskIds: [a.id] });
    expect(
      rooms
        .list()
        .map((r) => r.name)
        .sort(),
    ).toEqual(["Empty", "Team"]);
    expect(team.members[0]).toMatchObject({ taskId: a.id, handle: "Mira", lastReadMessageId: 0 });
    expect(getTask(kit.db, a.id)?.roomId).toBe(team.id);
    expect(status(() => rooms.get("nope"))).toBe(404);
    const updated = kit.frames.filter((f) => f.t === "room.updated");
    expect(updated.length).toBeGreaterThanOrEqual(2);
    expect(kit.frames.some((f) => f.t === "task.updated" && f.task.roomId === team.id)).toBe(true);
  });

  test("a task joins one room; archived tasks cannot join", () => {
    const a = kit.task("Mira");
    const first = rooms.createWithMembers({ name: "One", taskIds: [a.id] });
    const second = rooms.create("Two");
    expect(status(() => rooms.addMember(second.id, a.id))).toBe(409);
    expect(status(() => rooms.addMember(first.id, a.id))).toBe(409);
    const old = kit.task("Old", { archived: true });
    expect(status(() => rooms.addMember(second.id, old.id))).toBe(409);
    expect(status(() => rooms.addMember(second.id, "missing0000"))).toBe(404);
  });

  test("a failing member leaves nothing behind when creating a room", () => {
    const a = kit.task("Mira");
    const old = kit.task("Old", { archived: true });
    expect(status(() => rooms.createWithMembers({ name: "Team", taskIds: [a.id, old.id] }))).toBe(
      409,
    );
    expect(rooms.list()).toEqual([]);
    expect(getTask(kit.db, a.id)?.roomId).toBeNull();
  });

  test("messages are paged newest last", () => {
    const room = rooms.create("Team");
    for (let i = 1; i <= 5; i++) rooms.postFromUser(room.id, `message ${i}`);
    const last = rooms.messages(room.id, { limit: 2 });
    expect(last.messages.map((m) => m.text)).toEqual(["message 4", "message 5"]);
    expect(last.hasMore).toBe(true);
    const before = rooms.messages(room.id, { limit: 10, before: last.messages[0]?.id });
    expect(before.messages.map((m) => m.text)).toEqual(["message 1", "message 2", "message 3"]);
    expect(before.hasMore).toBe(false);
  });
});

describe("mentions", () => {
  test("@handle names members, case-insensitively, once each", () => {
    const handles = new Map([
      ["t1", "Mira"],
      ["t2", "Code-Reviewer"],
    ]);
    expect(parseMentions("@mira and @Code-Reviewer, then @MIRA again", handles)).toEqual([
      "t1",
      "t2",
    ]);
    expect(parseMentions("mail mira@example.com or x@mira", handles)).toEqual([]);
    expect(parseMentions("(@Mira) @nobody", handles)).toEqual(["t1"]);
    expect(parseMentions("@Code-Reviewer.", handles)).toEqual(["t2"]);
  });

  test("a user post stores who it names and emits room.message", () => {
    const a = kit.task("Mira");
    const b = kit.task("Theo");
    const room = rooms.createWithMembers({ name: "Team", taskIds: [a.id, b.id] });
    const message = rooms.postFromUser(room.id, "@Theo please check");
    expect(message).toMatchObject({
      sender: "user",
      senderTaskId: null,
      mentions: [b.id],
      depth: 0,
    });
    expect(kit.frames.some((f) => f.t === "room.message" && f.message.id === message.id)).toBe(
      true,
    );
  });

  test("an agent cannot name itself or non-members, and must be a member to post", () => {
    const a = kit.task("Mira");
    const b = kit.task("Theo");
    const outsider = kit.task("Zed");
    const room = rooms.createWithMembers({ name: "Team", taskIds: [a.id, b.id] });
    const message = rooms.post(room.id, {
      sender: "agent",
      senderTaskId: a.id,
      text: "hi",
      mentions: [a.id, b.id, outsider.id],
      depth: 2,
    });
    expect(message.mentions).toEqual([b.id]);
    expect(message.depth).toBe(2);
    expect(
      status(() =>
        rooms.post(room.id, {
          sender: "agent",
          senderTaskId: outsider.id,
          text: "x",
          mentions: [],
          depth: 0,
        }),
      ),
    ).toBe(403);
  });
});

describe("unread", () => {
  test("read returns other members' messages oldest first and marks them read", () => {
    const a = kit.task("Mira", { session: false });
    const b = kit.task("Theo", { session: false });
    const room = rooms.createWithMembers({ name: "Team", taskIds: [a.id, b.id] });
    rooms.postFromUser(room.id, "one");
    rooms.post(room.id, {
      sender: "agent",
      senderTaskId: a.id,
      text: "from Mira",
      mentions: [],
      depth: 0,
    });
    rooms.postFromUser(room.id, "two");

    expect(rooms.read(room.id, a.id).map((m) => m.text)).toEqual(["one", "two"]);
    expect(rooms.read(room.id, a.id)).toEqual([]);
    expect(rooms.read(room.id, b.id).map((m) => m.text)).toEqual(["one", "from Mira", "two"]);

    rooms.postFromUser(room.id, "three");
    expect(rooms.read(room.id, a.id).map((m) => m.text)).toEqual(["three"]);
    const member = rooms.get(room.id).members.find((m) => m.taskId === a.id);
    expect(member?.lastReadMessageId).toBe(rooms.messages(room.id, { limit: 1 }).messages[0]?.id);
  });

  test("readWithin returns the oldest within the caps and leaves the rest unread", () => {
    const a = kit.task("Mira", { session: false });
    const room = rooms.createWithMembers({ name: "Team", taskIds: [a.id] });
    for (let i = 1; i <= 5; i++) rooms.postFromUser(room.id, `m${i}`);
    const first = rooms.readWithin(room.id, a.id, { messages: 2, bytes: 8192 });
    expect(first.messages.map((m) => m.text)).toEqual(["m1", "m2"]);
    expect(first.omitted).toBe(3);
    expect(rooms.read(room.id, a.id).map((m) => m.text)).toEqual(["m3", "m4", "m5"]);
  });

  test("a non-member cannot read", () => {
    const a = kit.task("Mira");
    const room = rooms.create("Team");
    expect(status(() => rooms.read(room.id, a.id))).toBe(403);
  });
});

test("review 10: room revisions cover membership, read marks, fields and cascade deletion atomically", () => {
  const member = kit.task("Revision member");
  const room = rooms.create("Revision room");
  expect(room.revision).toBe(1);
  rooms.join(room.id, member.id, "Member");
  expect(rooms.get(room.id).revision).toBe(2);
  rooms.postFromUser(room.id, "Read this");
  rooms.read(room.id, member.id);
  expect(rooms.get(room.id).revision).toBe(3);
  rooms.pause(room.id, "Review pause", "user");
  expect(rooms.get(room.id).revision).toBe(4);
  rooms.resume(room.id);
  expect(rooms.get(room.id).revision).toBe(5);
  expect(() =>
    transaction(kit.db, () => {
      kit.db.query("UPDATE rooms SET name = 'Rolled back' WHERE id = ?1").run(room.id);
      expect(rooms.get(room.id).revision).toBe(6);
      throw new Error("rollback proof");
    }),
  ).toThrow("rollback proof");
  expect(rooms.get(room.id)).toMatchObject({ name: "Revision room", revision: 5 });
  kit.db.query("UPDATE room_members SET handle = 'Renamed' WHERE task_id = ?1").run(member.id);
  expect(rooms.get(room.id).revision).toBe(6);
  kit.db.query("DELETE FROM tasks WHERE id = ?1").run(member.id);
  expect(rooms.get(room.id)).toMatchObject({ revision: 7, members: [] });
});
