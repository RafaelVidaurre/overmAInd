import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ProjectRuns } from "../dist/viewer/reader.js";
import { stateDatabase } from "../dist/services.js";

const exec = promisify(execFile);
const bin = join(fileURLToPath(new URL("../", import.meta.url)), "bin/overmaind");

const NOTES = `# Write notes

## Draft

Draft the notes.
`;

const git = (cwd, ...args) => exec("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd });

// A repository whose project sits in a subdirectory, with a second worktree
// on its own branch.
async function repository(t) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), "overmaind-checkouts-")));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const repo = join(temp, "repo");
  const game = join(repo, "game");
  await mkdir(join(game, ".overmaind", "workflows"), { recursive: true });
  await writeFile(join(game, ".overmaind", "workflows", "notes.md"), NOTES);
  await git(temp, "init", "-q", "-b", "main", repo);
  await git(repo, "add", ".");
  await git(repo, "commit", "-qm", "workflows");
  const roof = join(temp, "roof");
  await git(repo, "worktree", "add", "-q", "-b", "roof-kit", roof);
  const env = { ...process.env, OVERMAIND_STATE_DIR: join(temp, "state") };
  const cli = async (cwd, ...args) => JSON.parse((await exec(process.execPath, [bin, ...args, "--json"], { cwd, env })).stdout);
  const viewer = async (cwd) => {
    const child = spawn(process.execPath, [bin, "viewer", "--port", "0", "--json"], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    t.after(() => child.kill());
    const line = await new Promise((resolve, reject) => {
      let out = "";
      child.stdout.on("data", (d) => {
        out += d;
        if (out.includes("\n")) resolve(out.split("\n")[0]);
      });
      child.stderr.on("data", (d) => reject(new Error(String(d))));
      child.on("exit", (code) => reject(new Error("viewer exited " + code)));
    });
    return new URL(JSON.parse(line).url);
  };
  return { temp, repo, game, roof, roofGame: join(roof, "game"), cli, viewer };
}

const getJSON = async (base, path) => {
  const res = await fetch(new URL(path, base));
  return { status: res.status, body: await res.json() };
};

test("one viewer lists the runs of every worktree, each naming the branch it was started on", async (t) => {
  const { game, roofGame, cli, viewer } = await repository(t);
  const here = await cli(game, "start", "notes", "--name", "Main notes");
  const there = await cli(roofGame, "start", "notes", "--name", "Roof notes");
  const base = await viewer(game);

  const runs = (await getJSON(base, "/api/runs")).body;
  assert.deepEqual(
    runs.map((r) => [r.name, r.checkout]).sort(),
    [
      ["Main notes", { folder: "repo", branch: "main", current: true }],
      ["Roof notes", { folder: "roof", branch: "roof-kit", current: false }],
    ],
  );

  const roof = await getJSON(base, "/api/runs/" + there.run);
  assert.equal(roof.status, 200);
  assert.equal(roof.body.root, there.run);
  assert.deepEqual(roof.body.checkout, { folder: "roof", branch: "roof-kit", current: false });
  assert.equal(roof.body.workflows[roof.body.runs[0].workflow].title, "Write notes");
  assert.equal((await getJSON(base, "/api/runs/" + here.run)).body.checkout.current, true);
});

test("a project with one checkout lists its runs unlabelled", async (t) => {
  const { repo, game, cli, viewer } = await repository(t);
  await git(repo, "worktree", "remove", "--force", "../roof");
  await cli(game, "start", "notes", "--name", "Only notes");
  const runs = (await getJSON(await viewer(game), "/api/runs")).body;
  assert.deepEqual(runs.map((r) => [r.name, "checkout" in r]), [["Only notes", false]]);
});

test("worktrees that come and go are followed, and an unreadable one hides nothing", async (t) => {
  const { temp, game, roofGame, cli } = await repository(t);
  process.env.OVERMAIND_STATE_DIR = join(temp, "state");
  t.after(() => delete process.env.OVERMAIND_STATE_DIR);
  await cli(game, "start", "notes", "--name", "Main notes");
  await cli(roofGame, "start", "notes", "--name", "Roof notes");
  const main = { path: game, folder: "repo", branch: "main", current: true };
  const roof = { path: roofGame, folder: "roof", branch: "roof-kit", current: false };
  const broken = { path: join(temp, "broken"), folder: "broken", branch: "broken", current: false };
  await mkdir(join(temp, "broken-state"));
  await writeFile(join(temp, "broken-state", "runs.sqlite"), "not a database");
  let found = [main, roof, broken];
  const runs = new ProjectRuns(game, (path) => (path === broken.path ? join(temp, "broken-state", "runs.sqlite") : stateDatabase(path)), () => found, 0);
  t.after(() => runs.close());

  assert.deepEqual(runs.list().map((r) => r.name).sort(), ["Main notes", "Roof notes"]);
  const before = runs.version();
  found = [main];
  assert.notEqual(runs.version(), before, "a removed worktree changes the version");
  assert.deepEqual(runs.list().map((r) => [r.name, r.checkout]), [["Main notes", undefined]]);
});
