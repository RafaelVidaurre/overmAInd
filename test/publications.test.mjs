import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { digest } from "../dist/model.js";
const exec = promisify(execFile);
const bin = fileURLToPath(new URL("../bin/overmaind", import.meta.url));

function fixture(t) {
  const temp = realpathSync(
    mkdtempSync(join(tmpdir(), "overmaind-publication-")),
  );
  const project = join(temp, "project");
  const state = join(temp, "state");
  mkdirSync(join(project, ".overmaind"), { recursive: true });
  mkdirSync(join(project, "reports"));
  const write = (p, value) =>
    writeFileSync(
      join(project, p),
      typeof value === "string" || Buffer.isBuffer(value)
        ? value
        : JSON.stringify(value),
    );
  write(".overmaind/extensions.json", {
    version: 1,
    enabled: ["report.json"],
    exportRoots: ["reports"],
  });
  write(".overmaind/extensions.local.json", {
    version: 1,
    toolOrigins: ["https://review.example"],
  });
  write("report.json", {
    version: 1,
    id: "test-report",
    capabilities: {
      "visit-results/v1": {
        types: {
          report: {
            label: "Test report",
            presentations: ["text", "image", "model", "file"],
          },
        },
      },
      "future/v2": {},
    },
  });
  write(
    "flow.md",
    "# Release\n\n## Prepare\n\nDo the work.\n\n## Publish\n\nPublish it.",
  );
  const content = "Expected 2, got 3";
  write("reports/failure.txt", content);
  const manifest = {
    type: "test-report/report",
    record: "ci/82/rev1",
    title: "Failed assertions",
    artifacts: [
      {
        file: "reports/failure.txt",
        label: "Failures",
        slot: "failures",
        role: "primary",
        mediaType: "text/plain",
        sha256: createHash("sha256").update(content).digest("hex"),
      },
    ],
  };
  const cli = async (...argv) => {
    try {
      const result = await exec(process.execPath, [bin, ...argv, "--json"], {
        cwd: project,
        env: { ...process.env, OVERMAIND_STATE_DIR: state },
      });
      return JSON.parse(result.stdout);
    } catch (e) {
      const failure = JSON.parse(
        (e.stdout || e.stderr).trim().split("\n").at(-1),
      );
      throw Object.assign(new Error(failure.message), { code: failure.error });
    }
  };
  const path = join(state, digest(project), "runs.sqlite");
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  return {
    cli,
    project,
    write,
    path,
    manifest,
    stage: (m = manifest, ...extra) =>
      cli("artifacts", "stage", "--manifest", JSON.stringify(m), ...extra),
  };
}

test("publish during a wait, finish via a callback and let the next agent acquire the work", async (t) => {
  const { cli, write, path, manifest, stage } = fixture(t);
  const listed = await cli("extensions", "list");
  assert.ok(listed.types["test-report/report"]);
  assert.match(listed.diagnostics[0], /Unsupported capability/);
  const dry = await stage(manifest, "--dry-run");
  assert.equal(dry.receipt, undefined);
  assert.equal(existsSync(path), false);
  const [a, b] = await Promise.all([stage(), stage()]);
  assert.equal(a.receipt, b.receipt);
  assert.equal(dry.predictedReceipt, a.receipt);
  const work = await cli("start", "flow.md");
  const args = [work.run, work.visit, "--claim", work.claim];
  const pub = ["--publication", a.receipt, "--relation", "reviewed"];
  const action = [
    "--action-url",
    "https://review.example/#/review/82",
    "--action-label",
    "Review report",
  ];
  await assert.rejects(
    cli(
      "wait",
      ...args,
      "--reason",
      "Review",
      ...pub,
      "--action-url",
      "https://outside.example/review",
    ),
    /configured tool origin/,
  );
  await assert.rejects(
    cli("wait", ...args, "--reason", "Review", "--publication", "f".repeat(64)),
    /Stage this publication/,
  );
  await assert.rejects(
    cli(
      "wait",
      work.run,
      work.visit,
      "--claim",
      "invalid",
      "--reason",
      "Review",
      ...pub,
    ),
    { code: "CLAIM_REQUIRED" },
  );
  assert.equal((await cli("history", work.run)).visits[0].waits, undefined);
  const wait = () =>
    cli("wait", ...args, "--reason", "Review this report", ...pub, ...action);
  const held = await wait();
  assert.equal(held.action.url, "https://review.example/#/review/82");
  assert.equal(held.publication.route, "#/run/" + work.run + "/visit/1");
  await wait();
  assert.equal((await cli("history", work.run)).visits[0].waits.length, 1);
  const finish = () =>
    cli(
      "done",
      ...args,
      "--leave-unclaimed",
      ...pub,
      "--result",
      '{"accepted":true}',
    );
  const [finished, retried] = await Promise.all([finish(), finish()]);
  assert.equal(finished.step, "publish");
  assert.equal(retried.visit, finished.visit);
  assert.equal(finished.claim, undefined);
  assert.equal(finished.owner, undefined);
  assert.equal(finished.publication.attachmentCount, 1);
  await assert.rejects(
    cli("done", ...args, "--result", '{"accepted":true}'),
    /Completion retry differs/,
  );
  const assigned = await cli("resume", work.run, "--agent", "publisher");
  await finish();
  assert.equal((await cli("status", work.run)).owner, "publisher");
  assert.equal(
    (await cli("history", work.run)).visits[0].publications.length,
    1,
  );
  await cli(...assigned.command);
  write("reports/failure.txt", "new contents");
  const db = new DatabaseSync(path);
  try {
    assert.equal(
      Buffer.from(
        db.prepare("SELECT bytes FROM publication_blobs").get().bytes,
      ).toString(),
      "Expected 2, got 3",
    );
    db.exec("UPDATE publications SET staged_at='2000-01-01'");
    await cli("prune", "--before", "2001-01-01", "--apply");
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM publications").get().n,
      1,
    );
    await cli("prune", "--before", "2099-01-01", "--apply");
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM publication_blobs").get().n,
      0,
    );
  } finally {
    db.close();
  }
});

