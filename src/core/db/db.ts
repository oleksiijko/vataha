import { Database } from "bun:sqlite";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { resourcePath } from "../platform/resources";

export type Db = Database;

export const MIGRATIONS_DIR = resourcePath("migrations") ?? join(import.meta.dir, "migrations");
const MIGRATION_FILE = /^(\d{3})_[a-z0-9_]+\.sql$/;

export interface Migration {
  id: number;
  name: string;
  sql: string;
}

/** `VATAHA_DATA_DIR`, or the given fallback (normally `~/.vataha`). */
export function resolveDataDir(
  env: Record<string, string | undefined> = process.env,
  fallback = join(homedir(), ".vataha"),
): string {
  const dir = env.VATAHA_DATA_DIR?.trim();
  return resolve(dir || fallback);
}

/** Opens `<dataDir>/vataha.sqlite`, creating the folder, and applies pending migrations. */
export function openDatabase(dataDir: string, migrationsDir = MIGRATIONS_DIR): Db {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new Database(join(dataDir, "vataha.sqlite"), { create: true, strict: true });
  try {
    db.run("PRAGMA journal_mode = WAL");
    db.run("PRAGMA synchronous = NORMAL");
    db.run("PRAGMA foreign_keys = ON");
    db.run("PRAGMA busy_timeout = 5000");
    // A deleted or overwritten row's bytes (a forgotten GitHub token) stay in free pages
    // unless zeroed. Apple's SQLite zeroes them by default; Bun's own, on Linux and Windows,
    // does not.
    db.run("PRAGMA secure_delete = ON");
    migrate(db, migrationsDir);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Numbered `NNN_name.sql` files in apply order. Two files with one number are an error. */
export function readMigrations(dir: string): Migration[] {
  const migrations: Migration[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql"))) {
    const match = MIGRATION_FILE.exec(file);
    if (!match?.[1]) {
      throw new Error(`Migration "${file}" must be named like 012_add_thing.sql`);
    }
    const id = Number(match[1]);
    const clash = migrations.find((m) => m.id === id);
    if (clash) throw new Error(`Migrations "${clash.name}" and "${file}" share number ${id}`);
    migrations.push({ id, name: file, sql: readFileSync(join(dir, file), "utf8") });
  }
  return migrations.sort((a, b) => a.id - b.id);
}

/** Applies every migration not yet in `_migrations`, each in its own transaction. Returns their names. */
export function migrate(db: Db, dir = MIGRATIONS_DIR): string[] {
  db.run(
    "CREATE TABLE IF NOT EXISTS _migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)",
  );
  const applied = new Set(
    db
      .query<{ id: number }, []>("SELECT id FROM _migrations")
      .all()
      .map((row) => row.id),
  );
  const record = db.query(
    "INSERT INTO _migrations (id, name, applied_at) VALUES ($id, $name, $at)",
  );
  const names: string[] = [];
  for (const migration of readMigrations(dir)) {
    if (applied.has(migration.id)) continue;
    try {
      transaction(db, () => {
        db.run(migration.sql);
        record.run({ id: migration.id, name: migration.name, at: Date.now() });
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Migration ${migration.name} failed: ${reason}`, { cause: error });
    }
    names.push(migration.name);
  }
  return names;
}

/**
 * Runs `fn` in a transaction: committed when it returns, rolled back when it throws.
 * `fn` must be synchronous; nested calls become savepoints.
 */
export function transaction<T>(db: Db, fn: () => T): T {
  return db.transaction(fn)();
}
