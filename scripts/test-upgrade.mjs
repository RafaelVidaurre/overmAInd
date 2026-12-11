// Exercise the shipped packages in a disposable project through the same
// npm execution path used by an installed agent skill.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const current = JSON.parse(
  readFileSync(join(root, "package.json"), "utf8"),
).version;

const stableTag = /^v\d+\.\d+\.\d+$/;
const releaseTags = execFileSync(
  "git",
  ["tag", "--merged", "HEAD", "--sort=version:refname"],
  { cwd: root, encoding: "utf8" },
)
  .trim()
  .split("\n")
  .filter((tag) => stableTag.test(tag) && tag !== "v" + current);
const requested = process.argv.slice(2);
const baselines = requested.length ? requested : releaseTags;
for (const tag of requested.length
  ? requested
  : ["v0.1.0", "v0.2.0", "v0.2.1"].filter((tag) => tag !== "v" + current)) {
  if (!stableTag.test(tag) || !releaseTags.includes(tag))
    throw new Error(
      `Missing historical release ${tag}. Fetch the release tags and their history before testing upgrades.`,
    );
}
if (!baselines.length)
  throw new Error("No earlier releases available for upgrade tests.");
for (const baseline of baselines) testUpgrade(baseline);

function releaseOrder(tag) {
  return tag.slice(1).split(".").map(Number);
}

function earlier(tag, than) {
  const [a, b] = [releaseOrder(tag), releaseOrder(than)];
  const index = a.findIndex((part, i) => part !== b[i]);
  return index >= 0 && a[index] < b[index];
}

function releasePackageName(tag) {
  return tag === "v0.1.0" ? "overmaind.tgz" : `overmaind-${tag.slice(1)}.tgz`;
}

function releasePackage(tag) {
  return execFileSync(
    "git",
    ["show", tag + ":skills/overmaind-run/assets/" + releasePackageName(tag)],
    { cwd: root, maxBuffer: 16 * 1024 * 1024 },
  );
}

