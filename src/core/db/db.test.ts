import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { newId } from "@shared/ids";
import { makeTempDir } from "../testing";
import {
  type Db,
  MIGRATIONS_DIR,
  migrate,
  openDatabase,
  readMigrations,
  resolveDataDir,
  transaction,
} from "./db";
import { getTask, insertRow, itemToRow } from "./rows";

const dirs: string[] = [];
const dbs: Db[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = makeTempDir();
  dirs.push(dir);
  return dir;
}

function open(dataDir: string, migrationsDir?: string): Db {
  const db = openDatabase(dataDir, migrationsDir);
  dbs.push(db);
  return db;
}

const tableNames = (db: Db) =>
  db
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    )
    .all()
    .map((row) => row.name);

describe("migrations", () => {
  test("a fresh database gets every table and records each migration once", () => {
    const db = open(tempDir());
    expect(tableNames(db)).toEqual(
      expect.arrayContaining(["projects", "agents", "tasks", "sessions", "turns", "items"]),
    );
    const applied = db.query<{ name: string }, []>("SELECT name FROM _migrations").all();
    const names = readMigrations(MIGRATIONS_DIR).map((m) => m.name);
    expect(applied.map((row) => row.name)).toEqual(names);
  });

  test("the shipped migrations are unique, in order, and include the known ones", () => {
    const names = readMigrations(MIGRATIONS_DIR).map((m) => m.name);
    const ids = names.map((name) => name.slice(0, 3));
    expect(names[0]).toBe("001_init.sql");
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
    for (const name of names) expect(name).toMatch(/^\d{3}_[a-z0-9_]+\.sql$/);
    expect(names).toEqual(
      expect.arrayContaining([
        "001_init.sql",
        "010_session_launch.sql",
        "020_task_workspace.sql",
        "021_task_events.sql",
        "030_room_wakes.sql",
      ]),
    );
  });

  test("065 gives rooms paused before it a pause kind from their reason", () => {
    const before = join(tempDir(), "migrations");
    mkdirSync(before);
    for (const { name } of readMigrations(MIGRATIONS_DIR).filter((m) => m.name < "065")) {
      copyFileSync(join(MIGRATIONS_DIR, name), join(before, name));
    }
    const db = open(tempDir(), before);
    const room = db.query(
      "INSERT INTO rooms (id, name, paused, pause_reason, created_at) VALUES (?1, ?1, ?2, ?3, 0)",
    );
    room.run("rom000000001", 1, "Agents woke each other 6 times in a row without you.");
    room.run("rom000000002", 1, "@Wren-2 was woken 12 times in the last hour.");
    room.run("rom000000003", 1, "Waiting for the release.");
    room.run("rom000000004", 0, null);
    migrate(db, MIGRATIONS_DIR);
    const kinds = db
      .query<{ pause_kind: string | null }, []>("SELECT pause_kind FROM rooms ORDER BY id")
      .all()
      .map((row) => row.pause_kind);
    expect(kinds).toEqual(["wake-limit", "wake-limit", "user", null]);
  });

  test.each([false, true])(
    "095–097 initialize old conversations and sanitize triage (later migrations applied: %s)",
    (laterMigrationsApplied) => {
      const before = join(tempDir(), "migrations");
      mkdirSync(before);
      for (const { name } of readMigrations(MIGRATIONS_DIR).filter(
        (migration) => migration.id < 95 || (laterMigrationsApplied && migration.id > 97),
      )) {
        copyFileSync(join(MIGRATIONS_DIR, name), join(before, name));
      }
      const db = open(tempDir(), before);
      // This fixture must use the old schema even as the current seeders gain columns.
      const projectId = newId();
      const taskId = newId();
      const sessionId = newId();
      insertRow(db, "projects", { id: projectId, name: "Legacy", path: tempDir(), created_at: 1 });
      insertRow(db, "tasks", {
        id: taskId,
        project_id: projectId,
        kind: "single",
        title: "Legacy conversation",
        prompt: "Review",
        status: "needs_you",
        attention: JSON.stringify({ kind: "failed", detail: "arbitrary-secret-in-an-old-error" }),
        position: 1,
        isolation: "none",
        created_at: 1,
        updated_at: 1,
      });
      insertRow(db, "sessions", {
        id: sessionId,
        task_id: taskId,
        kind: "task",
        engine_id: "fake",
        cwd: tempDir(),
        mcp_key: newId(),
        created_at: 1,
      });
      insertRow(
        db,
        "items",
        itemToRow({
          id: newId(),
          sessionId,
          turnId: null,
          kind: "agent_message",
          seq: 42,
          text: "Old output",
          createdAt: 2,
          updatedAt: 2,
        }),
      );
      migrate(db, MIGRATIONS_DIR);
      const saved = getTask(db, taskId);
      expect(saved?.readState).toEqual({ outputSeq: 42, seenSeq: 42, revision: 0 });
      expect(saved?.attention).toEqual({
        kind: "failed",
        detail: "The earlier turn failed. Open the task for details, then retry.",
      });
      expect(saved?.updatedAt).toBe(1);
      expect(migrate(db)).toEqual([]);
    },
  );

  test("reopening applies nothing new", () => {
    const dir = tempDir();
    open(dir).close();
    const db = open(dir);
    expect(migrate(db)).toEqual([]);
    expect(db.query("SELECT COUNT(*) AS n FROM _migrations").get()).toEqual({
      n: readMigrations(MIGRATIONS_DIR).length,
    });
  });

  test("migrations run in number order and only once", () => {
    const migrations = tempDir();
    writeFileSync(join(migrations, "002_second.sql"), "ALTER TABLE things ADD COLUMN b TEXT;");
    writeFileSync(join(migrations, "001_first.sql"), "CREATE TABLE things (a TEXT);");
    const db = open(tempDir(), migrations);
    expect(db.query("SELECT name FROM pragma_table_info('things')").all()).toEqual([
      { name: "a" },
      { name: "b" },
    ]);
    expect(migrate(db, migrations)).toEqual([]);
  });

  test("a failing migration rolls back entirely and names the file", () => {
    const migrations = tempDir();
    writeFileSync(join(migrations, "001_ok.sql"), "CREATE TABLE ok (a TEXT);");
    writeFileSync(
      join(migrations, "002_broken.sql"),
      "CREATE TABLE half (a TEXT);\nTHIS IS NOT SQL;",
    );
    const dataDir = tempDir();
    expect(() => open(dataDir, migrations)).toThrow(/Migration 002_broken\.sql failed/);

    writeFileSync(join(migrations, "002_broken.sql"), "CREATE TABLE half (a TEXT);");
    const db = open(dataDir, migrations);
    expect(tableNames(db)).toEqual(expect.arrayContaining(["ok", "half"]));
  });

  test("two files with one number, or a badly named file, are refused", () => {
    const dup = tempDir();
    writeFileSync(join(dup, "001_a.sql"), "");
    writeFileSync(join(dup, "001_b.sql"), "");
    expect(() => readMigrations(dup)).toThrow(/share number 1/);

    const badName = tempDir();
    writeFileSync(join(badName, "1_a.sql"), "");
    expect(() => readMigrations(badName)).toThrow(/must be named like/);
  });

  test("foreign keys are enforced", () => {
    const db = open(tempDir());
    expect(() =>
      db.run(
        "INSERT INTO sessions (id, kind, task_id, engine_id, cwd, mcp_key, created_at) VALUES ('s', 'task', 'missing', 'e', '/', 'k', 0)",
      ),
    ).toThrow(/FOREIGN KEY/);
  });
});

describe("transaction", () => {
  test("commits on return and rolls back on throw", () => {
    const db = open(tempDir());
    db.run("CREATE TABLE t (v INTEGER)");
    const result = transaction(db, () => {
      db.run("INSERT INTO t VALUES (1)");
      return "done";
    });
    expect(result).toBe("done");
    expect(() =>
      transaction(db, () => {
        db.run("INSERT INTO t VALUES (2)");
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(db.query("SELECT v FROM t").all()).toEqual([{ v: 1 }]);
  });
});

describe("resolveDataDir", () => {
  test("uses VATAHA_DATA_DIR, else the fallback", () => {
    const dir = tempDir();
    const fallback = join(dir, "fallback");
    expect(resolveDataDir({ VATAHA_DATA_DIR: dir }, fallback)).toBe(resolve(dir));
    expect(resolveDataDir({ VATAHA_DATA_DIR: "  " }, fallback)).toBe(resolve(fallback));
  });

  test("creates a missing data folder", () => {
    const dataDir = join(tempDir(), "nested", "data");
    open(dataDir);
    expect(Bun.file(join(dataDir, "vataha.sqlite")).size).toBeGreaterThan(0);
  });
});
