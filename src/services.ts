import { collectPublications, publicationRef } from "./publications.js";
import { storage } from "./storage-format.js";
import { Context, Effect, Exit, Layer, Schedule } from "effect";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  digest,
  fields,
  Problem,
  type Json,
  type PublicationRef,
  type Fields,
  type Session,
} from "./model.js";

const asProblem = (error: unknown) =>
  error instanceof Problem
    ? error
    : new Problem("ERROR", error instanceof Error ? error.message : String(error));

export function attempt<A>(task: () => A) {
  return Effect.try({ try: task, catch: asProblem });
}

export class Checks extends Context.Tag("overmaind/Checks")<
  Checks,
  {
    execute: (
      argv: string[],
      inputs: Fields,
      namedOutcomes: string[] | undefined,
      source: { run: string; visit: string },
    ) => Effect.Effect<
      { outcome: string; result: Json; publication?: PublicationRef },
      Problem
    >;
  }
>() {}

export const projectChecks = (root: string) =>
  Layer.succeed(
    Checks,
    Checks.of({
      execute: (argv, inputs, namedOutcomes, source) =>
        attempt(() => {
          const proc = spawnSync(argv[0], argv.slice(1), {
            cwd: root,
            env: { ...process.env, OVERMAIND_RUN_ID: source.run, OVERMAIND_VISIT_ID: source.visit },
            input: JSON.stringify(inputs),
            encoding: "utf8",
            timeout: 10000,
            killSignal: "SIGKILL",
            maxBuffer: 256 * 1024,
            shell: false,
          });
          if (
            proc.error ||
            (proc.status !== 0 && (namedOutcomes || proc.status !== 1))
          ) {
            throw new Problem(
              "CHECK_FAILED",
              proc.error?.message ??
                argv[0] +
                  " stopped with " +
                  (proc.signal ?? proc.status) +
                  ": " +
                  proc.stderr.trim(),
            );
          }
          if (namedOutcomes) {
            const report: unknown = JSON.parse(proc.stdout);
            if (
              !fields(report) ||
              typeof report.outcome !== "string" ||
              !namedOutcomes.includes(report.outcome)
            )
              throw new Problem(
                "CHECK_FAILED",
                "Check must report a JSON outcome from: " +
                  namedOutcomes.join(", "),
              );
            return {
              outcome: report.outcome,
              result: report.result ?? null,
              publication: publicationRef(report.publication, report.relation),
            };
          }
          return {
            outcome: proc.status === 0 ? "pass" : "fail",
            result: {
              exit: proc.status,
              stdout: proc.stdout.trimEnd(),
              stderr: proc.stderr.trimEnd(),
            },
          };
        }),
    }),
  );

class Repository {
  constructor(readonly db: DatabaseSync) {}

  inspect<T>(read: () => T) {
    return storage.read(this.db, read);
  }

  transaction<A, E, R>(effect: Effect.Effect<A, E, R>) {
    return Effect.acquireUseRelease(
      attempt(() => storage.beginWrite(this.db)),
      () => effect,
      (_, exit) =>
        Effect.sync(() => {
          try {
            if (Exit.isSuccess(exit)) this.db.exec("COMMIT");
          } finally {
            if (this.db.isTransaction) this.db.exec("ROLLBACK");
          }
        }),
    );
  }

  get(id: string): Session {
    const row = this.db
      .prepare(
        "SELECT body FROM sessions JOIN run_ids ON sessions.id = run_ids.root WHERE run_ids.id = ?",
      )
      .get(id);
    if (!row)
      throw new Problem("NOT_FOUND", "Unknown run in this project: " + id);
    return JSON.parse(row.body as string);
  }

  save(s: Session) {
    s.updated = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sessions(id,workflow,updated,finished,body) VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET updated=excluded.updated, finished=excluded.finished, body=excluded.body`,
      )
      .run(
        s.id,
        s.runs[s.id].file,
        s.updated,
        s.finished ?? null,
        JSON.stringify(s),
      );
    const index = this.db.prepare(
      "INSERT OR IGNORE INTO run_ids(id,root) VALUES(?,?)",
    );
    for (const id of Object.keys(s.runs)) index.run(id, s.id);
  }

  list() {
    return this.db
      .prepare(
        `SELECT id,workflow,updated,finished,
                json_extract(body, '$.runs."' || id || '".name') AS name
         FROM sessions ORDER BY updated DESC`,
      )
      .all();
  }

  prune(before: string, apply: boolean) {
    const runs = this.db
      .prepare("SELECT id FROM sessions WHERE finished < ? ORDER BY finished")
      .all(before)
      .map((r) => r.id);
    if (apply) {
      this.db.prepare("DELETE FROM sessions WHERE finished < ?").run(before);
      collectPublications(this.db);
    }
    return { before, applied: apply, runs };
  }
}

export class Store extends Context.Tag("overmaind/Store")<
  Store,
  Repository
>() {}

// The project's private run database lives outside the project tree. Readers
// such as the viewer resolve the same location without creating it.
export function stateDirectory(project: string) {
  const base =
    process.env.OVERMAIND_STATE_DIR ||
    join(
      process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"),
      "overmaind",
    );
  return join(base, digest(project));
}

export const stateDatabase = (project: string) =>
  join(stateDirectory(project), "runs.sqlite");

export const localStore = (project: string, readOnly: boolean) =>
  Layer.scoped(
    Store,
    Effect.acquireRelease(
      attempt(() => {
        const path = stateDatabase(project);
        const empty = readOnly && !existsSync(path);
        if (!readOnly)
          mkdirSync(stateDirectory(project), { recursive: true, mode: 0o700 });
        const db = new DatabaseSync(empty ? ":memory:" : path, {
          readOnly: readOnly && !empty,
        });
        return new Repository(db);
      }),
      (repo) => Effect.sync(() => repo.db.close()),
    ).pipe(Effect.tap(({ db }) => Effect.gen(function* () {
      yield* attempt(() => {
        db.exec("PRAGMA busy_timeout=15000; PRAGMA foreign_keys=ON;");
        if (!readOnly) storage.check(db);
      });
      if (readOnly) return;
      // Concurrent first writers can both hold a shared schema lock. SQLite
      // returns BUSY immediately when waiting to promote it would deadlock.
      const deadline = performance.now() + 15_000;
      yield* Effect.try({
        try: () => db.exec("PRAGMA journal_mode=WAL"),
        catch: (error) => error,
      }).pipe(
        Effect.retry({
          while: (error) => error instanceof Error && "errcode" in error &&
            typeof error.errcode === "number" && (error.errcode & 255) === 5 &&
            performance.now() < deadline,
          schedule: Schedule.spaced("25 millis"),
        }),
        Effect.mapError(asProblem),
      );
    }))),
  );
