import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const { layoutWorkflow } = await import(new URL("../assets/viewer/graph.js", import.meta.url));

// Every route must leave its own card and arrive at its own card, and routes
// to different steps never share an arrowhead.
function assertDrawn(wf, width) {
  const layout = layoutWorkflow(wf, { width, compact: width < 600, called: (f) => f });
  const nodes = new Map(layout.nodes.map((n) => [n.id, n]));
  const onEdge = (p, n) => {
    const dx = Math.max(n.x - p.x, 0, p.x - (n.x + n.w));
    const dy = Math.max(n.y - p.y, 0, p.y - (n.y + n.h));
    const inside = p.x > n.x + 0.5 && p.x < n.x + n.w - 0.5 && p.y > n.y + 0.5 && p.y < n.y + n.h - 0.5;
    return !inside && Math.hypot(dx, dy) < 0.5;
  };
  assert.equal(layout.nodes.filter((n) => wf.steps.some((s) => s.id === n.id)).length, wf.steps.length);
  const heads = new Map();
  for (const edge of layout.edges) {
    assert.ok(onEdge(edge.points[0], nodes.get(edge.from)), `${edge.id} leaves ${edge.from}`);
    assert.ok(onEdge(edge.points.at(-1), nodes.get(edge.to)), `${edge.id} reaches ${edge.to}`);
    const end = edge.points.at(-1);
    const key = `${Math.round(end.x)},${Math.round(end.y)}`;
    assert.ok(!heads.has(key) || heads.get(key) === edge.to, `${edge.id} shares an arrowhead with a route to ${heads.get(key)}`);
    heads.set(key, edge.to);
  }
  for (const a of layout.nodes)
    for (const b of layout.nodes)
      if (a.id < b.id)
        assert.ok(!(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h), `${a.id} overlaps ${b.id}`);
}
const repo = fileURLToPath(new URL("../", import.meta.url));
const bin = join(repo, "bin/overmaind");

const RELEASE = `# Release a batch

Prepare assets in parallel and review them until approved.

\`\`\`flow
inputs: [assets]
outputs:
  shipped: $steps.ship.note
\`\`\`

## Plan the batch

Decide what each asset needs.

## Build assets

\`\`\`flow
call: ./asset.md
each: $input.assets
parallel: 2
with:
  name: $item
\`\`\`

## Review

Review the built assets.

| Outcome | Next step |
| --- | --- |
| \`approve\` | [Ship](#ship) |
| \`rework\` | [Plan the batch](#plan-the-batch) |

## Ship

Ship it.
`;

const ASSET = `# Produce one asset

\`\`\`flow
inputs: [name]
outputs:
  name: $input.name
\`\`\`

## Model the mesh

Model it.

## Inspect

Inspect the mesh.

| Outcome | Next step |
| --- | --- |
| \`ok\` | [Finish](#end) |
| \`redo\` | [Model the mesh](#model-the-mesh) |
`;

