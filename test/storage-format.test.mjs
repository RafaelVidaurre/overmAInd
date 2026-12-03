import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { RunReader } from "../dist/viewer/reader.js";
import { storage, StorageMigrations } from "../dist/storage-format.js";
import { digest } from "../dist/model.js";

const bin = fileURLToPath(new URL("../bin/overmaind", import.meta.url));

function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "overmaind-format-")));
  const state = join(dir, "state");
  const file = join(state, digest(dir), "runs.sqlite");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    join(dir, "flow.md"),
    "# Draft\n\n## Write\n\nWrite a message.",
  );
  const cli = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, [bin, ...args, "--json"], {
        cwd: dir,
        env: { ...process.env, OVERMAIND_STATE_DIR: state },
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  return {
    cli,
    file,
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("future state is refused by the CLI and an already-open viewer", (t) => {
  const { cli, file, close } = fixture();
  const work = cli("start", "flow.md");
  const db = new DatabaseSync(file);
  const viewer = new RunReader(file);
  t.after(() => {
    viewer.close();
    db.close();
    close();
  });
  assert.equal(viewer.list()[0].id, work.run);
  assert.equal(
    db.prepare("PRAGMA user_version").get().user_version,
    storage.version,
  );
  const body = () =>
    db.prepare("SELECT body FROM sessions WHERE id = ?").get(work.run).body;
  const before = body();
  db.exec("PRAGMA user_version=999");

  for (const command of [
    ["status", work.run],
    work.command,
    ["prune", "--before", "2099-01-01", "--apply"],
  ]) {
    assert.throws(
      () => cli(...command),
      (e) => JSON.parse(e.stderr).error === "UNSUPPORTED_STORAGE_FORMAT",
    );
  }
  assert.throws(() => viewer.list(), { code: "UNSUPPORTED_STORAGE_FORMAT" });
  assert.throws(() => viewer.session(work.run), {
    code: "UNSUPPORTED_STORAGE_FORMAT",
  });
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 999);
  assert.equal(body(), before);
});

test("a failed first write rolls back both the schema and the marker", (t) => {
  const { cli, file, close } = fixture();
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    close();
  });
  assert.deepEqual(cli("runs"), []);
  assert.deepEqual(cli("prune", "--before", "2099-01-01").runs, []);
  assert.throws(() => cli("start", "missing.md"));
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 0);
  assert.equal(
    db
      .prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table'")
      .get().n,
    0,
  );
  assert.deepEqual(cli("runs"), []);
  assert.equal(cli("start", "flow.md").status, "ready");
  assert.equal(
    db.prepare("PRAGMA user_version").get().user_version,
    storage.version,
  );
});

test("every numbered storage migration is registered", () => {
  const sources = readdirSync(
    new URL("../src/migrations/", import.meta.url),
  ).sort();
  const expected = Array.from({ length: storage.version }, (_, index) =>
    String(index + 1).padStart(3, "0"),
  );
  assert.deepEqual(
    sources.map((name) => /^(\d+)-[a-z0-9-]+\.ts$/.exec(name)?.[1]),
    expected,
  );
});

test("migration registry rejects missing, reordered, and repeated versions", () => {
  const step = (to) => ({ to, readsPrevious: true, up() {} });
  for (const sequence of [[2], [1, 3], [1, 1], [1, 3, 2]]) {
    assert.throws(
      () => new StorageMigrations(sequence.map(step)),
      /Expected migration/,
    );
  }
});

function migrationChain(beforeLast = () => {}) {
  return new StorageMigrations([
    {
      to: 1,
      readsPrevious: true,
      up(db) {
        db.exec("CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT)");
      },
    },
    {
      to: 2,
      readsPrevious: false,
      up(db) {
        db.exec(
          "ALTER TABLE notes ADD COLUMN summary TEXT; UPDATE notes SET summary=upper(body)",
        );
      },
    },
    {
      to: 3,
      readsPrevious: true,
      up(db) {
        db.exec("CREATE UNIQUE INDEX by_summary ON notes(summary)");
        beforeLast();
      },
    },
  ]);
}

test("a skipped upgrade rolls back intermediate schema, rows and markers and retries from the original format", (t) => {
  const { file, close } = fixture();
  const writer = new DatabaseSync(file);
  writer.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes VALUES(1,'hello'); PRAGMA user_version=1",
  );
  const reader = new DatabaseSync(file, { readOnly: true });
  t.after(() => {
    reader.close();
    writer.close();
    close();
  });
  const version = (db) => db.prepare("PRAGMA user_version").get().user_version;
  let fail = true;
  const chain = migrationChain(() => {
    assert.equal(version(writer), 2);
    assert.equal(version(reader), 1);
    assert.deepEqual(Object.keys(reader.prepare("SELECT * FROM notes").get()), [
      "id",
      "body",
    ]);
    if (fail) throw new Error("interrupted during the last migration");
  });
  assert.throws(
    () =>
      chain.read(reader, () =>
        reader.prepare("SELECT summary FROM notes").get(),
      ),
    { code: "STORAGE_MIGRATION_REQUIRED" },
  );
  assert.throws(
    () => chain.beginWrite(writer),
    /interrupted during the last migration/,
  );
  assert.equal(writer.isTransaction, false);
  assert.equal(version(writer), 1);
  assert.deepEqual(
    { ...writer.prepare("SELECT * FROM notes").get() },
    { id: 1, body: "hello" },
  );
  assert.equal(
    writer.prepare("SELECT name FROM sqlite_schema WHERE type='index'").get(),
    undefined,
  );
  fail = false;
  chain.beginWrite(writer);
  writer.exec("COMMIT");
  assert.equal(version(reader), 3);
  assert.equal(
    chain.read(
      reader,
      () => reader.prepare("SELECT summary FROM notes").get().summary,
    ),
    "HELLO",
  );
  chain.beginWrite(writer);
  writer.exec("COMMIT");
  assert.equal(version(writer), 3);
});

test("process death during a later migration leaves the last committed format recoverable", (t) => {
  const { file, close } = fixture();
  t.after(close);
  const moduleURL = new URL("../dist/storage-format.js", import.meta.url).href;
  const child = spawnSync(process.execPath, [
    "--input-type=module",
    "-e",
    `
    import {DatabaseSync} from "node:sqlite";
    import {StorageMigrations} from ${JSON.stringify(moduleURL)};
    const db = new DatabaseSync(process.argv[1]);
    db.exec("PRAGMA journal_mode=WAL");
    const plan=new StorageMigrations([
      {to:1, readsPrevious:true, up(db){db.exec("CREATE TABLE scratch(x)")}},
      {to:2, readsPrevious:false, up(db){db.exec("INSERT INTO scratch VALUES(1)");process.kill(process.pid,"SIGKILL")}}
    ]);
    plan.beginWrite(db);
  `,
    file,
  ]);
  assert.equal(child.signal, "SIGKILL", String(child.stderr));
  const db = new DatabaseSync(file);
  try {
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 0);
    assert.equal(
      db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").get(),
      undefined,
    );
    migrationChain().beginWrite(db);
    db.exec("COMMIT");
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 3);
  } finally {
    db.close();
  }
});
