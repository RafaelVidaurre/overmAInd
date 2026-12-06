import type { DatabaseSync } from "node:sqlite";

export const visitPublications = {
  to: 3,
  readsPrevious: true,
  up(db: DatabaseSync): undefined {
    db.exec(`
      CREATE TABLE publications(
        receipt TEXT PRIMARY KEY, type TEXT NOT NULL, record TEXT NOT NULL,
        body TEXT NOT NULL, thumbnail BLOB, staged_at TEXT NOT NULL, UNIQUE(type,record)
      );
      CREATE TABLE publication_blobs(sha256 TEXT PRIMARY KEY, bytes BLOB NOT NULL);
      CREATE TABLE publication_files(
        receipt TEXT NOT NULL REFERENCES publications(receipt) ON DELETE CASCADE,
        sha256 TEXT NOT NULL REFERENCES publication_blobs(sha256),
        PRIMARY KEY(receipt,sha256)
      );
    `);
  },
};
