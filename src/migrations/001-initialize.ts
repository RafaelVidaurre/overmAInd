import type { DatabaseSync } from "node:sqlite";

// Unmarked v0.1.0 databases already have these tables and session JSON.
export const initialize = {
  to: 1,
  readsPrevious: true,
  up(db: DatabaseSync): undefined {
    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,workflow TEXT NOT NULL,updated TEXT NOT NULL,finished TEXT,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS run_ids(id TEXT PRIMARY KEY,root TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE);
      CREATE INDEX IF NOT EXISTS by_root ON run_ids(root);
    `);
  },
};
