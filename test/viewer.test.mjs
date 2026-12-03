import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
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
  assert.deepEqual((await getJSON(base, "/api/project")).body, { name: "project" });
});

test("viewer follows a live run with routes, loops and parallel children without exposing claims", async (t) => {
  const { project, cli, viewer } = await fixture(t);
  await writeFile(join(project, ".overmaind/workflows/release.md"), RELEASE);
  await writeFile(join(project, ".overmaind/workflows/asset.md"), ASSET);
  const plan = await cli("start", "release", "--input", '{"assets":["rock","tree","bush"]}');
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
  for (const dir of ["TB", "LR"]) {
    const layout = wf.layouts[dir];
    assert.equal(layout.nodes.length, wf.steps.length + 2);
    assert.ok(layout.edges.every((e) => e.points.length >= 2));
  }
  const asset = body.workflows[".overmaind/workflows/asset.md"];
  assert.ok(asset.edges.some((e) => e.loop && e.outcomes.includes("redo")));

  const root = body.runs.find((r) => r.id === plan.run);
  const children = body.runs.filter((r) => r.parent === plan.run);
  assert.equal(children.length, 2, "parallel limit starts two of three children");
  assert.deepEqual(children.map((c) => c.parentVisit), [2, 2]);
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
  await writeFile(file, "# Draft\n\n## Write\n\nWrite a cancellation.\n");
  assert.equal((await cli("resume", work.run)).status, "handoff-required");
  const base = await viewer();
  const { body } = await getJSON(base, "/api/runs/" + work.run);
  assert.equal(body.status, "blocked");
  assert.equal(body.blocked, "handoff");
  assert.ok(!JSON.stringify(body).includes(work.claim));
});