async function fixture(t) {
  const temp = await mkdtemp(join(tmpdir(), "overmaind-viewer-"));
  const project = join(temp, "project");
  const state = join(temp, "state");
  await mkdir(join(project, ".overmaind", "workflows"), { recursive: true });
  t.after(() => rm(temp, { recursive: true, force: true }));
  const env = { ...process.env, OVERMAIND_STATE_DIR: state };
  const cli = async (...args) => {
    const { stdout } = await exec(process.execPath, [bin, ...args, "--json"], {
      cwd: project,
      env,
    });
    return JSON.parse(stdout);
  };
  const viewer = async (...args) => {
    const child = spawn(
      process.execPath,
      [bin, "viewer", "--port", "0", "--json", ...args],
      { cwd: project, env, stdio: ["ignore", "pipe", "pipe"] },
    );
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
  return { project, state, cli, viewer };
}

// Raw request so a test can choose the Host header and method.
function raw(url, { method = "GET", host } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      { method, headers: host ? { Host: host } : {} },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () =>
          resolve({ status: res.statusCode, headers: res.headers, body }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

const getJSON = async (base, path) => {
  const res = await fetch(new URL(path, base));
  return { status: res.status, body: await res.json() };
};

test("the viewer discovers reusable steps and links each workflow use", async (t) => {
  const { project, cli, viewer } = await fixture(t);
  const library = join(project, "step-library");
  await mkdir(library);
  await symlink(library, join(project, ".overmaind", "steps"), "dir");
  await writeFile(join(library, "inspect.md"), `# Inspect a sample

\`\`\`flow
inputs:
  sample: The sample to inspect.
outcomes:
  recorded: The findings are recorded.
\`\`\`

Read the supplied sample and record the findings.
`);
  await writeFile(join(library, "broken.md"), "Requires a title.");
  await writeFile(join(project, "draft.md"), "# Ordinary project notes");
  await writeFile(join(project, ".overmaind", "workflows", "batch.md"), `# Batch inspection

## Check the first sample

\`\`\`flow
use: ../steps/inspect.md
with: {sample: first-sample}
\`\`\`

## Check the second sample

\`\`\`flow
use: ../steps/inspect.md
with: {sample: second-sample}
\`\`\`
`);
  const base = await viewer();
  const file = ".overmaind/steps/inspect.md";
  const detail = "/api/steps/" + encodeURIComponent(file);
  const lookup = (path) => getJSON(base, path);
  const list = (await lookup("/api/steps")).body;
  assert.equal(list.find((s) => s.file === file).title, "Inspect a sample");
  assert.match(list.find((s) => s.file.endsWith("/broken.md")).problem, /title/i);
  const step = (await lookup(detail)).body;
  assert.deepEqual(step.inputs, [{ name: "sample", description: "The sample to inspect." }]);
  assert.deepEqual(step.outcomes, [{ name: "recorded", description: "The findings are recorded." }]);
  assert.deepEqual(step.uses.map((use) => [use.file, use.step]), [
    [".overmaind/workflows/batch.md", "check-the-first-sample"],
    [".overmaind/workflows/batch.md", "check-the-second-sample"],
  ]);
  assert.equal((await lookup("/api/steps/draft.md")).status, 404);
  assert.deepEqual(step.uses[0].with, [{ name: "sample", value: "first-sample" }]);
  assert.deepEqual(step.uses[0].routes, [
    { outcome: "recorded", to: "check-the-second-sample", toTitle: "Check the second sample" },
  ]);
  assert.equal((await cli("steps", "inspect")).instructions, "Read the supplied sample and record the findings.");
  assert.ok((await cli("steps")).some((entry) => entry.file.endsWith("/broken.md") && entry.error));
  await assert.rejects(cli("validate"), /broken\.md/);

  await writeFile(join(project, ".overmaind", "workflows", "invalid.md"), `# A missing binding

## Inspect

\`\`\`flow
use: ../steps/inspect.md
with: {different: wrong}
\`\`\`
`);
  const workflows = (await lookup("/api/workflows")).body;
  assert.match(workflows.find((flow) => flow.name === "invalid").problem, /bind exactly the inputs.*sample/);

  const unused = ".overmaind/steps/format.md";
  await writeFile(join(library, "format.md"), "# Format a document\n\nFormat the supplied text.");
  assert.ok((await lookup("/api/steps")).body.some((s) => s.file === unused));
  assert.deepEqual((await lookup("/api/steps/" + encodeURIComponent(unused))).body.uses, []);
});

test("describing existing reusable bindings preserves an outstanding visit claim", async (t) => {
  const { project, cli } = await fixture(t);
  const steps = join(project, ".overmaind", "steps");
  await mkdir(steps, { recursive: true });
  const step = join(steps, "inspect.md");
  const content = "# Inspect a sample\n\nRead the supplied sample and record the findings.";
  await writeFile(step, content);
  await writeFile(join(project, ".overmaind", "workflows", "inspection.md"), `# Inspect

## Check the sample

\`\`\`flow
use: ../steps/inspect.md
with: {sample: first-sample}
\`\`\`
`);
  const start = await cli("start", "inspection");
  await writeFile(step, content + "\n\n```flow\ninputs: {sample: The sample to inspect.}\n```\n");
  const resumed = await cli("resume", start.run, "--claim", start.claim);
  assert.equal(resumed.visit, start.visit);
  assert.deepEqual(resumed.inputNotes, { sample: "The sample to inspect." });
  const finished = await cli("done", start.run, start.visit, "--claim", start.claim);
  assert.equal(finished.status, "finished");
});

test("a reusable step's icon reaches the viewer and leaves visits and revisions alone", async (t) => {
  const { project, cli, viewer } = await fixture(t);
  const steps = join(project, ".overmaind", "steps");
  await mkdir(steps, { recursive: true });
  const step = join(steps, "inspect.md");
  const flow = (extra) => "# Inspect a sample\n\n```flow\n" + extra + "inputs: {sample: The sample to inspect.}\n```\n\nRead the sample.\n";
  await writeFile(step, flow(""));
  await writeFile(join(project, ".overmaind", "workflows", "inspection.md"), `# Inspect

## Check the sample

\`\`\`flow
use: ../steps/inspect.md
with: {sample: first-sample}
\`\`\`
`);
  const start = await cli("start", "inspection");
  await writeFile(step, flow("icon: Search\niconColor: teal\n"));
  const resumed = await cli("resume", start.run, "--claim", start.claim);
  assert.equal(resumed.visit, start.visit);
  assert.equal(resumed.revision, start.revision);
  assert.equal(JSON.stringify(resumed).includes("icon"), false);
  const base = await viewer();
  const entry = (await getJSON(base, "/api/steps")).body.find((s) => s.name === "inspect");
  assert.deepEqual([entry.icon, entry.iconColor], ["search", "teal"]);
  const detail = (await getJSON(base, "/api/steps/" + encodeURIComponent(".overmaind/steps/inspect.md"))).body;
  assert.deepEqual([detail.icon, detail.iconColor], ["search", "teal"]);
  assert.equal((await cli("done", start.run, start.visit, "--claim", start.claim)).status, "finished");
  await writeFile(step, flow("icon: not an icon\n"));
  await assert.rejects(cli("validate"), /icon must be an icon name/);
});

function events(base) {
  const controller = new AbortController();
  const seen = [];
  const waiters = [];
  const ready = fetch(new URL("/api/events", base), {
    signal: controller.signal,
  }).then(async (res) => {
    assert.match(res.headers.get("content-type"), /text\/event-stream/);
    const decoder = new TextDecoder();
    let buffer = "";
    (async () => {
      try {
        for await (const chunk of res.body) {
          buffer += decoder.decode(chunk, { stream: true });
          let i;
          while ((i = buffer.indexOf("\n\n")) >= 0) {
            const frame = buffer.slice(0, i);
            buffer = buffer.slice(i + 2);
            if (frame.startsWith("event: change")) {
              seen.push(JSON.parse(frame.split("data: ")[1]).version);
              for (const w of waiters.splice(0)) w();
            }
          }
        }
      } catch {}
    })();
  });
  const next = (count) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no change event")), 5000);
      const check = () =>
        seen.length >= count
          ? (clearTimeout(timer), resolve(seen.at(-1)))
          : waiters.push(check);
      check();
    });
  return { ready, next, seen, close: () => controller.abort() };
}

test("viewer serves packaged assets read-only and never creates project state", async (t) => {
  const { state, viewer } = await fixture(t);
  const base = await viewer();
  assert.equal(base.hostname, "127.0.0.1");

  const runs = await getJSON(base, "/api/runs");
  assert.deepEqual(runs.body, []);
  assert.equal(existsSync(state), false, "the viewer must not create state");

  const page = await raw(base);
  assert.equal(page.status, 200);
  assert.match(page.headers["content-type"], /text\/html/);
  assert.match(page.headers["content-security-policy"], /default-src 'none'/);
  assert.match(page.headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.equal(page.headers["x-content-type-options"], "nosniff");
  assert.match(page.body, /\/assets\/app\.js/);
  for (const [name, type] of [
    ["app.js", /javascript/],
    ["app.css", /text\/css/],
    ["icon.svg", /svg/],
  ]) {
    const asset = await raw(new URL("/assets/" + name, base));
    assert.equal(asset.status, 200, name);
    assert.match(asset.headers["content-type"], type);
  }
  assert.equal((await raw(new URL("/assets/../package.json", base))).status, 404);
  assert.equal((await raw(new URL("/assets/x.js", base))).status, 404);

  assert.equal((await raw(new URL("/api/runs", base), { method: "POST" })).status, 405);
  assert.equal(
    (await raw(new URL("/api/runs", base), { host: "attacker.example" })).status,
    421,
  );
  assert.equal(
    (await raw(new URL("/api/runs", base), { host: "localhost:1" })).status,
    200,
  );
  assert.equal((await getJSON(base, "/api/runs/not-a-run")).status, 404);
  assert.equal(
    (await getJSON(base, "/api/runs/00000000-0000-4000-8000-000000000000")).status,
    404,
  );
  assert.deepEqual((await getJSON(base, "/api/project")).body, { name: "Project", folder: "project", branch: null, detached: null });
});

test("the header names the project after its repository and shows the checked-out branch", async (t) => {
  const { projectInfo, humanName } = await import(new URL("../dist/viewer/project-info.js", import.meta.url));
  assert.equal(humanName("auto-warriors"), "Auto warriors");
  assert.equal(humanName("Corebane.git"), "Corebane");
  assert.equal(humanName("overmAInd"), "overmAInd");

  const root = await mkdtemp(join(tmpdir(), "overmaind-name-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const main = join(root, "auto-warriors");
  await mkdir(main);
  const git = (cwd, ...args) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd });
  await git(main, "init", "-q", "-b", "main");
  await git(main, "commit", "-q", "--allow-empty", "-m", "first");
  // A worktree's folder is often named after its branch; the project is not.
  const wt = join(root, "battlefield-workflow");
  await git(main, "worktree", "add", "-q", "-b", "feature/battlefield", wt);
  assert.deepEqual(projectInfo(wt), { name: "Auto warriors", folder: "battlefield-workflow", branch: "feature/battlefield", detached: null });

  await git(main, "remote", "add", "origin", "git@github.com:Example/Corebane.git");
  assert.equal(projectInfo(wt).name, "Corebane");

  await git(wt, "checkout", "-q", "--detach");
  const info = projectInfo(wt);
  assert.equal(info.branch, null);
  assert.match(info.detached, /^[0-9a-f]{7,}$/);
});

test("the extensions page lists what each enabled extension adds and reports each problem beside it", async (t) => {
  const { project, viewer } = await fixture(t);
  const base = await viewer();
  assert.deepEqual((await getJSON(base, "/api/extensions")).body, { extensions: [], toolOrigins: [], exportRoots: [], problems: [] });
  await mkdir(join(project, "tools"));
  await writeFile(join(project, ".overmaind/extensions.json"), JSON.stringify({
    version: 1, enabled: ["tools/studio.json", "tools/next.json", "tools/gone.json", "tools/copy.json"], exportRoots: ["exports"], toolOrigins: ["https://review.example"],
  }));
  await writeFile(join(project, ".overmaind/extensions.local.json"), JSON.stringify({ version: 1, toolOrigins: ["http://127.0.0.1:4321"] }));
  const studio = { version: 1, id: "studio", title: "Studio", description: "Drafts and their reviews.", capabilities: { "visit-results/v1": { types: { draft: { label: "Draft", presentations: ["image", "file"] } } } } };
  await writeFile(join(project, "tools/studio.json"), JSON.stringify(studio));
  await writeFile(join(project, "tools/next.json"), JSON.stringify({ version: 2, id: "next", capabilities: {} }));
  await writeFile(join(project, "tools/copy.json"), JSON.stringify({ ...studio, capabilities: { "later/v1": {} } }));
  const { body } = await getJSON(base, "/api/extensions");
  assert.deepEqual(body.extensions[0], {
    file: "tools/studio.json", id: "studio", title: "Studio", description: "Drafts and their reviews.", problems: [],
    capabilities: [{ name: "visit-results/v1", supported: true, types: [{ id: "studio/draft", label: "Draft", presentations: ["image", "file"] }] }],
  });
  assert.match(body.extensions[1].problems[0], /manifest version 2/);
  assert.deepEqual(body.extensions[2].problems, ["The manifest file does not exist."]);
  assert.match(body.extensions[3].problems.join(" "), /already uses the id studio.*later\/v1/);
  assert.deepEqual(body.toolOrigins, [{ origin: "https://review.example", scope: "project" }, { origin: "http://127.0.0.1:4321", scope: "machine" }]);
  assert.deepEqual(body.exportRoots, ["exports"]);
  assert.deepEqual(body.problems, []);
});

const PLAN = `# Plan the stages

## Propose

Propose the optional stages, then ask the person.

| Outcome | Next step |
| --- | --- |
| \`accepted\` | [Build](#build) |
| \`revise\` | [Propose](#propose) |

## Build

Build what was approved.
`;

test("a person answers a decision in the viewer and the next agent receives their words", async (t) => {
  const { project, cli, viewer } = await fixture(t);
  await writeFile(join(project, ".overmaind/workflows/plan.md"), PLAN);
  const work = await cli("start", "plan");
  await writeFile(join(project, "plan.md"), "| Stage | Run? |\n| --- | --- |\n| Towers | yes |\n");
  await cli("wait", work.run, work.visit, "--claim=" + work.claim, "--reason", "Approve the stage plan", "--question", "@plan.md");
  const base = await viewer();
  const run = (await getJSON(base, "/api/runs/" + work.run)).body.runs[0];
  const { decision } = run.visits[0];
  assert.deepEqual(decision.outcomes, [{ name: "accepted" }, { name: "revise" }]);
  assert.equal(decision.question[0].t, "table");
  const page = await (await fetch(base)).text();
  const token = /name="overmaind-token" content="([^"]+)"/.exec(page)[1];
  assert.ok(token.length > 20 && !page.includes("__OVERMAIND_TOKEN__"));
  const url = new URL("/api/runs/" + work.run + "/visits/1/answer", base);
  const post = (body, headers = {}) =>
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Overmaind-Token": token, ...headers }, body: JSON.stringify(body) })
      .then(async (res) => ({ status: res.status, body: await res.json() }));
  const asked = decision.asked;
  // Another page cannot answer: it has no token, or names itself as another origin.
  assert.equal((await post({ outcome: "accepted", asked }, { "X-Overmaind-Token": "nope" })).status, 403);
  assert.equal((await post({ outcome: "accepted", asked }, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await post({ outcome: "accepted", asked: "2000-01-01T00:00:00.000Z" })).status, 409);
  assert.equal((await post({ outcome: "maybe", asked })).status, 400);
  const sent = await post({ outcome: "revise", words: "Drop the towers.", asked });
  assert.deepEqual(sent, { status: 200, body: { answered: true } });
  assert.deepEqual((await post({ outcome: "revise", words: "Drop the towers.", asked })).body, { answered: false });
  assert.equal((await post({ outcome: "accepted", asked })).status, 409);

  const after = (await getJSON(base, "/api/runs/" + work.run)).body.runs[0];
  assert.equal(after.visits[0].outcome, "revise");
  assert.equal(after.visits[0].decision, undefined);
  assert.equal(after.visits[0].answer.words, "Drop the towers.");
  assert.equal(after.visits[0].answer.via, "viewer");
  assert.equal(after.visits[0].answer.question[0].t, "table");
  // The agent that asked holds nothing now; the next agent picks up the revision.
  const next = await cli("resume", work.run);
  assert.equal(next.step, "propose");
  assert.deepEqual(next.previous, { words: "Drop the towers." });
});

test("a person changes an answer until the step after it finishes", async (t) => {
  const { project, cli, viewer } = await fixture(t);
  await writeFile(join(project, ".overmaind/workflows/plan.md"), PLAN);
  const work = await cli("start", "plan");
  await cli("wait", work.run, work.visit, "--claim=" + work.claim, "--reason", "Approve the stage plan", "--approval");
  const base = await viewer();
  const token = /name="overmaind-token" content="([^"]+)"/.exec(await (await fetch(base)).text())[1];
  const post = (n, body) =>
    fetch(new URL("/api/runs/" + work.run + "/visits/" + n + "/answer", base), { method: "POST", headers: { "Content-Type": "application/json", "X-Overmaind-Token": token }, body: JSON.stringify(body) })
      .then(async (res) => ({ status: res.status, body: await res.json() }));
  const visits = async () => (await getJSON(base, "/api/runs/" + work.run)).body.runs[0].visits;
  const { asked } = (await visits())[0].decision;
  // A misclick: the person meant to send the work back.
  assert.equal((await post(1, { outcome: "accepted", words: "This is wrong.", asked })).status, 200);
  let [first, build] = await visits();
  assert.equal(build.step, "build");
  assert.deepEqual(first.answer.change, [{ name: "accepted" }, { name: "revise" }]);
  // The agent building has taken the work; the change still sets it aside.
  const builder = await cli("resume", work.run);
  assert.equal(builder.step, "build");
  const stale = await post(1, { outcome: "revise", words: "This is wrong.", asked: "2000-01-01T00:00:00.000Z", change: true });
  assert.equal(stale.status, 409, JSON.stringify(stale.body));
  assert.deepEqual(await post(1, { outcome: "revise", words: "This is wrong.", asked: first.answer.at, change: true }), { status: 200, body: { answered: true } });
  [first, build] = await visits();
  assert.equal(first.outcome, "revise");
  assert.deepEqual([first.answer.via, first.answer.replaced.outcome], ["viewer", "accepted"]);
  assert.equal(build.superseded, true);
  await assert.rejects(cli("done", work.run, builder.visit, "--claim", builder.claim), (e) => /STALE_VISIT|no longer current/.test(e.stdout + e.message));
  const again = await cli("resume", work.run);
  assert.equal(again.step, "propose");
  assert.deepEqual(again.previous, { words: "This is wrong." });
  // Once the step after it finishes, the answer stands.
  await cli("done", work.run, again.visit, "--claim", again.claim, "--outcome", "accepted");
  assert.equal((await visits())[0].answer.change, undefined);
  await assert.rejects(cli("answer", work.run, work.visit, "--change", "--outcome", "accepted", "--relay", "chat"), (e) => /can no longer be changed/.test(e.stdout + e.message));
});

