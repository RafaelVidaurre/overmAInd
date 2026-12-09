// Exercise the shipped packages in a disposable project through the same
// npm execution path used by an installed agent skill.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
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
  const oldName =
    baseline === "v0.1.0"
      ? "overmaind.tgz"
      : `overmaind-${baseline.slice(1)}.tgz`;
  const oldPackage = execFileSync(
    "git",
    ["show", baseline + ":" + assets + oldName],
    {
      cwd: root,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  const project = mkdtempSync(join(tmpdir(), "overmaind-upgrade-"));
  const filename = `overmaind-${current}.tgz`;
  let installed = join(project, oldName);
  const env = { ...process.env, OVERMAIND_STATE_DIR: join(project, "state") };
  function cli(...args) {
    return JSON.parse(
      execFileSync(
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
        { cwd: project, env, encoding: "utf8" },
      ),
    );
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
    installed = join(project, filename);
    copyFileSync(join(root, assets, filename), installed);
    assert.equal(cli("--version").version, current);
    const migrated = cli("migrate");
    assert.deepEqual(cli("migrate"), migrated);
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
    if (baseline === "v0.8.0") {
      const named = cli("start", "draft.md", "--name", "Lunch announcement", "--input", '{"brief":"Announce lunch"}');
      installed = join(project, oldName);
      const next = cli(...named.command, "--result", '{"draft":"Lunch at noon."}');
      installed = join(project, filename);
      const status = cli("status", named.run);
      assert.equal(status.name, "Lunch announcement");
      assert.equal(status.visit, next.visit);
    }
    if (baseline === "v0.20.0") {
      // 0.20.0 gave a claimed visit a step's new wording but kept its old
      // signature, so the next edit anywhere set the visit aside.
      const text = readFileSync(source, "utf8");
      const edit = (from, to) => writeFileSync(join(project, "reword.md"), text.replace("## Draft\n\n", "## Draft\n\n" + from).replace("# Revise a draft\n\n", "# Revise a draft\n\n" + to));
      edit("", "");
      installed = join(project, oldName);
      const held = cli("start", "reword.md", "--input", '{"brief":"Announce lunch"}');
      edit("Keep it short. ", "");
      assert.equal(cli("next", held.run, "--claim", held.claim).visit, held.visit);
      installed = join(project, filename);
      edit("Keep it short. ", "Say thanks. ");
      assert.equal(cli("next", held.run, "--claim", held.claim).visit, held.visit, "a reworded claimed visit survives a later edit");
    }
    console.log(
      `${baseline} → v${current}: existing history, wait, exclusive claim, loop and final output verified.`,
    );
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}
