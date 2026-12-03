import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { RunReader } from "../dist/viewer/reader.js";
import { storageFormat } from "../dist/storage-format.js";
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
    storageFormat,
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
    storageFormat,
  );
});