test("a question shows the images its Markdown names, with no extension", async (t) => {
  const { project, cli, viewer } = await fixture(t);
  await writeFile(join(project, ".overmaind/workflows/plan.md"), PLAN);
  const sharp = (await import("sharp")).default;
  await mkdir(join(project, "notes"));
  const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#22aacc" } }).png().toBuffer();
  await writeFile(join(project, "notes/marked.png"), png);
  await writeFile(join(project, "notes/data.txt"), "not an image");
  const work = await cli("start", "plan");
  const ask = (body) => writeFile(join(project, "notes/brief.md"), body).then(() =>
    cli("wait", work.run, work.visit, "--claim=" + work.claim, "--reason", "Confirm the noise", "--question", "@notes/brief.md"));
  await assert.rejects(ask("![x](../../outside.png)"), (e) => /outside the project/.test(e.stdout + e.message));
  await assert.rejects(ask("![x](data.txt)"), (e) => /not an image/.test(e.stdout + e.message));
  // A self-contained GLB and a WAV are shown too.
  const json = Buffer.from(JSON.stringify({ asset: { version: "2.0" } }).padEnd(28, " "));
  const glb = Buffer.alloc(20 + json.length);
  glb.write("glTF", 0); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(glb.length, 8); glb.writeUInt32LE(json.length, 12); glb.writeUInt32LE(0x4e4f534a, 16); json.copy(glb, 20);
  await writeFile(join(project, "notes/cage.glb"), glb);
  const wav = Buffer.alloc(44 + 80);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + 80, 4); wav.write("WAVE", 8);
  await writeFile(join(project, "notes/creak.wav"), wav);
  // An MP4 clip plays too, seekable by byte range.
  const mp4 = Buffer.alloc(64);
  mp4.writeUInt32BE(24, 0); mp4.write("ftypisom", 4);
  await writeFile(join(project, "notes/sway.mp4"), mp4);
  await ask("Where the noise is:\n\n![Marked plates](marked.png)\n\nKeep ![inline](./marked.png) and ![remote](https://example.com/a.png).\n\n![Cage](cage.glb) ![Creak](creak.wav) ![Sway](sway.mp4)");

  const base = await viewer();
  const visit = (await getJSON(base, "/api/runs/" + work.run)).body.runs[0].visits[0];
  assert.equal(visit.attachmentCount, 0);
  const figure = visit.decision.question[1].c[0];
  assert.equal(figure.t, "img");
  assert.equal(figure.alt, "Marked plates");
  assert.equal(visit.decision.question[2].c[1].src, figure.src, "the same file is published once");
  assert.deepEqual(visit.decision.question[2].c.at(-2), { t: "text", v: "[remote]" });
  assert.deepEqual(visit.decision.question[3].c.filter((n) => n.t === "img").map((n) => [n.alt, n.kind, n.size]), [["Cage", "model", glb.length], ["Creak", "audio", wav.length], ["Sway", "video", mp4.length]]);
  const clip = visit.decision.question[3].c.find((n) => n.kind === "video");
  const part = await fetch(new URL(clip.src, base), { headers: { Range: "bytes=4-11" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-type"), "video/mp4");
  assert.equal(Buffer.from(await part.arrayBuffer()).toString("ascii"), "ftypisom");
  assert.equal(figure.kind, "image");
  const image = await fetch(new URL(figure.src, base));
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  assert.deepEqual((await getJSON(base, "/api/runs/" + work.run + "/visits/1/attachments")).body.attachments, []);

  // Asking again with another image shows the new one.
  await writeFile(join(project, "notes/second.png"), await sharp({ create: { width: 20, height: 20, channels: 3, background: "#cc2222" } }).png().toBuffer());
  await ask("Now this:\n\n![Second](second.png)");
  const again = (await getJSON(base, "/api/runs/" + work.run)).body.runs[0].visits[0].decision.question[1].c[0];
  assert.equal(again.alt, "Second");
  assert.notEqual(again.src, figure.src);
  assert.equal((await fetch(new URL(again.src, base))).status, 200);
});

test("audio takes play in the viewer and can be judged in a review", async (t) => {
  const { project, cli, viewer } = await fixture(t);
  await writeFile(join(project, ".overmaind/workflows/plan.md"), PLAN);
  const { createHash } = await import("node:crypto");
  await mkdir(join(project, "exports"));
  // A tenth of a second of 8 kHz silence.
  const samples = Buffer.alloc(800);
  const wav = Buffer.alloc(44);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + samples.length, 4); wav.write("WAVE", 8);
  wav.write("fmt ", 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34);
  wav.write("data", 36); wav.writeUInt32LE(samples.length, 40);
  const take = Buffer.concat([wav, samples]);
  await writeFile(join(project, "exports/take.wav"), take);
  const sha256 = createHash("sha256").update(take).digest("hex");
  await writeFile(join(project, ".overmaind/extensions.json"), JSON.stringify({ version: 1, enabled: ["tool.json"], exportRoots: ["exports"] }));
  await writeFile(join(project, "decide.mjs"), `import { readFileSync, writeFileSync } from "node:fs";
writeFileSync("decided.json", readFileSync(0, "utf8"));
console.log(JSON.stringify({ outcome: "accepted", result: {} }));`);
  await writeFile(join(project, "tool.json"), JSON.stringify({
    version: 1, id: "studio", capabilities: {
      "visit-results/v1": { types: { sound: { label: "Sound", presentations: ["audio", "file"] }, blob: { label: "Blob", presentations: ["file"] } } },
      "reviews/v1": { kinds: { listen: { label: "Listening review", decide: [process.execPath, "./decide.mjs"], verdicts: [{ name: "keep" }, { name: "redo" }] } } },
    },
  }));
  const stage = async (type, mediaType) => {
    await writeFile(join(project, "manifest.json"), JSON.stringify({ type, record: "sound/1", title: "Door creak", artifacts: [{ role: "take", slot: "a", label: "Take A", file: "exports/take.wav", mediaType, sha256 }] }));
    return cli("artifacts", "stage", "--manifest", "@manifest.json");
  };
  await assert.rejects(stage("studio/sound", "audio/ogg"), (e) => /Audio signature/.test(e.stdout + e.message));
  const { receipt } = await stage("studio/sound", "audio/wav");
  const { receipt: plain } = await stage("studio/blob", "audio/wav");
  const work = await cli("start", "plan");
  const asking = await cli("wait", work.run, work.visit, "--claim=" + work.claim, "--reason", "Listen to the takes",
    "--review", "studio/listen", "--publication", receipt, "--relation", "made");
  assert.deepEqual(asking.review.items.map((i) => i.label), ["Take A"]);
  await cli("artifacts", "stage", "--manifest", "@manifest.json");

  const base = await viewer();
  const [sound] = (await getJSON(base, "/api/runs/" + work.run + "/visits/1/attachments")).body.attachments;
  assert.equal(sound.artifacts[0].mediaType, "audio/wav");
  const played = await fetch(new URL(sound.artifacts[0].url, base), { headers: { Range: "bytes=0-11" } });
  assert.equal(played.status, 206);
  assert.equal(played.headers.get("content-type"), "audio/wav");
  assert.equal(played.headers.get("content-disposition"), "inline");
  assert.match(played.headers.get("content-security-policy") ?? (await fetch(base)).headers.get("content-security-policy"), /media-src 'self'/);
  const { review } = (await getJSON(base, "/api/runs/" + work.run)).body.runs[0].visits[0].decision;
  assert.equal(review.items[0].mediaType, "audio/wav");
  // A type that does not offer audio keeps the take as a download.
  const other = await cli("start", "plan");
  await cli("wait", other.run, other.visit, "--claim=" + other.claim, "--reason", "Look", "--publication", plain, "--relation", "made");
  const [blob] = (await getJSON(base, "/api/runs/" + other.run + "/visits/1/attachments")).body.attachments;
  assert.equal(blob.artifacts[0].mediaType, "application/octet-stream");
  // An agent passing on a review heard elsewhere: the tool learns where.
  await cli("answer", work.run, work.visit, "--verdicts", JSON.stringify({ items: [{ id: asking.review.items[0].id, verdict: "keep" }] }), "--relay", "Notifai");
  const told = JSON.parse(await readFile(join(project, "decided.json"), "utf8"));
  assert.deepEqual([told.answeredIn, told.relay], ["relay", "Notifai"]);
});

test("video clips play in the viewer and can be judged in a review", async (t) => {
  const { project, cli, viewer } = await fixture(t);
  await writeFile(join(project, ".overmaind/workflows/plan.md"), PLAN);
  const { createHash } = await import("node:crypto");
  await mkdir(join(project, "exports"));
  const clip = Buffer.alloc(96);
  clip.writeUInt32BE(24, 0); clip.write("ftypisom", 4);
  await writeFile(join(project, "exports/sway.mp4"), clip);
  const sha256 = createHash("sha256").update(clip).digest("hex");
  await writeFile(join(project, ".overmaind/extensions.json"), JSON.stringify({ version: 1, enabled: ["tool.json"], exportRoots: ["exports"] }));
  await writeFile(join(project, "decide.mjs"), `console.log(JSON.stringify({ outcome: "accepted", result: {} }));`);
  await writeFile(join(project, "tool.json"), JSON.stringify({
    version: 1, id: "studio", capabilities: {
      "visit-results/v1": { types: { motion: { label: "Motion", presentations: ["video", "file"] } } },
      "reviews/v1": { kinds: { watch: { label: "Watching review", decide: [process.execPath, "./decide.mjs"], verdicts: [{ name: "keep" }, { name: "redo" }] } } },
    },
  }));
  const stage = async (mediaType) => {
    await writeFile(join(project, "manifest.json"), JSON.stringify({ type: "studio/motion", record: "motion/1", title: "Forest sway", artifacts: [{ role: "clip", slot: "a", label: "Whole scene", file: "exports/sway.mp4", mediaType, sha256 }] }));
    return cli("artifacts", "stage", "--manifest", "@manifest.json");
  };
  await assert.rejects(stage("video/webm"), (e) => /Video signature/.test(e.stdout + e.message));
  const { receipt } = await stage("video/mp4");
  const work = await cli("start", "plan");
  // The question shows the clip too; what a question shows is never an item to judge.
  await writeFile(join(project, "q.md"), "Does it sway?\n\n![Sway](exports/sway.mp4)\n");
  const asking = await cli("wait", work.run, work.visit, "--claim=" + work.claim, "--reason", "Watch the sway",
    "--question", "@q.md", "--review", "studio/watch", "--publication", receipt, "--relation", "made");
  assert.deepEqual(asking.review.items.map((i) => i.label), ["Whole scene"]);

  const base = await viewer();
  const [motion] = (await getJSON(base, "/api/runs/" + work.run + "/visits/1/attachments")).body.attachments;
  assert.equal(motion.artifacts[0].mediaType, "video/mp4");
  const played = await fetch(new URL(motion.artifacts[0].url, base), { headers: { Range: "bytes=4-11" } });
  assert.equal(played.status, 206);
  assert.equal(played.headers.get("content-type"), "video/mp4");
  assert.equal(Buffer.from(await played.arrayBuffer()).toString("ascii"), "ftypisom");
  const { review } = (await getJSON(base, "/api/runs/" + work.run)).body.runs[0].visits[0].decision;
  assert.deepEqual(review.items.map((i) => i.mediaType), ["video/mp4"]);
});

test("a kind that judges publications asks one verdict per change, with its files as views", async (t) => {
  const { project, cli, viewer } = await fixture(t);
  await writeFile(join(project, ".overmaind/workflows/plan.md"), PLAN);
  const { createHash } = await import("node:crypto");
  await mkdir(join(project, "exports"));
  const clip = (n) => { const b = Buffer.alloc(64 + n); b.writeUInt32BE(24, 0); b.write("ftypisom", 4); return b; };
  const files = [["whole", "Whole screen"], ["river", "River"], ["gate", "Gate"]];
  for (const [i, [slot]] of files.entries()) await writeFile(join(project, "exports", slot + ".mp4"), clip(i));
  await writeFile(join(project, ".overmaind/extensions.json"), JSON.stringify({ version: 1, enabled: ["tool.json"], exportRoots: ["exports"] }));
  await writeFile(join(project, "decide.mjs"), `import { readFileSync, writeFileSync } from "node:fs";
writeFileSync("decided.json", readFileSync(0, "utf8"));
console.log(JSON.stringify({ outcome: "accepted", result: {} }));`);
  const tool = (items) => writeFile(join(project, "tool.json"), JSON.stringify({
    version: 1, id: "studio", capabilities: {
      "visit-results/v1": { types: { motion: { label: "Motion", presentations: ["video", "file"] } } },
      "reviews/v1": { kinds: { change: { label: "Change review", items, decide: [process.execPath, "./decide.mjs"], verdicts: [{ name: "keep" }, { name: "redo" }] } } },
    },
  }));
  await tool("rows");
  await assert.rejects(cli("extensions", "list"), (e) => /files or publications/.test(e.stdout + e.message));
  await tool("publications");
  const artifacts = await Promise.all(files.map(async ([slot, label]) => ({ role: "clip", slot, label, file: "exports/" + slot + ".mp4", mediaType: "video/mp4", sha256: createHash("sha256").update(await readFile(join(project, "exports", slot + ".mp4"))).digest("hex") })));
  await writeFile(join(project, "manifest.json"), JSON.stringify({ type: "studio/motion", record: "forge/3", title: "Forge motion", artifacts }));
  const { receipt } = await cli("artifacts", "stage", "--manifest", "@manifest.json");
  const work = await cli("start", "plan");
  const asking = await cli("wait", work.run, work.visit, "--claim=" + work.claim, "--reason", "Watch the forge", "--review", "studio/change", "--publication", receipt, "--relation", "made");
  assert.deepEqual(asking.review.items.map(({ label, slot, views }) => ({ label, slot, views })), [{ label: "Forge motion", slot: null, views: ["Whole screen", "River", "Gate"] }]);

  const base = await viewer();
  const { review } = (await getJSON(base, "/api/runs/" + work.run)).body.runs[0].visits[0].decision;
  assert.equal(review.items.length, 1);
  assert.deepEqual(review.items[0].views.map((v) => [v.label, v.mediaType]), files.map(([, label]) => [label, "video/mp4"]));
  assert.equal(review.items[0].url, review.items[0].views[0].url);
  const [id] = asking.review.items.map((i) => i.id);
  await assert.rejects(cli("answer", work.run, work.visit, "--verdicts", JSON.stringify({ items: [{ id: id + ":whole", verdict: "keep" }] }), "--relay", "chat"), (e) => /Judge only the items on this step: [0-9a-f]+ \(Forge motion\)/.test(e.stdout + e.message));
  await cli("answer", work.run, work.visit, "--verdicts", JSON.stringify({ items: [{ id, verdict: "redo", comment: "The river is too fast" }] }), "--relay", "chat");
  const told = JSON.parse(await readFile(join(project, "decided.json"), "utf8"));
  assert.deepEqual(told.items, [{ id, record: "forge/3", type: "studio/motion", title: "Forge motion", slot: null, role: null, label: "Forge motion", views: files.map(([slot, label]) => ({ slot, role: "clip", label })), verdict: "redo", comment: "The river is too fast" }]);
  const answered = (await getJSON(base, "/api/runs/" + work.run)).body.runs[0].visits[0].answer;
  assert.deepEqual(answered.review.items.map((i) => [i.label, i.verdict]), [["Forge motion", "redo"]]);
});

test("a claimed wait can replace a stale review with the corrected publication", async (t) => {
  const { project, state, cli, viewer } = await fixture(t);
  const { createHash } = await import("node:crypto");
  await writeFile(join(project, ".overmaind/workflows/plan.md"), PLAN);
  await mkdir(join(project, "exports"));
  await writeFile(join(project, ".overmaind/extensions.json"), JSON.stringify({ version: 1, enabled: ["tool.json"], exportRoots: ["exports"] }));
  await writeFile(join(project, "tool.json"), JSON.stringify({ version: 1, id: "studio", capabilities: {
    "visit-results/v1": { types: { capture: { label: "Capture", presentations: ["file"] } } },
    "reviews/v1": { kinds: { capture: { label: "Check capture", items: "publications", decide: [process.execPath, "./decide.mjs"], verdicts: [{ name: "keep" }, { name: "redo" }] } } },
  } }));
  await writeFile(join(project, "decide.mjs"), `
import { appendFileSync, readFileSync } from "node:fs";
const { items } = JSON.parse(readFileSync(0, "utf8"));
appendFileSync("calls", items.map(i => i.record).join(",") + "\\n");
if (items.some(i => i.record !== "corrected")) throw Error("stale capture");
console.log(JSON.stringify({ outcome: "accepted" }));
`);
  const stage = async (record) => {
    const file = "exports/" + record + ".txt";
    await writeFile(join(project, file), record);
    const sha256 = createHash("sha256").update(record).digest("hex");
    const manifest = { type: "studio/capture", record, title: record, artifacts: [{ slot: "hud", role: "capture", label: "HUD", mediaType: "text/plain", file, sha256 }] };
    await writeFile(join(project, "manifest.json"), JSON.stringify(manifest));
    return (await cli("artifacts", "stage", "--manifest", "@manifest.json")).receipt;
  };
  const old = await stage("original");
  const corrected = await stage("corrected");
  const other = await stage("unrelated");
  const work = await cli("start", "plan");
  const wait = ["wait", work.run, work.visit, "--claim", work.claim, "--reason", "Check the capture", "--review", "studio/capture"];
  const answer = (ids, ...extra) => cli("answer", work.run, work.visit, "--relay", "chat", "--verdicts",
    JSON.stringify({ items: ids.map(id => ({ id, verdict: "keep", comment: "Checked" })) }), ...extra);
  const history = async () => (await cli("history", work.run)).visits[0];
  await cli(...wait, "--publication", old);
  const both = await cli(...wait, "--publication", corrected);
  const [oldId, correctedId] = both.review.items.map(i => i.id);
  assert.deepEqual(both.review.items.map(i => i.record), ["original", "corrected"]);

  // Format 3 kept one wait for these identical questions, with both receipts on the visit.
  const { DatabaseSync } = await import("node:sqlite");
  const [projectKey] = await readdir(state);
  const db = new DatabaseSync(join(state, projectKey, "runs.sqlite"));
  try {
    const body = JSON.parse(db.prepare("SELECT body FROM sessions WHERE id=?").get(work.run).body);
    const visit = body.runs[work.run].visits[0];
    const [legacy] = visit.waits;
    delete legacy.reviewPublications;
    delete legacy.until;
    visit.waits = [legacy];
    db.prepare("UPDATE sessions SET body=? WHERE id=?").run(JSON.stringify(body), work.run);
    db.exec("PRAGMA user_version=3");
  } finally {
    db.close();
  }
  await assert.rejects(answer([correctedId]), /verdict for original/);
  await assert.rejects(answer([oldId, correctedId]), /stale capture/);
  const base = await viewer();
  const visit = async () => (await getJSON(base, "/api/runs/" + work.run)).body.runs[0].visits[0];
  const legacy = await history();
  const { decision: original } = await visit();
  assert.deepEqual(original.review.items.map(i => i.id), [oldId, correctedId]);
  assert.deepEqual(await cli("migrate"), { storageFormat: 4 });
  assert.deepEqual(await history(), legacy);
  const same = await cli(...wait, "--review-publication", old, "--review-publication", corrected);
  assert.deepEqual(same.review.items, both.review.items);
  const before = await history();
  assert.equal(before.waits.length, 1);
  assert.equal(before.waits[0].since, original.asked);

  const scope = ["--review-publication", corrected];
  await assert.rejects(cli(...wait, ...scope, "--review-publication", other), e => /attached to this visit/.test(e.stdout));
  await assert.rejects(cli(...wait, "--publication", other, "--review-publication", "missing"), e => /attached to this visit/.test(e.stdout));
  await assert.rejects(cli(...wait, ...scope, "--claim", "wrong"), e => /current claim/.test(e.stdout));
  assert.deepEqual(await history(), before);
  const current = await cli(...wait, "--publication", corrected, ...scope);
  assert.deepEqual(current.review.items.map(i => i.id), [correctedId]);
  const { decision } = await visit();
  assert.notEqual(decision.asked, original.asked);
  assert.deepEqual(decision.review.items.map(i => i.id), [correctedId]);
  const replaced = await history();
  assert.deepEqual(replaced.publications.map(p => p.receipt), [old, corrected]);
  assert.deepEqual(replaced.waits.at(-2).reviewPublications, [old, corrected]);
  assert.equal(replaced.waits.at(-2).until, decision.asked);
  assert.deepEqual(replaced.waits.at(-1).reviewPublications, [corrected]);
  await cli(...wait, "--publication", corrected, ...scope);
  assert.deepEqual(await history(), replaced);
  await assert.rejects(answer([correctedId], "--asked", original.asked), /changed after it was shown/);
  await assert.rejects(answer([oldId, correctedId]), /Judge only the items/);
  assert.equal((await answer([correctedId])).answered, true);
  await cli("artifacts", "link", work.run, work.visit, "--publication", other, "--relation", "supplied");
  assert.equal((await answer([correctedId])).answered, false);
  assert.deepEqual((await visit()).answer.review.items.map(i => [i.label, i.verdict, i.comment]), [["corrected", "keep", "Checked"]]);
  await assert.rejects(cli(...wait, "--review-publication", old), e => /current visit|current claim/.test(e.stdout));
  assert.deepEqual((await history()).answer.review.items, [{ id: correctedId, verdict: "keep", comment: "Checked" }]);
  assert.equal(await readFile(join(project, "calls"), "utf8"), "original,corrected\ncorrected\n");
  assert.equal((await cli("resume", work.run)).step, "build");
});

test("an extension's review: the person judges each item and the extension picks the outcome", async (t) => {
  const { project, cli, viewer } = await fixture(t);
  await writeFile(join(project, ".overmaind/workflows/plan.md"), PLAN);
  const sharp = (await import("sharp")).default;
  const { createHash } = await import("node:crypto");
  await mkdir(join(project, "exports"));
  const artifacts = [];
  for (const [slot, color] of [["front", "#527a93"], ["side", "#93527a"]]) {
    const bytes = await sharp({ create: { width: 64, height: 64, channels: 3, background: color } }).png().toBuffer();
    await writeFile(join(project, "exports", slot + ".png"), bytes);
    artifacts.push({ role: "view", slot, label: slot === "front" ? "Front" : "Side", file: "exports/" + slot + ".png", mediaType: "image/png", sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  // The tool keeps its manifest and decide script in its own folder.
  await mkdir(join(project, "tools/studio"), { recursive: true });
  await writeFile(join(project, "tools/studio/decide.mjs"), `
import { readFileSync, writeFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
writeFileSync("decided.json", JSON.stringify(input));
const ok = input.items.every((i) => i.verdict === "approved");
console.log(JSON.stringify({ outcome: ok ? "accepted" : "revise", result: { sentBack: input.items.filter((i) => i.verdict !== "approved").map((i) => i.label) } }));
`);
  await writeFile(join(project, ".overmaind/extensions.json"), JSON.stringify({ version: 1, enabled: ["tools/studio/tool.json"], exportRoots: ["exports"] }));
  await writeFile(join(project, "tools/studio/tool.json"), JSON.stringify({
    version: 1, id: "studio", capabilities: {
      "visit-results/v1": { types: { sheet: { label: "Sheet", presentations: ["image", "file"] } } },
      "reviews/v1": { kinds: { sheet: { label: "Sheet review", decide: [process.execPath, "./decide.mjs"], verdicts: [
        { name: "approved", label: "Approve" }, { name: "changes", label: "Needs changes", note: "Send it back with what to fix." }, { name: "rejected", label: "Reject" },
      ] } } },
    },
  }));
  await writeFile(join(project, "manifest.json"), JSON.stringify({ type: "studio/sheet", record: "sheet/4", title: "Model sheet", artifacts }));
  const { receipt } = await cli("artifacts", "stage", "--manifest", "@manifest.json");
  const work = await cli("start", "plan");
  const wait = ["wait", work.run, work.visit, "--claim=" + work.claim, "--reason", "Review the model sheet"];
  await assert.rejects(cli(...wait, "--review", "studio/nope"), /No enabled extension offers/);
  await assert.rejects(cli(...wait, "--review", "studio/sheet"), (e) => /Publish the items/.test(e.stdout));
  const asking = await cli(...wait, "--review", "studio/sheet", "--publication", receipt, "--relation", "made");
  assert.equal(asking.review.kind, "studio/sheet");
  assert.deepEqual(asking.review.items.map((i) => [i.label, i.record, i.slot]), [["Front", "sheet/4", "front"], ["Side", "sheet/4", "side"]]);

  const base = await viewer();
  const { review, asked } = (await getJSON(base, "/api/runs/" + work.run)).body.runs[0].visits[0].decision;
  assert.equal(review.label, "Sheet review");
  // A verdict may say what choosing it does; the viewer shows that beside it.
  assert.deepEqual(review.verdicts, [{ name: "approved", label: "Approve" }, { name: "changes", label: "Needs changes", note: "Send it back with what to fix." }, { name: "rejected", label: "Reject" }]);
  assert.deepEqual(review.items.map((i) => i.label), ["Front", "Side"]);
  assert.deepEqual(review.items.map((i) => i.id), asking.review.items.map((i) => i.id));
  assert.ok(review.items.every((i) => i.preview && i.preview === i.url));
  assert.equal((await fetch(new URL(review.items[0].preview, base))).headers.get("content-type"), "image/png");
  const token = /name="overmaind-token" content="([^"]+)"/.exec(await (await fetch(base)).text())[1];
  const post = (body) =>
    fetch(new URL("/api/runs/" + work.run + "/visits/1/answer", base), { method: "POST", headers: { "Content-Type": "application/json", "X-Overmaind-Token": token }, body: JSON.stringify({ ...body, asked }) })
      .then(async (res) => ({ status: res.status, body: await res.json() }));
  const [front, side] = review.items;
  const partial = await post({ review: { items: [{ id: front.id, verdict: "approved" }] } });
  assert.equal(partial.status, 400);
  assert.match(partial.body.message, /verdict for Side/);
  assert.match((await post({ outcome: "accepted" })).body.message, /review of each item/);
  const sent = await post({ review: { items: [{ id: front.id, verdict: "approved" }, { id: side.id, verdict: "changes", comment: "Arm is too long" }] }, words: "Close." });
  assert.deepEqual(sent, { status: 200, body: { answered: true } });

  const told = JSON.parse(await readFile(join(project, "decided.json"), "utf8"));
  assert.equal(told.kind, "studio/sheet");
  assert.deepEqual(told.outcomes, ["accepted", "revise"]);
  assert.deepEqual(told.items.map((i) => [i.record, i.slot, i.verdict, i.comment]), [["sheet/4", "front", "approved", null], ["sheet/4", "side", "changes", "Arm is too long"]]);
  assert.equal(told.words, "Close.");
  assert.equal(told.answeredIn, "viewer");
  assert.equal(told.relay, null);
  const visit = (await getJSON(base, "/api/runs/" + work.run)).body.runs[0].visits[0];
  assert.equal(visit.outcome, "revise");
  assert.deepEqual(visit.answer.review.items.map((i) => [i.label, i.verdictLabel, i.comment]), [["Front", "Approve", undefined], ["Side", "Needs changes", "Arm is too long"]]);
  const next = await cli("resume", work.run);
  assert.deepEqual(next.previous, { sentBack: ["Side"], words: "Close." });
  const listed = (await getJSON(base, "/api/extensions")).body.extensions[0].capabilities.find((c) => c.name === "reviews/v1");
  assert.deepEqual(listed.reviews, [{ id: "studio/sheet", label: "Sheet review", verdicts: ["Approve", "Needs changes", "Reject"] }]);

  const tool = JSON.parse(await readFile(join(project, "tools/studio/tool.json"), "utf8"));
  tool.capabilities["reviews/v1"].kinds.sheet.verdicts[0].note = "x".repeat(161);
  await writeFile(join(project, "tools/studio/tool.json"), JSON.stringify(tool));
  const long = (await getJSON(base, "/api/extensions")).body.extensions[0].problems;
  assert.ok(long.some((p) => /verdict note/.test(p)), long.join("; "));
  delete tool.capabilities["reviews/v1"].kinds.sheet.verdicts[0].note;
  tool.capabilities["reviews/v1"].kinds.sheet.decide = [process.execPath, "../../../decide.mjs"];
  await writeFile(join(project, "tools/studio/tool.json"), JSON.stringify(tool));
  const escaped = (await getJSON(base, "/api/extensions")).body.extensions[0].problems;
  assert.ok(escaped.some((p) => /outside the project/.test(p)), escaped.join("; "));
});

test("an agent passes on an answer given elsewhere and says where", async (t) => {
  const { project, cli } = await fixture(t);
  await writeFile(join(project, ".overmaind/workflows/plan.md"), PLAN);
  const work = await cli("start", "plan");
  await cli("wait", work.run, work.visit, "--claim=" + work.claim, "--reason", "Approve the plan", "--approval");
  await assert.rejects(cli("answer", work.run, work.visit, "--outcome", "accepted"), /--relay/);
  const done = await cli("answer", work.run, work.visit, "--outcome", "accepted", "--relay", "Notifai question");
  assert.equal(done.answered, true);
  await assert.rejects(cli("answer", work.run, work.visit, "--outcome", "revise", "--relay", "chat"), /already has an answer/);
  const next = await cli("resume", work.run);
  assert.equal(next.step, "build");
});

test("viewer follows a live run with routes, loops and parallel children without exposing claims", async (t) => {
  const { project, cli, viewer } = await fixture(t);
  await writeFile(join(project, ".overmaind/workflows/release.md"), RELEASE);
  await writeFile(join(project, ".overmaind/workflows/asset.md"), ASSET);
  const plan = await cli("start", "release", "--name", "Spring scenery", "--input", '{"assets":["rock","tree","bush"]}');
  const base = await viewer();
  const stream = events(base);
  t.after(stream.close);
  await stream.ready;
  const initial = await stream.next(1);

  const done = (v, outcome) =>
    cli(
      "done",
      v.run,
      v.visit,
      "--claim=" + v.claim,
      "--result",
      '{"secret":"hunter2"}',
      ...(outcome ? ["--outcome", outcome] : []),
    );
  const first = await done(plan);
  assert.notEqual(await stream.next(2), initial, "a commit produces a change event");
  await cli("rename", first.activeRun, "Marsh shoreline");
  const second = await cli("resume", plan.run, "--agent", "builder-2");
  await cli(
    "wait",
    second.run,
    second.visit,
    "--claim=" + second.claim,
    "--reason",
    "Waiting for art direction",
  );

  const { status, body } = await getJSON(base, "/api/runs/" + plan.run);
  assert.equal(status, 200);
  assert.equal(body.root, plan.run);
  const wf = body.workflows[".overmaind/workflows/release.md"];
  assert.deepEqual(
    wf.steps.map((s) => [s.id, s.kind]),
    [
      ["plan-the-batch", "agent"],
      ["build-assets", "call"],
      ["review", "agent"],
      ["ship", "agent"],
    ],
  );
  const build = wf.steps.find((s) => s.id === "build-assets");
  assert.equal(build.parallel, 2);
  assert.equal(build.each, true);
  assert.equal(build.call, ".overmaind/workflows/asset.md");
  const rework = wf.edges.find((e) => e.outcomes.includes("rework"));
  assert.deepEqual([rework.from, rework.to, rework.loop], ["review", "plan-the-batch", true]);
  assert.ok(wf.edges.some((e) => e.from === "ship" && e.to === "@end"));
  assert.deepEqual(wf.starts, [{ name: null, at: "plan-the-batch", description: null, inputs: [{ name: "assets", description: null }] }]);
  for (const width of [960, 360]) assertDrawn(wf, width);
  const asset = body.workflows[".overmaind/workflows/asset.md"];
  assert.ok(asset.edges.some((e) => e.loop && e.outcomes.includes("redo")));

  const root = body.runs.find((r) => r.id === plan.run);
  const children = body.runs.filter((r) => r.parent === plan.run);
  assert.equal(root.name, "Spring scenery");
  assert.equal(children.find(c => c.id === first.activeRun).name, "Marsh shoreline");
  assert.equal(children.find(c => c.id !== first.activeRun).name, undefined);
  assert.equal(children.length, 2, "parallel limit starts two of three children");
  assert.deepEqual(children.map((c) => c.parentVisit), [2, 2]);
  assert.deepEqual(children.map((c) => c.callTitle), ["Build assets · Item 1", "Build assets · Item 2"]);
  assert.deepEqual(root.visits[1].children, children.map((c) => c.id));
  assert.deepEqual(
    children.map((c) => c.status).sort(),
    ["active", "waiting"],
  );
  assert.equal(children.find((c) => c.status === "waiting").waitReason, "Waiting for art direction");
  assert.equal(root.visits[0].outcome, "done");
  assert.equal(root.visits[0].next, "build-assets");
  assert.equal(body.status, "active");

  const summary = (await getJSON(base, "/api/runs")).body;
  assert.equal(summary.length, 1);
  assert.equal(summary[0].name, "Spring scenery");
  assert.equal(summary[0].title, "Release a batch");
  assert.deepEqual(summary[0].current.map((c) => c.callTitle), children.map((c) => c.callTitle));
  assert.deepEqual(
    summary[0].current.map((c) => c.step),
    ["model-the-mesh", "model-the-mesh"],
  );

  // The DTO is explicit: no visit IDs (used to complete work), claims,
  // ownership tokens, digests, inputs or results.
  const text = JSON.stringify(body) + JSON.stringify(summary);
  for (const secret of [
    plan.visit,
    plan.claim,
    first.visit,
    first.claim,
    first.ownership,
    second.visit,
    second.claim,
    second.ownership,
    "hunter2",
    "rock",
    "digest",
    "signature",
    "instructions",
  ])
    assert.equal(text.includes(secret), false, "leaked " + secret);

  // A child run can be opened directly and resolves to the same tree.
  const child = await getJSON(base, "/api/runs/" + children[0].id);
  assert.equal(child.body.root, plan.run);
  assert.equal(child.body.focus, children[0].id);

  const review = ["wait", second.run, second.visit, "--claim=" + second.claim, "--reason", "Waiting for art direction", "--approval"];
  assert.equal((await cli(...review)).approval, true);
  await cli(...review);
  const reviewTree = (await getJSON(base, "/api/runs/" + second.activeRun)).body;
  const reviewing = reviewTree.runs.find((r) => r.id === second.activeRun).visits.at(-1);
  assert.equal(reviewing.waiting.approval, true);
  assert.equal(reviewing.waiting.action, undefined);
  assert.equal(reviewing.waits, 2, "marking a wait as an approval changes it once across retries");

  await assert.rejects(cli(...review, "--processing"), /cannot be combined/);
  const processing = ["wait", second.run, second.visit, "--claim=" + second.claim, "--reason", "Rendering the preview", "--processing"];
  assert.equal((await cli(...processing)).processing, true);
  await cli(...processing);
  const updated = (await getJSON(base, "/api/runs/" + second.activeRun)).body;
  const rendering = updated.runs.find((r) => r.id === second.activeRun).visits.at(-1);
  assert.equal(rendering.waiting.processing, true);
  assert.equal(rendering.waiting.approval, undefined);
  assert.equal(rendering.waits, 3);

  const clearWait = ["wait", second.run, second.visit, "--claim=" + second.claim, "--clear"];
  assert.equal((await cli(...clearWait)).status, "ready");
  assert.equal((await cli(...clearWait)).claim, second.claim);
  const cleared = (await getJSON(base, "/api/runs/" + second.activeRun)).body;
  const localWork = cleared.runs.find((r) => r.id === second.activeRun).visits.at(-1);
  assert.equal(localWork.waiting, null);
  assert.equal(localWork.owner, "builder-2");
  assert.equal(localWork.waits, 3);

  const endpoint = "/api/runs/" + first.activeRun;
  const currentVisit = async () => {
    const { body: tree } = await getJSON(base, endpoint);
    return tree.runs.find((r) => r.id === tree.focus).visits.at(-1);
  };
  const claimed = await currentVisit();
  assert.ok(claimed.claimedSince);
  assert.equal(claimed.released, undefined);
  await cli("release", first.run, first.visit, "--claim=" + first.claim, "--note", "Private handoff details");
  const released = await currentVisit();
  assert.equal(released.owner, null);
  assert.equal(released.released.from, claimed.owner);
  assert.ok(Date.parse(released.released.at));
  assert.equal(JSON.stringify(released).includes("Private handoff"), false);
  await cli("resume", first.run, "--visit", first.visit, "--agent", "successor");
  const resumed = await currentVisit();
  assert.equal(resumed.owner, "successor");
  assert.equal(resumed.released, undefined);
});

test("viewer binds loopback by default and rejects unexpected arguments", async (t) => {
  const { project } = await fixture(t);
  const help = await exec(process.execPath, [bin, "viewer", "--help"], { cwd: project });
  assert.match(help.stdout, /read-only/);
  await assert.rejects(
    exec(process.execPath, [bin, "viewer", "extra"], { cwd: project }),
    /Unexpected argument/,
  );
  await assert.rejects(
    exec(process.execPath, [bin, "viewer", "--port", "99999"], { cwd: project }),
    /--port/,
  );
});

test("the viewer explains when a workflow edit is waiting for its previous worker", async (t) => {
  const { project, cli, viewer } = await fixture(t);
  const file = join(project, ".overmaind", "workflows", "draft.md");
  await writeFile(file, "# Draft\n\n## Write\n\nWrite an invitation.\n");
  const work = await cli("start", "draft");
  // Rewording the step keeps the worker's claim; changing what it does needs a handoff.
  await writeFile(file, "# Draft\n\n## Write\n\nWrite a warm invitation.\n");
  assert.equal((await cli("resume", work.run)).status, "busy");
  await writeFile(file, "# Draft\n\n## Write\n\n```flow\noutcomes: [written]\n```\n\nWrite a cancellation.\n");
  assert.equal((await cli("resume", work.run)).status, "handoff-required");
  const base = await viewer();
  const { body } = await getJSON(base, "/api/runs/" + work.run);
  assert.equal(body.status, "blocked");
  assert.equal(body.blocked, "handoff");
  assert.ok(!JSON.stringify(body).includes(work.claim));
});

const SHARED = `# Evaluate a draft

\`\`\`flow
outcomes: [accepted, revise]
\`\`\`

Read the draft. Report \`accepted\` or \`revise\`.
`;

const CATALOG = {
  ".overmaind/workflows/release.md": RELEASE,
  ".overmaind/workflows/asset.md": ASSET,
  ".overmaind/workflows/notes.md": `# Write notes

Draft **notes**, then review them. See [the guide](https://example.com/guide) or [this file](./asset.md).

\`\`\`flow
inputs: [topic]
outputs: {notes: $steps.write.notes}
\`\`\`

\`\`\`extension-settings
internal: metadata
\`\`\`

## Gather

1. Read the log.
2. Group the changes.

\`\`\`sh
git log --oneline
\`\`\`

## Verify

\`\`\`flow
check: [node, scripts/secret-check.mjs]
\`\`\`

| Outcome | Next step |
| --- | --- |
| pass | [Write](#write) |
| fail | [Gather](#gather) |

## Write

Write the notes. <script>alert(1)</script>

## Review

\`\`\`flow
use: ../steps/evaluate.md
with: {text: $steps.write.notes}
\`\`\`

| Outcome | Next step |
| --- | --- |
| accepted | [Finish](#end) |
| revise | [Write](#write) |
`,
  ".overmaind/workflows/checks.md": `# Run checks

\`\`\`flow
outputs: {}
\`\`\`

## Sample

\`\`\`flow
fork:
  docs: {call: ../../docs/flows/docs.md}
  notes:
    call: ./notes.md
    with: {topic: checks}
\`\`\`
`,
  ".overmaind/workflows/broken.md": "# Broken\n\n## Only\n\nGo.\n\n| Outcome | Next step |\n| --- | --- |\n| ok | [Nowhere](#nowhere) |\n",
  ".overmaind/workflows/orphan.md": "# Orphan\n\n## Delegate\n\n```flow\ncall: ./missing.md\n```\n",
  ".overmaind/steps/evaluate.md": SHARED,
  "docs/flows/docs.md": "# Check the docs\n\n## Read\n\nRead them.\n",
};

async function catalogFixture(t) {
  const fx = await fixture(t);
  for (const [file, text] of Object.entries(CATALOG)) {
    await mkdir(join(fx.project, file, ".."), { recursive: true });
    await writeFile(join(fx.project, file), text);
  }
  return fx;
}

const definition = (base, file) =>
  getJSON(base, "/api/workflows/" + encodeURIComponent(file));

test("a project without runs lists and explains its workflows without creating state", async (t) => {
  const { project, state, viewer, cli } = await catalogFixture(t);
  const base = await viewer();
  assert.deepEqual((await getJSON(base, "/api/runs")).body, []);

  const list = (await getJSON(base, "/api/workflows")).body;
  assert.deepEqual(
    list.map((w) => [w.name, w.problem === null]),
    [
      ["asset", true],
      ["broken", false],
      ["checks", true],
      ["notes", true],
      ["orphan", false],
      ["release", true],
    ],
  );
  const notes = list.find((w) => w.name === "notes");
  assert.equal(notes.title, "Write notes");
  assert.equal(notes.summary, "Draft notes, then review them. See the guide or this file.");
  const listed = (await cli("list")).find((w) => w.name === "notes");
  assert.equal(listed.description, "Draft **notes**, then review them. See [the guide](https://example.com/guide) or [this file](./asset.md).");
  assert.deepEqual(notes.inputs, ["topic"]);
  assert.match(list.find((w) => w.name === "broken").problem, /unknown destination #nowhere/);
  assert.match(list.find((w) => w.name === "orphan").problem, /^Missing file \.overmaind\/workflows\/missing\.md$/);

  const { status, body } = await definition(base, ".overmaind/workflows/notes.md");
  assert.equal(status, 200);
  assert.equal(body.revision, (await cli("show", "notes")).revision, "the same revision a new run records");
  assert.deepEqual(body.outputs, ["notes"]);
  assert.deepEqual(
    body.steps.map((s) => [s.id, s.kind, s.shared]),
    [
      ["gather", "agent", null],
      ["verify", "check", null],
      ["write", "agent", null],
      ["review", "agent", ".overmaind/steps/evaluate.md"],
    ],
  );
  const [gather, verify, write, review] = body.steps;
  assert.equal(gather.instructions[0].t, "list");
  assert.deepEqual(gather.instructions[1], { t: "pre", lang: "sh", v: "git log --oneline" });
  assert.deepEqual(review.outcomes, ["accepted", "revise"]);
  assert.deepEqual(review.with, [{ name: "text", value: "$steps.write.notes" }]);
  assert.match(JSON.stringify(review.instructions), /Read the draft/);
  assert.deepEqual(verify.instructions, []);
  // Raw HTML is carried as text, and only web links stay links.
  assert.ok(write.instructions[0].c.some((n) => n.t === "code" && n.v === "<script>"));
  assert.deepEqual(body.description.map((block) => block.t), ["p"]);
  const links = body.description[0].c.filter((n) => n.t === "link");
  assert.deepEqual(links.map((l) => l.href), ["https://example.com/guide", null]);
  assert.ok(body.edges.some((e) => e.from === "review" && e.to === "write" && e.loop));
  assert.ok(body.edges.some((e) => e.from === "verify" && e.to === "gather" && e.loop));
  assert.equal(body.layouts, undefined, "the browser lays the graph out");
  assertDrawn(body, 900);
  assert.deepEqual(body.callers, [
    { file: ".overmaind/workflows/checks.md", title: "Run checks", step: "sample", stepTitle: "Sample" },
  ]);
  assert.equal(JSON.stringify(body).includes("secret-check"), false, "check commands stay out of the browser");

  // Fork branches can be followed, including into a workflow outside the
  // workflows directory that the project calls.
  const checks = (await definition(base, ".overmaind/workflows/checks.md")).body;
  assert.deepEqual(checks.steps[0].forks, [
    { name: "docs", call: "docs/flows/docs.md" },
    { name: "notes", call: ".overmaind/workflows/notes.md" },
  ]);
  const docs = await definition(base, "docs/flows/docs.md");
  assert.equal(docs.status, 200);
  assert.equal(docs.body.name, null);
  assert.equal(docs.body.title, "Check the docs");

  // A broken file reports its own error; a missing child is reported where
  // it is called and can still be opened as a missing definition.
  const broken = (await definition(base, ".overmaind/workflows/broken.md")).body;
  assert.equal(broken.title, null);
  assert.match(broken.error, /unknown destination/);
  const orphan = (await definition(base, ".overmaind/workflows/orphan.md")).body;
  assert.equal(orphan.error, null);
  assert.equal(orphan.steps[0].call, ".overmaind/workflows/missing.md");
  assert.equal(orphan.problems.length, 1);
  const missing = (await definition(base, ".overmaind/workflows/missing.md")).body;
  assert.match(missing.error, /^Missing file/);
  assert.equal(JSON.stringify(list).includes(project), false, "no absolute paths");
  assert.equal(JSON.stringify(missing).includes(project), false, "no absolute paths");

  // Lookups are limited to discoverable definitions.
  for (const file of [
    ".overmaind/steps/evaluate.md",
    "package.json",
    "../project/.overmaind/workflows/notes.md",
    "/etc/hosts",
    ".overmaind/workflows/nope.md",
  ])
    assert.equal((await definition(base, file)).status, 404, file);
  assert.equal((await raw(new URL("/api/workflows/%E0", base))).status, 404);
  assert.equal((await raw(new URL("/api/workflows", base), { method: "POST" })).status, 405);
  assert.equal(
    (await raw(new URL("/api/workflows", base), { host: "attacker.example" })).status,
    421,
  );
  assert.equal(existsSync(state), false, "browsing workflows creates no run state");
});

test("an empty project lists no workflows and creates nothing", async (t) => {
  const { project, state, viewer } = await fixture(t);
  await rm(join(project, ".overmaind"), { recursive: true });
  const base = await viewer();
  assert.deepEqual((await getJSON(base, "/api/workflows")).body, []);
  assert.equal(existsSync(join(project, ".overmaind")), false);
  assert.equal(existsSync(state), false);
});

test("workflow edits reach open pages and a broken edit stays with its file", async (t) => {
  const { project, viewer } = await catalogFixture(t);
  const base = await viewer();
  const stream = events(base);
  t.after(stream.close);
  await stream.ready;
  const initial = await stream.next(1);
  const file = join(project, ".overmaind/workflows/asset.md");
  await writeFile(file, ASSET.replace("Model it.", "Sculpt it."));
  assert.notEqual(await stream.next(2), initial, "an edit produces a change event");
  const asset = (await definition(base, ".overmaind/workflows/asset.md")).body;
  assert.match(JSON.stringify(asset.steps[0].instructions), /Sculpt it/);

  await writeFile(file, ASSET.replace("(#model-the-mesh)", "(#gone)"));
  await stream.next(3);
  const list = (await getJSON(base, "/api/workflows")).body;
  assert.match(list.find((w) => w.name === "asset").problem, /unknown destination #gone/);
  assert.match(list.find((w) => w.name === "release").problem, /asset\.md/, "callers report the broken child");
  assert.equal(list.find((w) => w.name === "notes").problem, null);
  assert.equal((await definition(base, ".overmaind/workflows/notes.md")).status, 200);
  assert.ok((await definition(base, ".overmaind/workflows/asset.md")).body.error);

  await writeFile(join(project, ".overmaind/steps/evaluate.md"), SHARED.replace("Read the draft.", "Read the final draft."));
  await stream.next(4);
  const notes = (await definition(base, ".overmaind/workflows/notes.md")).body;
  assert.match(JSON.stringify(notes.steps[3].instructions), /Read the final draft/, "shared step edits are followed");

  await writeFile(join(project, ".overmaind/workflows/added.md"), "# Added\n\n## Go\n\nGo.\n");
  await stream.next(5);
  assert.ok((await getJSON(base, "/api/workflows")).body.some((w) => w.name === "added"));
});

test("workflows stay readable when run storage cannot be read", async (t) => {
  const { project, state, viewer, cli } = await catalogFixture(t);
  const work = await cli("start", "asset", "--input", '{"name":"rock"}');
  const base = await viewer();
  const runs = await getJSON(base, "/api/runs");
  assert.equal(runs.body[0].id, work.run);
  const db = join(state, (await readdir(state))[0], "runs.sqlite");
  await writeFile(db, "not a database");
  for (const suffix of ["-wal", "-shm"]) await rm(db + suffix, { force: true });
  const fresh = await viewer();
  assert.equal((await getJSON(fresh, "/api/runs")).status, 500);
  const list = await getJSON(fresh, "/api/workflows");
  assert.equal(list.status, 200);
  assert.equal(list.body.length, 6);
  assert.equal((await definition(fresh, ".overmaind/workflows/asset.md")).status, 200);
});

test("a human opens the exact review and the diagram shows the publication attached to that visit", async (t) => {
  const { project, state, cli, viewer } = await fixture(t);
  const bytes = await (await import("sharp")).default({
    create: { width: 820, height: 440, channels: 3, background: "#527a93" },
  }).png().toBuffer();
  const { createHash } = await import("node:crypto");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await mkdir(join(project, "exports"));
  await writeFile(join(project, "exports", "draft.png"), bytes);
  await writeFile(join(project, "document.md"), "# Draft\n\n## Make\n\nWrite.\n\n## Review\n\nRead.\n\n## Revise\n\nRevise.");
  await writeFile(join(project, ".overmaind/extensions.json"), JSON.stringify({
    version: 1, enabled: ["tool.json"], exportRoots: ["exports"], toolOrigins: ["https://review.example"],
  }));
  await writeFile(join(project, "tool.json"), JSON.stringify({
    version: 1, id: "studio", capabilities: { "visit-results/v1": { types: { draft: { label: "Draft", presentations: ["image"] } } } },
  }));
  const record = {
    type: "studio/draft", record: "draft/9", title: "First draft", artifacts: [
      { role: "primary", label: "Drawing", file: "exports/draft.png", mediaType: "image/png", sha256 },
    ],
  };
  await writeFile(join(project, "manifest.json"), JSON.stringify(record));
  const { receipt } = await cli("artifacts", "stage", "--manifest", "@manifest.json");
  await writeFile(join(project, "parent.md"), "# Prepare\n\n## Create the document\n\n```flow\ncall: ./document.md\n```\n");
  const make = await cli("start", "parent.md");
  const base = await viewer();
  const api = "/api/runs/" + make.run;
  const childApi = "/api/runs/" + make.activeRun;
  const list = (n) => childApi + "/visits/" + n + "/attachments";
  assert.deepEqual((await getJSON(base, list(1))).body.attachments, []);
  const review = await cli(...make.command, "--publication", receipt);
  const url = "https://review.example/#/review/revision-9";
  await cli("wait", make.run, review.visit, "--claim", review.claim, "--reason", "Decide on this draft",
    "--publication", receipt, "--relation", "reviewed", "--action-label", "Open review", "--action-url", url);
  const { runs } = (await getJSON(base, api)).body;
  const view = runs.find((r) => r.id === make.activeRun);
  const call = runs.find((r) => r.id === make.run).visits[0];
  assert.deepEqual(view.visits[1].waiting.action, { label: "Open review", url });
  assert.equal(view.visits[1].attachmentCount, 1);
  assert.deepEqual(call.thumbnail, view.visits[1].thumbnail);
  assert.deepEqual(call.thumbnail.from, { run: make.activeRun, n: 2 });
  assert.deepEqual((await getJSON(base, api + "/visits/1/attachments")).body.attachments, []);
  assert.equal((await getJSON(base, "/api/runs")).body[0].attachmentCount, 1);
  const thumb = await fetch(new URL(view.visits[1].thumbnail.url, base));
  assert.equal(thumb.headers.get("content-type"), "image/webp");
  const dimensions = await (await import("sharp")).default(Buffer.from(await thumb.arrayBuffer())).metadata();
  assert.equal(dimensions.width, 192);
  const [result] = (await getJSON(base, list(2))).body.attachments;
  assert.equal(result.relation, "reviewed");
  assert.deepEqual(result.from, { run: make.activeRun, n: 1 });
  assert.ok(!JSON.stringify(result).includes(receipt));
  const content = new URL(result.artifacts[0].url, base);
  const part = await fetch(content, { headers: { Range: "bytes=3-9" } });
  assert.equal(part.status, 206);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(3, 10));
  const head = await fetch(content, { method: "HEAD" });
  assert.equal(head.headers.get("content-length"), String(bytes.length));
  assert.equal((await fetch(content, { headers: { Range: "bytes=9999999-" } })).status, 416);
  await cli(...review.command, "--leave-unclaimed");
  const next = (await getJSON(base, api)).body.runs.find((r) => r.id === make.activeRun);
  assert.equal(next.visits[1].waiting, null);
  assert.equal(next.visits[2].owner, null);
  assert.equal((await fetch(new URL(content.pathname.replace("/visits/2/", "/visits/3/"), base))).status, 404);
  assert.deepEqual((await getJSON(base, list(3))).body.attachments, []);
  // A corrupt revision stays unavailable even if a valid range was cached earlier.
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(state, (await readdir(state))[0], "runs.sqlite"));
  try {
    db.prepare("UPDATE publication_blobs SET bytes = zeroblob(length(bytes)) WHERE sha256 = ?").run(sha256);
  } finally { db.close(); }
  assert.equal((await fetch(content, { headers: { Range: "bytes=3-9" } })).status, 409);
});

const STAGE = `# Settle a stage

\`\`\`flow
outputs:
  outcome: $last.outcome
\`\`\`

## Read the stage

\`\`\`flow
outcomes:
  settled: "The stage is accepted."
  work: "The stage needs work."
  recheck: "A stage this one builds on is no longer accepted."
\`\`\`

Read it.

| Outcome | Next step |
| --- | --- |
| settled | [end](#end) |
| work | [Do the work](#do-the-work) |
| recheck | [end](#end) |

## Do the work

Do it.

| Outcome | Next step |
| --- | --- |
| done | [Read the stage](#read-the-stage) |
`;

const PIPELINE = `# Pipeline

\`\`\`flow
inputs:
  topic: "What to make."
  sketch: "A sketch you already have."
starts:
  topic:
    at: first
    inputs: [topic]
    description: "Make it from a topic"
  sketch:
    at: adopt
    inputs: [sketch]
    description: "Begin from a sketch you already have"
\`\`\`

## First

Make the first stage.

## Adopt

Adopt the sketch.

## Second

\`\`\`flow
call: ./stage.md
select: outcome
\`\`\`

| Outcome | Next step |
| --- | --- |
| settled | [Third](#third) |
| recheck | [First](#first) |

## Third

\`\`\`flow
call: ./stage.md
select: outcome
outcomes:
  settled: "Third is accepted."
  recheck: "Go back and check every stage again."
\`\`\`

| Outcome | Next step |
| --- | --- |
| settled | [end](#end) |
| recheck | [First](#first) |
`;

test("a call's outcomes carry the meaning its called workflow gives the outcome it ended on", async (t) => {
  const { project, cli, viewer } = await fixture(t);
  await writeFile(join(project, ".overmaind/workflows/stage.md"), STAGE);
  await writeFile(join(project, ".overmaind/workflows/pipeline.md"), PIPELINE);
  const base = await viewer();
  const notes = (wf, id) => wf.steps.find((s) => s.id === id).outcomeNotes;

  const def = (await definition(base, ".overmaind/workflows/pipeline.md")).body;
  assert.deepEqual(notes(def, "second"), {
    settled: "The stage is accepted.",
    recheck: "A stage this one builds on is no longer accepted.",
  });
  assert.deepEqual(notes(def, "third"), { settled: "Third is accepted.", recheck: "Go back and check every stage again." }, "the call's own descriptions win");
  assert.deepEqual(notes(def, "first"), {}, "an agent step without descriptions gets none");

  // A run shows the same meanings from the definitions it recorded.
  const started = await cli("start", "pipeline", "--start", "sketch", "--input", '{"sketch":"a.png"}');
  const session = (await getJSON(base, "/api/runs/" + started.run)).body;
  assert.equal(session.runs[0].start, "sketch");
  assert.deepEqual(notes(session.workflows[".overmaind/workflows/pipeline.md"], "second").recheck, "A stage this one builds on is no longer accepted.");

  // A workflow other workflows call starts directly too, as the viewer's
  // start command says.
  assert.deepEqual(def.callers.map((c) => c.step), []);
  assert.equal((await definition(base, ".overmaind/workflows/stage.md")).body.callers.length, 2);
  const direct = await cli("start", "stage");
  assert.equal(direct.workflow, ".overmaind/workflows/stage.md");
  assert.equal(direct.step, "read-the-stage");
});

test("a repeated outcome label is drawn once, again where a run went back, and on routes in focus", async () => {
  const { visibleLabels } = await import(new URL("../assets/viewer/graph.js", import.meta.url));
  const edge = (id, text, y, loop) => ({ id, label: { text, y }, loop });
  const edges = [
    edge("a", "recheck", 10, true),
    edge("b", "recheck", 20, true),
    edge("c", "recheck", 30, true),
    edge("s1", "settled", 15, false),
    edge("s2", "settled", 25, false),
    edge("s3", "settled", 35, false),
    edge("x", "redo", 40, true),
    { id: "plain", label: null },
  ];
  const ids = (set) => [...set].map((e) => e.id).sort();
  assert.deepEqual(ids(visibleLabels(edges)), ["a", "s1", "x"], "one label for each repeated outcome");
  const taken = new Set(["b", "s2", "s3"]);
  assert.deepEqual(
    ids(visibleLabels(edges, { taken: (e) => (taken.has(e.id) ? 1 : 0) })),
    ["b", "s2", "x"],
    "the loop a run took keeps its label; an untaken one does not stand in for it",
  );
  assert.deepEqual(ids(visibleLabels(edges, { focus: (e) => e.id === "c" })), ["a", "c", "s1", "x"]);
});

// A child whose two ending steps both report `settled` and `recheck`.
const twoEnds = (title, a, b) => `# ${title}

\`\`\`flow
outputs:
  outcome: $last.outcome
\`\`\`

## First look
${a ? `\n\`\`\`flow\noutcomes:\n  settled: ${JSON.stringify(a)}\n  recheck: "Look again."\n\`\`\`\n` : ""}
Look.

| Outcome | Next step |
| --- | --- |
| settled | [end](#end) |
| recheck | [Second look](#second-look) |

## Second look
${b ? `\n\`\`\`flow\noutcomes:\n  settled: ${JSON.stringify(b)}\n  recheck: "Look again."\n\`\`\`\n` : ""}
Look again.

| Outcome | Next step |
| --- | --- |
| settled | [end](#end) |
| recheck | [end](#end) |
`;

const callTo = (id, file, next, own = "") => `## ${id}

\`\`\`flow
call: ./${file}
select: outcome${own}
\`\`\`

| Outcome | Next step |
| --- | --- |
| settled | [${next}](#${next}) |
| recheck | [end](#end) |
`;

test("a call inherits an outcome's meaning only when every step that ends its child with that outcome gives the same one", async (t) => {
  const { project, viewer } = await fixture(t);
  const files = {
    "agree.md": twoEnds("Agree", "Accepted.", "Accepted."),
    "missing.md": twoEnds("Missing", "Accepted.", null),
    "differ.md": twoEnds("Differ", "Accepted.", "Approved."),
    "parent.md": `# Parent\n\n${callTo("Agree", "agree.md", "missing")}\n${callTo("Missing", "missing.md", "differ")}\n${callTo("Differ", "differ.md", "own")}\n${callTo("Own", "agree.md", "end", '\noutcomes:\n  settled: ""\n  recheck: "Start over."')}`,
  };
  for (const [file, text] of Object.entries(files)) await writeFile(join(project, ".overmaind/workflows", file), text);
  const base = await viewer();
  const def = (await definition(base, ".overmaind/workflows/parent.md")).body;
  assert.equal(def.error, null, def.error); assert.deepEqual(def.problems, []);
  const notes = (id) => def.steps.find((s) => s.id === id).outcomeNotes;
  assert.deepEqual(notes("agree"), { settled: "Accepted.", recheck: "Look again." }, "both ending steps agree");
  assert.deepEqual(notes("missing"), {}, "one ending step says nothing, so neither outcome is described");
  assert.deepEqual(notes("differ"), { recheck: "Look again." }, "two different descriptions of settled leave it undescribed");
  // A call's own description wins; one it leaves empty is no description.
  assert.deepEqual(notes("own"), { settled: "Accepted.", recheck: "Start over." });
});

test("the viewer's start command runs exactly as copied, for odd paths and for each of several starts", async (t) => {
  const { startCommand } = await import(new URL("../assets/viewer/ui.js", import.meta.url));
  const { project, state, cli, viewer } = await fixture(t);
  // `overmaind` on PATH, as a person copying the command would have it.
  const bins = join(project, "..", "bin");
  await mkdir(bins);
  await writeFile(join(bins, "overmaind"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(bin)} "$@"\n`, { mode: 0o755 });
  const run = (command) =>
    exec("/bin/sh", ["-c", command + " --json"], { cwd: project, env: { ...process.env, OVERMAIND_STATE_DIR: state, PATH: bins + ":" + process.env.PATH } }).then((r) => JSON.parse(r.stdout));

  const odd = ".overmaind/workflows/team's tidy up.md";
  await writeFile(join(project, odd), "# Tidy\n\n## List\n\nList stale branches.\n");
  await writeFile(join(project, ".overmaind/workflows/pipeline.md"), PIPELINE);
  await writeFile(join(project, ".overmaind/workflows/stage.md"), STAGE);
  const listed = await cli("list");
  const tidy = listed.find((w) => w.file === odd);
  assert.equal(tidy.name, "team's tidy up");

  for (const target of [tidy.name, odd]) {
    const command = startCommand(target, { name: null, inputs: [] });
    const started = await run(command);
    assert.equal(started.workflow, odd, command);
    assert.equal(started.step, "list");
  }

  const base = await viewer();
  const pipeline = (await definition(base, ".overmaind/workflows/pipeline.md")).body;
  assert.equal(pipeline.starts.length, 2);
  for (const start of pipeline.starts) {
    const command = startCommand("pipeline", start);
    assert.match(command, /^overmaind start pipeline --start [a-z]+ --input '\{"[a-z]+":"<[a-z]+>"\}'$/);
    const started = await run(command);
    assert.equal(started.workflow, ".overmaind/workflows/pipeline.md", command);
    const session = (await getJSON(base, "/api/runs/" + started.run)).body;
    assert.equal(session.runs.find((r) => r.id === started.run).start, start.name, command);
  }
});

test("steps a run takes one of sit side by side, each under the start or outcome that leads to it", () => {
  const step = (id, outcomes = ["done"]) => ({ id, title: id.replace(/-/g, " "), kind: "agent", summary: "", call: null, start: null, forks: [], each: false, parallel: null, outcomes, outcomeNotes: {} });
  const edge = (from, to, outcomes = [], loop = false) => ({ id: from + "→" + to, from, to, outcomes, loop });
  const start = (name, at) => ({ name, at, description: "Start " + name, inputs: [] });
  // Two starts, each into its own first step, merging into one review that can send the work back.
  const twoWays = {
    file: "two.md",
    title: "Two ways",
    description: "",
    steps: [step("write"), step("adopt"), step("review", ["settled", "recheck"]), step("publish")],
    edges: [
      edge("@start:topic", "write"),
      edge("@start:draft", "adopt"),
      edge("write", "review"),
      edge("adopt", "review"),
      edge("review", "publish", ["settled"]),
      edge("review", "write", ["recheck"], true),
      edge("publish", "@end"),
    ],
    starts: [start("topic", "write"), start("draft", "adopt")],
  };
  // A choice between creating and providing, and a second start that brings its own.
  const choice = {
    file: "choice.md",
    title: "Choice",
    description: "",
    steps: [step("choose", ["create", "supply"]), step("make"), step("given"), step("provided"), step("turnaround", ["settled", "recheck"]), step("finish")],
    edges: [
      edge("@start:brief", "choose"),
      edge("@start:image", "given"),
      edge("choose", "make", ["create"]),
      edge("choose", "provided", ["supply"]),
      edge("make", "turnaround"),
      edge("given", "turnaround"),
      edge("provided", "turnaround"),
      edge("turnaround", "finish", ["settled"]),
      edge("turnaround", "make", ["recheck"], true),
      edge("finish", "@end"),
    ],
    starts: [start("brief", "choose"), start("image", "given")],
  };
  const at = (layout, id) => layout.nodes.find((n) => n.id === id);
  for (const width of [960, 360]) {
    assertDrawn(twoWays, width);
    const L = layoutWorkflow(twoWays, { width, compact: width < 600 });
    assert.equal(at(L, "write").y, at(L, "adopt").y, `alternatives share a row at ${width}`);
    assert.ok(at(L, "write").x < at(L, "adopt").x);
    // Each start sits over the column it begins.
    assert.equal(at(L, "@start:topic").x, at(L, "write").x);
    assert.equal(at(L, "@start:draft").x, at(L, "adopt").x);
    assert.ok(at(L, "review").y > at(L, "adopt").y + at(L, "adopt").h);
  }
  assertDrawn(choice, 960);
  const wide = layoutWorkflow(choice, { width: 960 });
  // Outcomes of one step fan out into one row; the step entered by its own start goes last.
  assert.deepEqual(
    wide.nodes.filter((n) => n.alternatives).sort((a, b) => a.x - b.x).map((n) => n.id),
    ["make", "provided", "given"],
  );
  assert.ok(wide.nodes.filter((n) => n.alternatives).every((n) => n.w >= 160));
  // Too narrow for three readable columns: one step per row, still fully drawn.
  assertDrawn(choice, 360);
  const narrow = layoutWorkflow(choice, { width: 360, compact: true });
  assert.ok(!narrow.nodes.some((n) => n.alternatives));
});

test("paths of several steps that part and meet again keep their own lanes, and no route crosses a card or another path", () => {
  const step = (id, outcomes = ["done"]) => ({ id, title: id.replace(/-/g, " "), kind: "agent", summary: "", call: null, start: null, forks: [], each: false, parallel: null, outcomes, outcomeNotes: {} });
  const edge = (from, to, outcomes = [], loop = false) => ({ id: from + "→" + to, from, to, outcomes, loop });
  // One step parts into a two-step path, a three-step path, or neither; all
  // three meet at a review that can send the work back to the start of a path.
  const wf = {
    file: "lanes.md",
    title: "Lanes",
    description: "",
    steps: [step("split", ["left", "right", "none"]), step("a-one"), step("a-two"), step("b-one"), step("b-two"), step("b-three"), step("meet", ["approve", "redo"]), step("finish")],
    edges: [
      edge("@start", "split"),
      edge("split", "a-one", ["left"]),
      edge("split", "b-one", ["right"]),
      edge("split", "meet", ["none"]),
      edge("a-one", "a-two"),
      edge("a-two", "meet"),
      edge("b-one", "b-two"),
      edge("b-two", "b-three"),
      edge("b-three", "meet"),
      edge("meet", "finish", ["approve"]),
      edge("meet", "a-one", ["redo"], true),
      edge("finish", "@end"),
    ],
    starts: [{ name: null, at: "split", description: null, inputs: [] }],
  };
  const at = (L, id) => L.nodes.find((n) => n.id === id);
  const segments = (e) => e.points.slice(1).map((p, i) => [e.points[i], p]);
  const through = ([a, b], n) => {
    // An orthogonal segment passing through a card's interior.
    const [x1, x2] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
    const [y1, y2] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
    return x1 < n.x + n.w - 0.5 && x2 > n.x + 0.5 && y1 < n.y + n.h - 0.5 && y2 > n.y + 0.5;
  };
  const cross = ([a, b], [c, d]) => {
    const h = a.y === b.y ? [a, b] : c.y === d.y ? [c, d] : null;
    const v = a.x === b.x ? [a, b] : c.x === d.x ? [c, d] : null;
    if (!h || !v || h[0] === v[0]) return false;
    const [x1, x2] = [Math.min(h[0].x, h[1].x), Math.max(h[0].x, h[1].x)];
    const [y1, y2] = [Math.min(v[0].y, v[1].y), Math.max(v[0].y, v[1].y)];
    return v[0].x > x1 && v[0].x < x2 && h[0].y > y1 && h[0].y < y2;
  };
  for (const width of [960, 640]) {
    assertDrawn(wf, width);
    const L = layoutWorkflow(wf, { width, compact: width < 560 });
    // The two paths run side by side, row for row, each in one straight column.
    assert.equal(at(L, "a-one").y, at(L, "b-one").y, `paths share rows at ${width}`);
    assert.equal(at(L, "a-two").y, at(L, "b-two").y);
    assert.equal(at(L, "a-one").x, at(L, "a-two").x);
    assert.equal(at(L, "b-one").x, at(L, "b-two").x);
    assert.equal(at(L, "b-two").x, at(L, "b-three").x);
    assert.ok(at(L, "a-one").x + at(L, "a-one").w <= at(L, "b-one").x || at(L, "b-one").x + at(L, "b-one").w <= at(L, "a-one").x);
    assert.ok(at(L, "split").y + at(L, "split").h < at(L, "a-one").y);
    const meet = at(L, "meet");
    for (const id of ["a-two", "b-three"]) assert.ok(at(L, id).y + at(L, id).h < meet.y, `${id} comes before the meeting step`);
    // No route runs through a card, including the route that skips both paths.
    for (const e of L.edges)
      for (const seg of segments(e))
        for (const n of L.nodes)
          if (n.id !== e.from && n.id !== e.to) assert.ok(!through(seg, n), `${e.id} runs through ${n.id} at ${width}`);
    // Routes moving on never cross one another; only parting and meeting routes touch.
    const fwd = L.edges.filter((e) => !e.loop);
    for (const e of fwd)
      for (const f of fwd)
        if (e.id < f.id && e.from !== f.from && e.to !== f.to)
          for (const p of segments(e)) for (const q of segments(f)) assert.ok(!cross(p, q), `${e.id} crosses ${f.id} at ${width}`);
  }
  // Too narrow for the paths side by side: still fully drawn.
  assertDrawn(wf, 360);
});

test("the Workflows page lists every workflow once, by category, and sets apart only those marked internal", async () => {
  const { browseWorkflows, categoriesOf, OTHER } = await import(new URL("../assets/viewer/ui.js", import.meta.url));
  const entries = [
    { file: "prop.md", title: "Static prop", summary: "A prop", categories: ["Art", "3D"] },
    { file: "concept.md", title: "Concept image", summary: "An image", categories: [" art ", "Images"] },
    { file: "tidy.md", title: "Tidy", summary: "Remove stale branches" },
    { file: "stage.md", title: "Jam recipe stage", summary: "One stage", internal: true, categories: ["Art"] },
  ];
  assert.deepEqual(categoriesOf(entries[1]), ["art", "Images"]);
  const all = browseWorkflows(entries);
  // A called workflow is an ordinary entry; only internal: true sets one apart.
  assert.deepEqual(all.items.map((w) => w.file), ["concept.md", "prop.md", "tidy.md"]);
  assert.deepEqual(all.internal.map((w) => w.file), ["stage.md"]);
  // Categories match case-insensitively and count each workflow once.
  assert.deepEqual(all.categories.map((c) => [c.name, c.count]), [["3D", 1], ["art", 2], ["Images", 1]]);
  assert.equal(all.other, 1);
  assert.deepEqual(browseWorkflows(entries, { category: "ART" }).items.map((w) => w.file), ["concept.md", "prop.md"]);
  assert.deepEqual(browseWorkflows(entries, { category: OTHER }).items.map((w) => w.file), ["tidy.md"]);
  assert.equal(browseWorkflows(entries, { category: "Missing" }).active, null);
  assert.deepEqual(browseWorkflows(entries, { query: "stale" }).items.map((w) => w.file), ["tidy.md"]);
  // Without any categories there is no "no category" filter to offer.
  assert.equal(browseWorkflows([entries[2]]).other, 0);
});
