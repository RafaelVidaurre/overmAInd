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
const baseline = process.argv[2];
if (!/^v\d+\.\d+\.\d+$/.test(baseline ?? ""))
  throw new Error(
    "Supply the previous release tag, e.g. npm run test:upgrade -- v0.1.0",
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
const current = JSON.parse(
  readFileSync(join(root, "package.json"), "utf8"),
).version;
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
  console.log(
    `${baseline} → v${current}: existing history, wait, exclusive claim, loop and final output verified.`,
  );
} finally {
  rmSync(project, { recursive: true, force: true });
}
