import type { DatabaseSync } from "node:sqlite";
import { initialize } from "./migrations/001-initialize.js";
import { namedStarts } from "./migrations/002-named-starts.js";
import { visitPublications } from "./migrations/003-visit-publications.js";
import { scopedReviews } from "./migrations/004-scoped-reviews.js";
import { Problem } from "./model.js";

interface Migration {
  readonly to: number;
  readonly readsPrevious: boolean;
  readonly up: (db: DatabaseSync) => undefined;
}

export class StorageMigrations {
  readonly version: number;
  readonly oldestReadable: number;
  private readonly steps: readonly Migration[];

  constructor(steps: readonly Migration[]) {
    let oldestReadable = 0;
    for (const [index, step] of steps.entries()) {
      if (step.to !== index + 1)
        throw new Error(
          `Expected migration to format ${index + 1}, got ${step.to}.`,
        );
      if (!step.readsPrevious) oldestReadable = step.to;
    }
    this.steps = [...steps];
    this.version = steps.length;
    this.oldestReadable = oldestReadable;
  }

  check(db: DatabaseSync): number {
    const format = Number(
      db.prepare("PRAGMA user_version").get()!.user_version,
    );
    if (format < 0 || format > this.version)
      throw new Problem(
        "UNSUPPORTED_STORAGE_FORMAT",
        `Run storage format ${format} is unsupported by this version of overmAInd (supports 0–${this.version}). Use a compatible release.`,
      );
    return format;
  }

  // Acquire the writer lock before observing the starting format. Keep it
  // through the caller's first operation; the caller owns the final commit.
  beginWrite(db: DatabaseSync): void {
    db.exec("BEGIN IMMEDIATE");
    try {
      const from = this.check(db);
      for (const step of this.steps.slice(from)) {
        step.up(db);
        db.exec(`PRAGMA user_version=${step.to}`);
      }
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  read<T>(db: DatabaseSync, read: () => T): T | undefined {
    db.exec("BEGIN");
    try {
      const format = this.check(db);
      const empty =
        format === 0 &&
        !db
          .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1")
          .get();
      if (!empty && format < this.oldestReadable)
        throw new Problem(
          "STORAGE_MIGRATION_REQUIRED",
          `Run storage format ${format} needs an upgrade. Run overmaind migrate in this project, then retry.`,
        );
      const result = empty ? undefined : read();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }
}

export const storage = new StorageMigrations([
  initialize,
  namedStarts,
  visitPublications,
  scopedReviews,
]);
