import type { DatabaseSync } from "node:sqlite";
import { Problem } from "./model.js";

// Covers the SQL schema and the session JSON stored in it. Format 0 is the
// unmarked format shipped in 0.1.0. Format 1 retains its data layout.
export const storageFormat = 1;

export function checkStorageFormat(db: DatabaseSync): number {
  const format = Number(db.prepare("PRAGMA user_version").get()!.user_version);
  if (format < 0 || format > storageFormat)
    throw new Problem(
      "UNSUPPORTED_STORAGE_FORMAT",
      `Run storage format ${format} is unsupported by this version of overmAInd (supports 0–${storageFormat}). Use a compatible release.`,
    );
  return format;
}

// Caller holds BEGIN IMMEDIATE. Schema changes and their version marker
// commit together with the operation or roll back together on failure.
export function migrateStorage(db: DatabaseSync) {
  if (checkStorageFormat(db) === 0) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,workflow TEXT NOT NULL,updated TEXT NOT NULL,finished TEXT,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS run_ids(id TEXT PRIMARY KEY,root TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE);
      CREATE INDEX IF NOT EXISTS by_root ON run_ids(root);
      PRAGMA user_version=1;
    `);
  }
}

// Check and read the same snapshot, including on long-lived viewer connections.
export function readStorage<T>(db: DatabaseSync, read: () => T): T | undefined {
  db.exec("BEGIN");
  try {
    const format = checkStorageFormat(db);
    // A concurrent first start (or a rolled-back first operation) may have
    // created the SQLite file without committing any tables yet.
    const empty =
      format === 0 &&
      !db
        .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1")
        .get();
    const result = empty ? undefined : read();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