function testUpgrade(baseline) {
  // Published migration implementations are append-only. Check the actual
  // tagged source, including pending worktree edits, before exercising it.
  const shipped = execFileSync(
    "git",
    ["ls-tree", "-r", "--name-only", baseline, "src/migrations"],
    { cwd: root, encoding: "utf8" },
  ).trim();
  if (shipped)
    execFileSync(
      "git",
      ["diff", "--quiet", baseline, "--", ...shipped.split("\n")],
      { cwd: root },
    );
  const assets = "skills/overmaind-run/assets/";
  const oldName = releasePackageName(baseline);
  const oldPackage = releasePackage(baseline);
  const project = mkdtempSync(join(tmpdir(), "overmaind-upgrade-"));
  const filename = `overmaind-${current}.tgz`;
  let installed = join(project, oldName);
  const env = { ...process.env, OVERMAIND_STATE_DIR: join(project, "state") };
  function run(...args) {
    return execFileSync(
      process.execPath,
      [
        process.env.npm_execpath,
        "exec",
        "--yes",
        "--prefer-offline",
        "--package=" + installed,
        "--",
        "overmaind",
        ...args,
        "--json",
      ],
      { cwd: project, env, encoding: "utf8", stdio: "pipe" },
    );
  }
  function cli(...args) {
    return JSON.parse(run(...args));
  }
  function refusal(...args) {
    try {
      run(...args);
    } catch (error) {
      return error.stderr;
    }
    assert.fail(`${baseline} accepted overmaind ${args[0]} after the upgrade`);
  }
  function state() {
    const files = readdirSync(env.OVERMAIND_STATE_DIR, { recursive: true })
      .filter((file) =>
        statSync(join(env.OVERMAIND_STATE_DIR, file)).isFile(),
      )
      .sort();
    return files.map((file) => [
      file,
      createHash("sha256")
        .update(readFileSync(join(env.OVERMAIND_STATE_DIR, file)))
        .digest("hex"),
    ]);
  }
  try {
    assert.deepEqual(
      readFileSync(join(root, assets, filename)),
      readFileSync(join(root, "skills/overmaind-author/assets", filename)),
    );
    writeFileSync(installed, oldPackage);
    const source = join(root, "docs/examples/revise-a-draft.md");
    copyFileSync(source, join(project, "draft.md"));
    const draft = cli(
      "start",
      "draft.md",
      "--input",
      JSON.stringify({ brief: "Say when lunch starts." }),
    );
    const review = cli(
      ...draft.command,
      "--result",
      JSON.stringify({ draft: "Lunch starts soon." }),
    );
    cli(
      "wait",
      draft.run,
      review.visit,
      "--claim",
      review.claim,
      "--reason",
      "Waiting for the start time.",
    );
    const history = cli("history", draft.run);
    // Earlier releases refuse format 4, so the work they must do on a project
    // happens before it is upgraded.
    let named;
    if (baseline === "v0.8.0") {
      // 0.8.0 advances a named run and keeps its name. It cannot name a run
      // itself, so the last format 3 release names it.
      installed = join(project, releasePackageName("v0.21.0"));
      writeFileSync(installed, releasePackage("v0.21.0"));
      const started = cli(
        "start",
        "draft.md",
        "--name",
        "Lunch announcement",
        "--input",
        '{"brief":"Announce lunch"}',
      );
      installed = join(project, oldName);
      const next = cli(...started.command, "--result", '{"draft":"Lunch at noon."}');
      named = { run: started.run, next };
    }
    let held, reword;
    if (baseline === "v0.20.0") {
      // 0.20.0 gave a claimed visit a step's new wording but kept its old
      // signature, so the next edit anywhere set the visit aside.
      const text = readFileSync(source, "utf8");
      reword = (from, to) => writeFileSync(join(project, "reword.md"), text.replace("## Draft\n\n", "## Draft\n\n" + from).replace("# Revise a draft\n\n", "# Revise a draft\n\n" + to));
      reword("", "");
      held = cli("start", "reword.md", "--input", '{"brief":"Announce lunch"}');
      reword("Keep it short. ", "");
      assert.equal(cli("next", held.run, "--claim", held.claim).visit, held.visit);
    }
    installed = join(project, filename);
    copyFileSync(join(root, assets, filename), installed);
    assert.equal(cli("--version").version, current);
    const migrated = cli("migrate");
    assert.deepEqual(cli("migrate"), migrated);
    if (baseline !== "v0.1.0" && earlier(baseline, "v0.22.0")) {
      // Guarded releases before 0.22.0 would ask a review about every
      // publication on its visit, so they refuse format 4 without touching it.
      // 0.1.0 has no format check.
      const upgraded = state();
      assert.ok(upgraded.length, "the upgraded state directory has files");
      installed = join(project, oldName);
      for (const args of [
        ["history", draft.run],
        ["start", "draft.md", "--input", '{"brief":"Announce lunch"}'],
      ])
        assert.match(refusal(...args), /UNSUPPORTED_STORAGE_FORMAT/);
      installed = join(project, filename);
      assert.deepEqual(state(), upgraded);
    }
    assert.deepEqual(cli("history", draft.run), history);
    assert.equal(cli("status", draft.run).status, "waiting");
    assert.equal(cli("resume", draft.run).status, "busy");
    const rewrite = cli(
      ...review.command,
      "--outcome",
      "revise",
      "--result",
      JSON.stringify({ feedback: "Include noon." }),
    );
    assert.equal(rewrite.step, "draft");
    const finalDraft = { draft: "Lunch starts at noon." };
    const reread = cli(
      ...rewrite.command,
      "--result",
      JSON.stringify(finalDraft),
    );
    const deliver = cli(...reread.command, "--outcome", "accepted");
    const finished = cli(
      ...deliver.command,
      "--result",
      JSON.stringify(finalDraft),
    );
    assert.equal(finished.status, "finished");
    assert.deepEqual(finished.outputs, finalDraft);
    assert.deepEqual(
      cli("history", draft.run).visits.map((v) => v.step),
      ["draft", "evaluate", "draft", "evaluate", "deliver"],
    );
    assert.deepEqual(
      readFileSync(join(project, "draft.md")),
      readFileSync(source),
    );
    if (named) {
      const status = cli("status", named.run);
      assert.equal(status.name, "Lunch announcement");
      assert.equal(status.visit, named.next.visit);
      const delivery = cli(...named.next.command, "--outcome", "accepted");
      assert.equal(delivery.step, "deliver");
      assert.equal(cli("status", named.run).name, "Lunch announcement");
    }
    if (held) {
      reword("Keep it short. ", "Say thanks. ");
      assert.equal(cli("next", held.run, "--claim", held.claim).visit, held.visit, "a reworded claimed visit survives a later edit");
    }
    console.log(
      `${baseline} → v${current}: existing history, wait, exclusive claim, loop and final output verified.`,
    );
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}