test("reject path escapes, invalid bytes and changes to an existing record, preserve staging leases", async (t) => {
  const { cli, project, path, manifest, write, stage } = fixture(t);
  const change = (overrides) => ({
    ...manifest,
    artifacts: [{ ...manifest.artifacts[0], ...overrides }],
  });
  symlinkSync(join(project, "flow.md"), join(project, "reports/link"));
  for (const file of ["reports/link", "reports/../flow.md", "flow.md"])
    await assert.rejects(stage(change({ file })), /root|symlink|relative/);
  await assert.rejects(
    stage(change({ sha256: "f".repeat(64) })),
    /Digest differs/,
  );
  await assert.rejects(stage(change({ mediaType: "image/jpeg" })), /signature/);
  await assert.rejects(
    stage({ ...manifest, toolUrl: "https://person:pass@review.example/one" }),
    /configured tool origin/,
  );
  const first = await stage();
  await assert.rejects(
    stage({ ...manifest, title: "Different revision" }),
    /already has a different/,
  );
  const db = new DatabaseSync(path);
  try {
    db.exec("UPDATE publications SET staged_at='2000-01-01'");
    await cli("prune", "--before", "2001-01-01", "--apply");
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM publications").get().n,
      0,
    );
    assert.deepEqual(await stage(), first);
  } finally {
    db.close();
  }
  write(".overmaind/extensions.json", {
    version: 1,
    enabled: ["report.json", "report.json"],
  });
  await assert.rejects(cli("extensions", "list"), /Duplicate extension ID/);
});

test("named check attaches its own staged revision, unknown receipts leave check retryable", async (t) => {
  const { cli, write, stage } = fixture(t);
  const { receipt } = await stage();
  write(
    "check.md",
    "# Build\n\n## Inspect\n\n```flow\ncheck: [node, check.cjs]\noutcomes: [pass, retry]\n```\n\n| Outcome | Next step |\n|---|---|\n|pass|[Finish](#end)|\n|retry|[Inspect](#inspect)|",
  );
  const check = (id) =>
    write(
      "check.cjs",
      `console.log(JSON.stringify({ outcome: "pass", publication: ${JSON.stringify(id)},
        result: { run: process.env.OVERMAIND_RUN_ID, visit: process.env.OVERMAIND_VISIT_ID } }))`,
    );
  check("f".repeat(64));
  const pending = await cli("start", "check.md");
  assert.equal(pending.status, "waiting");
  check(receipt);
  const finished = await cli("next", pending.run);
  assert.equal(finished.status, "finished");
  const [visit] = (await cli("history", pending.run)).visits;
  assert.equal(visit.checkErrors.length, 1);
  assert.deepEqual(visit.publications, [{ receipt, relation: "made" }]);
  assert.deepEqual(visit.result, { run: pending.run, visit: visit.id });
});

test("failed format 2 upgrade rolls back attachment tables and a retry preserves the open visit and claim", async (t) => {
  const { cli, path } = fixture(t);
  const started = await cli("start", "flow.md");
  const waiting = await cli(
    "wait",
    started.run,
    started.visit,
    "--claim",
    started.claim,
    "--reason",
    "Review",
  );
  const db = new DatabaseSync(path);
  try {
    db.exec(
      "DROP TABLE publication_files; DROP TABLE publication_blobs; DROP TABLE publications; PRAGMA user_version=2",
    );
    const saved = () =>
      db.prepare("SELECT body FROM sessions WHERE id=?").get(started.run).body;
    const before = saved();
    assert.equal((await cli("status", started.run)).reason, "Review");
    await assert.rejects(cli("start", "missing.md"));
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 2);
    assert.equal(
      db
        .prepare("SELECT name FROM sqlite_schema WHERE name='publications'")
        .get(),
      undefined,
    );
    assert.equal(saved(), before);
    await cli("migrate");
    assert.equal(saved(), before);
    assert.deepEqual(await cli("migrate"), { storageFormat: 4 });
    assert.equal((await cli(...waiting.command)).step, "publish");
  } finally {
    db.close();
  }
});

test("recover a publication on an exact ended visit without replaying it", async (t) => {
  const { cli, stage } = fixture(t);
  const started = await cli("start", "flow.md");
  const { receipt } = await stage();
  const link = (...ids) => cli("artifacts", "link", ...ids, "--publication", receipt, "--relation", "supplied");
  await assert.rejects(link(started.run, started.visit), /completed visit/);
  const next = await cli("done", started.run, started.visit, "--claim", started.claim);
  await cli("done", next.run, next.visit, "--claim", next.claim);
  const other = await cli("start", "flow.md");
  await assert.rejects(link(other.run, started.visit), /completed visit/);
  const before = await cli("history", started.run);
  const results = await Promise.all([link(started.run, started.visit), link(started.run, started.visit)]);
  assert.deepEqual(results.map(r => r.linked).sort(), [false, true]);
  const after = await cli("history", started.run);
  assert.deepEqual(after.visits[0].publications, [{ receipt, relation: "supplied" }]);
  delete after.visits[0].publications;
  assert.deepEqual(after, before);
});
