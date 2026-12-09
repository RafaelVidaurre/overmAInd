import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const repo = fileURLToPath(new URL("../", import.meta.url));
const bin = join(repo, "dist/cli.js");

async function fixture(t) {
  const temp = await mkdtemp(join(tmpdir(), "overmaind-test-"));
  const project = join(temp, "project");
  await mkdir(project);
  t.after(() => rm(temp, { recursive: true, force: true }));
  const cli = async (...args) => {
    try {
      const result = await exec(process.execPath, [bin, ...args, "--json"], {
        cwd: project,
        env: { ...process.env, OVERMAIND_STATE_DIR: join(temp, "state") },
      });
      return JSON.parse(result.stdout);
    } catch (e) {
      const failure = JSON.parse(
        (e.stdout || e.stderr).trim().split("\n").at(-1),
      );
      throw Object.assign(new Error(failure.message), {
        code: failure.error,
        body: failure,
      });
    }
  };
  return {
    project,
    cli,
    write: (file, content) => writeFile(join(project, file), content),
  };
}

test("run names identify instances and can change after completion without touching work", async (t) => {
  const { cli, write } = await fixture(t);
  await write("flow.md", "# Editorial\n\n## Write\n\nWrite the draft.");
  await assert.rejects(cli("start", "flow.md", "--name", " "), /run name/);
  const a = await cli("start", "flow.md", "--name", "Spring launch");
  const b = await cli("start", "flow.md");
  assert.equal(a.name, "Spring launch");
  assert.equal(b.name, undefined);
  const before = await cli("history", a.run);
  await cli("rename", a.run, "  Spring release  ");
  assert.equal((await cli("resume", a.run, "--claim", a.claim)).name, "Spring release");
  await cli("done", a.run, a.visit, "--claim", a.claim);
  const closed = (await cli("runs")).find(r => r.id === a.run);
  await cli("rename", a.run, "Spring retrospective");
  await assert.rejects(cli("rename", a.run, "bad\nlabel"), /run name/);
  const later = (await cli("runs")).find(r => r.id === a.run);
  assert.equal(later.name, "Spring retrospective");
  assert.equal(later.finished, closed.finished);
  assert.equal((await cli("status", a.run)).status, "finished");
  const history = await cli("history", a.run);
  assert.equal(history.name, later.name);
  assert.deepEqual(history.visits.map(v => v.id), before.visits.map(v => v.id));
  assert.equal((await cli("history", b.run)).name, undefined);
});

test("an option value may start with a dash, while a missing value is still reported", async (t) => {
  const { cli, write } = await fixture(t);
  await write("flow.md", "# Editorial\n\n## Write\n\nWrite the draft.");
  const a = await cli("start", "flow.md");
  // A key from another tool can start with "-": it reaches the claim check.
  await assert.rejects(cli("done", a.run, a.visit, "--claim", "-not-the-key"), (e) => e.code === "CLAIM_REQUIRED");
  await assert.rejects(cli("done", a.run, a.visit, "--claim", "--outcome", "done"), /ambiguous/);
  await cli("wait", a.run, a.visit, "--claim", a.claim, "--reason", "- first item of a list");
  assert.equal((await cli("history", a.run)).visits[0].waits.at(-1).reason, "- first item of a list");
});

test("validate rejects a binding to a step that may not have run on the way there", async (t) => {
  const { cli, write } = await fixture(t);
  // Every step gets a line of instructions after its flow block.
  const flow = (body) => "# Fit\n\n```flow\ninputs: [painting]\noutputs:\n  fit: $steps.record\n```\n\n" + body.replace(/(```flow\n[\s\S]*?```\n)/g, "$1\nDo it.\n");
  // The entry step reads a step that only runs later.
  await write("later.md", flow(`## Measure

\`\`\`flow
id: measure
with:
  painting: $input.painting
  recorded: $steps.record
\`\`\`

| Outcome | Next step |
| --- | --- |
| fits | [Record](#record) |
| adjust | [Measure](#measure) |

## Record

\`\`\`flow
id: record
\`\`\`
`));
  await assert.rejects(cli("validate", "later.md"), (e) => /measure reads \$steps\.record, but record has not always run before it/.test(e.message));

  // A join after a plan check reads a step on only one of its branches.
  await write("join.md", flow(`## Plan

\`\`\`flow
id: plan
outcomes: [seat, skip]
\`\`\`

| Outcome | Next step |
| --- | --- |
| seat | [Seat](#seat) |
| skip | [Skip](#skip) |

## Seat

\`\`\`flow
id: seat
\`\`\`

| Outcome | Next step |
| --- | --- |
| done | [Record](#record) |

## Skip

\`\`\`flow
id: skip
\`\`\`

## Record

\`\`\`flow
id: record
with:
  seated: $steps.seat
  plan: $steps.plan
\`\`\`
`));
  const joined = await cli("validate", "join.md").catch((e) => e);
  assert.match(joined.message, /record reads \$steps\.seat, but seat has not always run before it/);
  assert.doesNotMatch(joined.message, /\$steps\.plan/, "the plan runs on every route to the join");

  // Reading back round after round is fine once the step has run on every route,
  // and $last is null where a run begins.
  await write("loop.md", flow(`## Draft

\`\`\`flow
id: draft
with:
  previous: $last.notes
\`\`\`

## Record

\`\`\`flow
id: record
with:
  draft: $steps.draft
outcomes: [again, done]
\`\`\`

| Outcome | Next step |
| --- | --- |
| again | [Draft](#draft) |
| done | [Finish](#end) |
`));
  const loop = await cli("validate", "loop.md").catch((e) => e);
  assert.match(loop.message, /draft reads a field of \$last, but nothing has run when a run begins there/);
  assert.doesNotMatch(loop.message, /\$steps\.draft|outputs/);

  await write("ok.md", flow("## Record\n\n```flow\nid: record\nwith:\n  painting: $input.painting\n```\n"));
  assert.equal((await cli("validate", "ok.md")).valid, true);
});

test("single Markdown document, persistent loop visits, concurrent delivery and cleanup", async (t) => {
  const { project, cli } = await fixture(t);
  await cli("init");
  await cp(
    join(repo, "docs/examples/revise-a-draft.md"),
    join(project, ".overmaind/workflows/draft.md"),
  );
  assert.equal((await cli("list"))[0].name, "draft");
  await assert.rejects(cli("start", "draft"), /expects inputs/);
  const draft = await cli(
    "start",
    "draft",
    "--input",
    '{"brief":"Write a notice"}',
  );
  const done = (v, result, outcome) =>
    cli(
      "done",
      v.run,
      v.visit,
      "--claim",
      v.claim,
      "--result",
      JSON.stringify(result),
      ...(outcome ? ["--outcome", outcome] : []),
    );
  const [a, b] = await Promise.all([
    done(draft, { draft: "First" }),
    done(draft, { draft: "First" }),
  ]);
  assert.equal(a.visit, b.visit);
  assert.equal(a.step, "evaluate");
  await assert.rejects(done(a, {}, "bad"), /Expected an outcome/);
  const second = await done(a, { feedback: "Shorten it" }, "revise");
  assert.notEqual(second.visit, draft.visit);
  assert.equal(second.previous.feedback, "Shorten it");
  const next = await done(second, { draft: "Short" });
  const deliver = await done(next, {}, "accepted");
  const finished = await done(deliver, { draft: "Short" });
  assert.deepEqual(finished.outputs, { draft: "Short" });
  const log = await cli("history", draft.run);
  assert.deepEqual(
    log.visits.map((v) => v.step),
    ["draft", "evaluate", "draft", "evaluate", "deliver"],
  );
  assert.equal(log.visits[1].next, "draft");
  assert.deepEqual(log.visits[2].inputs, draft.inputs);
  const stillRunning = await cli(
    "start",
    "draft",
    "--input",
    '{"brief":"Another"}',
  );
  assert.deepEqual((await cli("prune", "--before", "2099-01-01")).runs, [
    draft.run,
  ]);
  await cli("prune", "--before", "2099-01-01", "--apply");
  assert.equal((await cli("runs"))[0].id, stillRunning.run);
  await assert.rejects(cli("history", draft.run), /Unknown run/);
});

test("shared step, per-item workflow calls, explicit child outputs and per-child status", async (t) => {
  const { project, cli } = await fixture(t);
  for (const dir of ["steps/editorial", "workflows/editorial"]) {
    await cp(join(repo, ".overmaind", dir), join(project, ".overmaind", dir), { recursive: true });
  }
  assert.equal((await cli("validate")).workflows.length, 2);
  const empty = await cli("start", "editorial/batch", "--input", '{"briefs":[]}');
  assert.deepEqual(empty.outputs, { messages: [] });
  const first = await cli(
    "start",
    "editorial/batch",
    "--input",
    '{"briefs":["Invite the team","Thank the hosts"]}',
  );
  assert.notEqual(first.activeRun, first.run);
  const advance = (s, res, outcome) =>
    cli(
      "done",
      s.run,
      s.visit,
      "--claim",
      s.claim,
      "--result",
      JSON.stringify(res),
      ...(outcome ? ["--outcome", outcome] : []),
    );
  const compare = await advance(first, { text: "Join us." });
  assert.deepEqual(compare.inputs, { brief: "Invite the team", text: "Join us." });
  const second = await advance(compare, {}, "accepted");
  assert.deepEqual(second.inputs, { brief: "Thank the hosts" });
  const child = await cli("status", first.activeRun);
  assert.equal(child.status, "finished");
  assert.equal(child.outputs.text, "Join us.");
  assert.deepEqual((await cli("history", first.activeRun)).inputs, {
    brief: "Invite the team",
  });
  const final = await advance(
    await advance(second, { text: "Thank you." }),
    {},
    "accepted",
  );
  assert.deepEqual(
    final.outputs.messages.map((x) => x.text),
    ["Join us.", "Thank you."],
  );
  assert.equal((await cli("history", first.run)).visits[0].children.length, 2);
});

test("live edits preserve unaffected work and reject stale completions, retaining historical visits", async (t) => {
  const { cli, write } = await fixture(t);
  const flow = (first, second, third) =>
    "# Test\n\n## One\n\n" +
    first +
    "\n\n## Two\n\n" +
    second +
    "\n\n## Three\n\n" +
    third;
  await write("f.md", flow("A", "B", "C"));
  const one = await cli("start", "f.md");
  await write("f.md", flow("A", "B2", "C"));
  const two = await cli("done", one.run, one.visit, "--claim", one.claim);
  assert.equal(two.instructions, "B2");
  await write("f.md", flow("A", "B2", "C2"));
  assert.equal(
    (await cli("next", one.run, "--claim", two.claim)).visit,
    two.visit,
  );
  // Rewording the step being worked on keeps its claim; the next read shows the new text.
  await write("f.md", flow("A", "B3", "C2"));
  const reworded = await cli("next", one.run, "--claim", two.claim);
  assert.equal(reworded.visit, two.visit);
  assert.equal(reworded.instructions, "B3");
  // A later edit elsewhere leaves the reworded visit standing.
  await write("f.md", flow("A", "B3", "C3"));
  assert.equal((await cli("next", one.run, "--claim", two.claim)).visit, two.visit);
  // Changing what the step does makes the claimed visit stale.
  const counted = "```flow\noutcomes: [counted]\n```\n\nB3";
  await write("f.md", flow("A", counted, "C2"));
  await assert.rejects(
    cli("done", one.run, two.visit, "--claim", two.claim),
    (e) => e.code === "STALE_VISIT",
  );
  const revised = await cli("next", one.run);
  assert.equal(revised.instructions, "B3");
  assert.notEqual(revised.visit, two.visit);
  const three = await cli(
    "done",
    one.run,
    revised.visit,
    "--claim",
    revised.claim,
  );
  // Rewording a finished step leaves its work standing.
  await write("f.md", flow("new A", counted, "C2"));
  assert.equal((await cli("next", one.run, "--claim", three.claim)).visit, three.visit);
  await write("f.md", flow("```flow\noutcomes: [fine]\n```\n\nnew A", counted, "C2"));
  await assert.rejects(
    cli("done", one.run, three.visit, "--claim", three.claim),
    (e) => e.code === "STALE_VISIT",
  );
  const changed = await cli("next", one.run);
  assert.equal(changed.step, "one");
  assert.equal(changed.instructions, "new A");
  const log = await cli("history", one.run);
  assert.equal(log.visits.filter((x) => !x.superseded).length, 1);
});

test("an edit during a review loop restarts only the latest round and keeps the latest verdict", async (t) => {
  const { cli, write } = await fixture(t);
  const review = (draft, fold) => `# Review

## Draft

${draft}

## Choose

\`\`\`flow
id: choose
outcomes: [accepted, revise]
\`\`\`

A person chooses.

| Outcome | Next step |
| --- | --- |
| accepted | [Finish](#end) |
| revise | [Fold](#fold) |

## Fold

${fold}

Fold the feedback.

| Outcome | Next step |
| --- | --- |
| done | [Draft](#draft) |
`;
  await write("r.md", review("Draft it.", "```flow\nid: fold\n```"));
  let w = await cli("start", "r.md");
  const root = w.run;
  for (const round of ["r1", "r2", "r3"]) {
    w = await cli("done", root, w.visit, "--claim", w.claim);
    w = await cli("done", root, w.visit, "--claim", w.claim, "--outcome", "revise", "--result", JSON.stringify({ verdict: round }));
    if (round !== "r3") w = await cli("done", root, w.visit, "--claim", w.claim);
  }
  assert.equal(w.step, "fold");

  // Rewording a step every round used leaves all of them standing.
  await write("r.md", review("Draft it again.", "```flow\nid: fold\n```"));
  assert.equal((await cli("next", root, "--claim", w.claim)).visit, w.visit);

  // A real change to the fold sets aside only the open fold of round 3.
  await write("r.md", review("Draft it again.", "```flow\nid: fold\nwith:\n  feedback: $steps.choose\n```"));
  await assert.rejects(cli("done", root, w.visit, "--claim", w.claim), (e) => e.code === "STALE_VISIT");
  const again = await cli("next", root);
  assert.equal(again.step, "fold");
  assert.deepEqual(again.inputs.feedback, { verdict: "r3" });
  const visits = (await cli("history", root)).visits;
  assert.equal(visits.filter((v) => v.superseded).length, 1);
  assert.equal(visits.filter((v) => !v.superseded && v.step === "choose").length, 3, "every round's verdict stays");
});

test("changing a workflow called once per round restarts the call in the latest round only", async (t) => {
  const { cli, write } = await fixture(t);
  const edit = (flow) => `# Edit\n\n## Composite\n\n${flow}Composite the edit.\n`;
  await write("edit.md", edit(""));
  await write("fit.md", `# Fit

## Measure

\`\`\`flow
id: measure
outcomes: [fits, edit]
\`\`\`

Measure the fit.

| Outcome | Next step |
| --- | --- |
| fits | [Finish](#end) |
| edit | [Edit](#edit) |

## Edit

\`\`\`flow
id: edit
call: ./edit.md
\`\`\`

| Outcome | Next step |
| --- | --- |
| done | [Measure](#measure) |
`);
  let w = await cli("start", "fit.md");
  const root = w.run;
  const children = [];
  for (let round = 0; round < 2; round++) {
    w = await cli("done", root, w.visit, "--claim", w.claim, "--outcome", "edit");
    children.push(w.activeRun);
    w = await cli("done", root, w.visit, "--claim", w.claim);
  }
  assert.equal(w.step, "measure");

  await write("edit.md", edit("Take care with the seams.\n\n"));
  assert.equal((await cli("next", root, "--claim", w.claim)).visit, w.visit, "rewording the called step changes nothing");

  await write("edit.md", edit("```flow\noutcomes: [composited]\n```\n\n"));
  await assert.rejects(cli("done", root, w.visit, "--claim", w.claim), (e) => e.code === "STALE_VISIT");
  const redo = await cli("next", root);
  assert.equal(redo.step, "composite");
  assert.equal(redo.activeRun, children[1], "the second round's call is redone");
  const first = (await cli("history", children[0])).visits;
  assert.ok(first.every((v) => !v.superseded), "the first round's call stays as it happened");
});

test("checks run only on advance; failure is recoverable; a conditional route can finish", async (t) => {
  const { cli, write } = await fixture(t);
  const source =
    "# Check\n\n## First\n\nStart.\n\n## Gate\n\n```flow\ncheck: [node, check.cjs]\n```\n\n| Outcome | Next step |\n|---|---|\n|pass|[Last](#last)|\n|fail|[Stop](#end)|\n\n## Last\n\nFinish.";
  await write("f.md", source);
  await write("check.cjs", "process.exit(2)");
  const first = await cli("start", "f.md");
  const pending = await cli(
    "done",
    first.run,
    first.visit,
    "--claim",
    first.claim,
  );
  assert.equal(pending.status, "waiting");
  await write("check.cjs", "process.exit(0)");
  assert.equal((await cli("status", first.run)).status, "waiting");
  const ready = await cli("next", first.run);
  assert.equal(ready.step, "last");
  assert.equal((await cli("history", first.run)).visits[1].outcome, "pass");
  await write("check.cjs", "process.exit(1)");
  const again = await cli("start", "f.md");
  assert.equal(
    (await cli("done", again.run, again.visit, "--claim", again.claim)).status,
    "finished",
  );
});

test("definition errors include the source and reject invalid routes before a run starts", async (t) => {
  const { cli, write, project } = await fixture(t);
  await cli("new", "test-flow");
  await assert.rejects(cli("new", "test-flow"), /exist/i);
  const sample = await readFile(
    join(project, ".overmaind/workflows/test-flow.md"),
    "utf8",
  );
  assert.ok(sample.includes("## Begin"));
  await write(
    "bad.md",
    "# Invalid\n\n## Inspect\n\nChoose.\n\n| Outcome | Next step |\n|---|---|\n|ok|[Gone](#missing)|",
  );
  await assert.rejects(cli("start", "bad.md"), /bad.md.*unknown destination/);
  assert.deepEqual(await cli("runs"), []);
});

test("waiting for an external answer is visible and survives resuming the process", async (t) => {
  const { cli } = await fixture(t);
  await cli("new", "decision");
  const ready = await cli("start", "decision");
  const waiting = await cli(
    "wait",
    ready.run,
    ready.visit,
    "--claim",
    ready.claim,
    "--reason",
    "Awaiting author response",
  );
  assert.equal(waiting.status, "waiting");
  assert.equal(
    (await cli("next", ready.run, "--claim", ready.claim)).reason,
    "Awaiting author response",
  );
  const answer = await cli(
    "done",
    ready.run,
    ready.visit,
    "--claim",
    ready.claim,
    "--result",
    '{"answer":"go"}',
  );
  assert.equal(answer.status, "finished");
  const log = await cli("history", ready.run);
  assert.ok(log.visits[0].waits[0].until);
});

test("a completed child change reopens its call while preserving progress and exposing only declared outputs", async (t) => {
  const { cli, write } = await fixture(t);
  const child = (text) =>
    "# Child\n\n```flow\noutputs: {decision: $last.decision}\n```\n\n## Decide\n\n" +
    text;
  await write("child.md", child("Decide now."));
  await write(
    "parent.md",
    "# Parent\n\n## Consult\n\n```flow\ncall: ./child.md\nselect: decision\noutcomes: [go, stop]\n```\n\n| Outcome | Next step |\n| --- | --- |\n| go | [Record](#record) |\n| stop | [Finish](#end) |\n\n## Record\n\nRecord the decision.",
  );
  const first = await cli("start", "parent.md");
  const parent = await cli(
    "done",
    first.run,
    first.visit,
    "--claim",
    first.claim,
    "--result",
    '{"decision":"go","private":123}',
  );
  assert.deepEqual(parent.previous, { decision: "go" });
  // Rewording alone leaves the finished child standing.
  await write("child.md", child("Decide now, carefully."));
  assert.equal((await cli("next", first.run, "--claim", parent.claim)).visit, parent.visit);
  await write("child.md", child("```flow\noutcomes: [decided]\n```\n\nApply the revised criteria."));
  await assert.rejects(
    cli("done", first.run, parent.visit, "--claim", parent.claim),
    (e) => e.code === "STALE_VISIT",
  );
  const childAgain = await cli("next", first.run);
  assert.equal(childAgain.activeRun, first.activeRun);
  assert.equal(childAgain.instructions, "Apply the revised criteria.");
  const finish = await cli(
    "done",
    first.run,
    childAgain.visit,
    "--claim",
    childAgain.claim,
    "--result",
    '{"decision":"stop"}',
  );
  assert.equal(finish.status, "finished");
  assert.equal((await cli("history", first.activeRun)).visits.length, 2);
});

test("an invalid return value rolls back the completion so the agent can correct its result", async (t) => {
  const { cli, write } = await fixture(t);
  await write(
    "f.md",
    "# Typed result\n\n```flow\noutputs: {answer: $last.answer}\n```\n\n## Answer\n\nReturn an answer.",
  );
  const step = await cli("start", "f.md");
  await assert.rejects(
    cli("done", step.run, step.visit, "--claim", step.claim),
    /Missing value/,
  );
  assert.equal((await cli("status", step.run)).visit, step.visit);
  assert.equal(
    (
      await cli(
        "done",
        step.run,
        step.visit,
        "--claim",
        step.claim,
        "--result",
        '{"answer":42}',
      )
    ).outputs.answer,
    42,
  );
});

test("named mechanical outcomes support multi-way routes and launch commands as argv", async (t) => {
  const { cli, write } = await fixture(t);
  await write(
    "check.cjs",
    'let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>console.log(JSON.stringify({outcome:JSON.parse(s).choice,result:{arg:process.argv[2]}})));',
  );
  await write(
    "f.md",
    '# Multi\n\n```flow\ninputs: [choice]\noutputs: {evidence: $last}\n```\n\n## Decide\n\n```flow\ncheck: [node, check.cjs, "literal space"]\noutcomes: [publish, revise, stop]\n```\n\n| Outcome | Next step |\n|---|---|\n|publish|[Publish](#publish)|\n|revise|[Revise](#revise)|\n|stop|[Finish](#end)|\n\n## Publish\n\nPublish it.\n\n## Revise\n\nRevise it.',
  );
  const result = await cli("start", "f.md", "--input", '{"choice":"stop"}');
  assert.equal(result.status, "finished");
  assert.deepEqual(result.outputs, { evidence: { arg: "literal space" } });
});

test("an invalid workflow edit leaves history readable and the run can resume once repaired", async (t) => {
  const { cli, write } = await fixture(t);
  const original = "# Test\n\n## Work\n\nDo the work.";
  await write("f.md", original);
  const work = await cli("start", "f.md");
  await write("f.md", "# Incomplete edit");
  await assert.rejects(
    cli("done", work.run, work.visit, "--claim", work.claim),
    /at least one/,
  );
  assert.equal((await cli("status", work.run)).visit, work.visit);
  await write("f.md", original);
  assert.equal(
    (await cli("done", work.run, work.visit, "--claim", work.claim)).status,
    "finished",
  );
});

test("cancelled runs retain their history until explicitly pruned", async (t) => {
  const { cli } = await fixture(t);
  await cli("new", "sample");
  const work = await cli("start", "sample");
  assert.equal((await cli("cancel", work.run)).status, "cancelled");
  assert.equal((await cli("history", work.run)).visits.length, 1);
  assert.equal((await cli("status", work.run)).status, "cancelled");
  assert.equal(
    (await cli("prune", "--before", "2099-01-01", "--apply")).runs[0],
    work.run,
  );
  assert.deepEqual(await cli("runs"), []);
});

test("handoff and crash recovery fence competing and stale owners across processes", async (t) => {
  const { cli } = await fixture(t);
  await cli("new", "work");
  const a = await cli("start", "work", "--agent", "author");
  const busy = await cli("resume", a.run, "--agent", "reader");
  assert.equal(busy.status, "busy");
  const status = await cli("status", a.run);
  assert.ok(status.ownership);
  assert.ok(
    !JSON.stringify([busy, status, await cli("history", a.run)]).includes(
      a.claim,
    ),
  );
  await assert.rejects(
    cli("done", a.run, a.visit),
    (e) => e.code === "CLAIM_REQUIRED",
  );
  const args = [
    "resume",
    a.run,
    "--takeover",
    status.ownership,
    "--note",
    "Previous process stopped",
  ];
  const raced = await Promise.allSettled([
    cli(...args, "--agent", "second"),
    cli(...args, "--agent", "third"),
  ]);
  assert.equal(raced.filter((x) => x.status === "fulfilled").length, 1);
  const b = raced.find((x) => x.status === "fulfilled").value;
  await assert.rejects(
    cli("done", a.run, a.visit, "--claim", a.claim),
    (e) => e.code === "CLAIM_REQUIRED",
  );
  await cli(
    "release",
    b.run,
    b.visit,
    "--claim",
    b.claim,
    "--note",
    "Draft already written; proofread it.",
  );
  const c = await cli("resume", a.run, "--agent", "successor");
  assert.match(c.transfers.at(-1).note, /proofread/);
  await assert.rejects(
    cli("wait", c.run, c.visit, "--claim", b.claim, "--reason", "old worker"),
    (e) => e.code === "CLAIM_REQUIRED",
  );
  assert.equal((await cli(...c.command)).status, "finished");
});

test("bounded parallel children can finish out of order and the parent joins them in input order", async (t) => {
  const { cli, write } = await fixture(t);
  await write(
    "item.md",
    "# Item\n\n```flow\ninputs: [name]\noutputs: {name: $input.name}\n```\n\n## Work\n\nDo the work.",
  );
  await write(
    "batch.md",
    "# Batch\n\n```flow\ninputs: [names]\noutputs: {items: $last.items}\n```\n\n## Batch\n\n```flow\ncall: ./item.md\neach: $input.names\nparallel: 2\nwith: {name: $item}\n```",
  );
  const a = await cli(
    "start",
    "batch.md",
    "--input",
    '{"names":["a","b","c"]}',
  );
  const [x, y] = await Promise.all([
    cli("resume", a.run),
    cli("resume", a.run),
  ]);
  const b = [x, y].find((w) => w.claim);
  assert.equal([x, y].filter((w) => w.status === "busy").length, 1);
  assert.equal(b.inputs.name, "b");
  assert.notEqual(a.visit, b.visit);
  const c = await cli(...b.command);
  assert.equal(c.inputs.name, "c");
  assert.equal((await cli(...c.command)).status, "busy");
  const joined = await cli(...a.command);
  assert.deepEqual(joined.outputs.items, [
    { name: "a" },
    { name: "b" },
    { name: "c" },
  ]);
  assert.equal((await cli("history", a.run)).visits[0].children.length, 3);
});

test("named fork joins different child definitions and preserves loop visits on one branch", async (t) => {
  const { cli, write } = await fixture(t);
  await write(
    "inspect.md",
    "# Inspect\n\n```flow\noutputs: {decision: $last}\n```\n\n## Check\n\nEvaluate.\n\n| Outcome | Next step |\n| --- | --- |\n| again | [Check](#check) |\n| accepted | [Finish](#end) |",
  );
  await write(
    "record.md",
    "# Record\n\n```flow\noutputs: {record: $last}\n```\n\n## Record\n\nRecord it.",
  );
  await write(
    "fork.md",
    "# Both\n\n```flow\noutputs: {branches: $last}\n```\n\n## Fork\n\n```flow\nfork:\n  evaluation: {call: ./inspect.md}\n  record: {call: ./record.md}\n```",
  );
  const a = await cli("start", "fork.md");
  const b = await cli("resume", a.run);
  const again = await cli(...a.command, "--outcome", "again");
  assert.notEqual(a.visit, again.visit);
  await cli(...b.command, "--result", "42");
  const final = await cli(
    ...again.command,
    "--outcome",
    "accepted",
    "--result",
    "true",
  );
  assert.deepEqual(final.outputs.branches, {
    evaluation: { decision: true },
    record: { record: 42 },
  });
});

test("validation identifies unreachable steps even if the destination exists", async (t) => {
  const { cli, write } = await fixture(t);
  await write(
    "f.md",
    "# Flow\n\n## Build\n\nBuild.\n\n| Outcome | Next step |\n| --- | --- |\n| done | [Publish](#publish) |\n\n## Review\n\nReview.\n\n## Publish\n\nPublish.",
  );
  await assert.rejects(cli("validate", "f.md"), /Unreachable steps: review/);
});

test("editing assigned work requires a handoff before another worker can start the replacement", async (t) => {
  const { cli, write } = await fixture(t);
  await write("f.md", "# Work\n\n## Build\n\nDo the original work.");
  const a = await cli("start", "f.md", "--agent", "first");
  await write("f.md", "# Work\n\n## Build\n\n```flow\noutcomes: [built]\n```\n\nDo the revised work.");
  assert.equal(
    (await cli("resume", a.run, "--agent", "other")).status,
    "handoff-required",
  );
  assert.equal((await cli("status", a.run)).held[0].owner, "first");
  const b = await cli(
    "resume",
    a.run,
    "--takeover",
    a.ownership,
    "--note",
    "First worker stopped",
  );
  assert.equal(b.instructions, "Do the revised work.");
  assert.notEqual(a.visit, b.visit);
  await assert.rejects(cli(...a.command), (e) => e.code === "STALE_VISIT");
  assert.equal((await cli(...b.command)).status, "finished");
});

test("named starts choose the first step and inputs, for the CLI and for callers", async (t) => {
  const { cli, write, project } = await fixture(t);
  await mkdir(join(project, ".overmaind/workflows"), { recursive: true });
  await write(
    ".overmaind/workflows/poster.md",
    `# Poster

Make a poster from a sketch you have, or draw one from a brief.

\`\`\`flow
inputs:
  brief: What the poster announces.
  sketch: Path of a sketch you already have.
starts:
  brief:
    at: draw
    inputs: [brief]
    description: Draw a sketch from the brief first.
  sketch:
    at: adopt
    inputs: [sketch]
    description: Begin from an existing sketch.
outputs:
  poster: $last
\`\`\`

## Adopt the sketch

\`\`\`flow
id: adopt
with: {sketch: $input.sketch}
\`\`\`

Copy the sketch into the poster folder.

| Outcome | Next step |
| --- | --- |
| done | [Paint](#paint) |

## Draw

\`\`\`flow
with: {brief: $input.brief}
outcomes:
  done: A sketch exists.
\`\`\`

Draw a sketch for the brief.

## Paint

Paint the poster from the sketch.
`,
  );
  await write(
    ".overmaind/workflows/campaign.md",
    `# Campaign

## Poster from a sketch

\`\`\`flow
call: ./poster.md
start: sketch
with: {sketch: "drafts/a.png"}
\`\`\`
`,
  );
  const listed = (await cli("list")).find((w) => w.name === "poster");
  assert.deepEqual(listed.starts.map((s) => [s.name, s.at, s.inputs]), [
    ["brief", "draw", ["brief"]],
    ["sketch", "adopt", ["sketch"]],
  ]);
  assert.equal(listed.inputs[1].description, "Path of a sketch you already have.");
  assert.equal((await cli("show", "poster")).steps[1].outcomeNotes.done, "A sketch exists.");

  await assert.rejects(cli("start", "poster", "--input", '{"brief":"Fair"}'), (e) => e.code === "START_REQUIRED" && /brief \(inputs: brief\); sketch/.test(e.message));
  await assert.rejects(cli("start", "poster", "--start", "sketch", "--input", '{"brief":"Fair"}'), /start sketch expects inputs: sketch/);
  await assert.rejects(cli("start", "poster", "--start", "photo", "--input", "{}"), /no start photo\. Starts: brief, sketch/);

  const fromBrief = await cli("start", "poster", "--start", "brief", "--input", '{"brief":"Fair"}');
  assert.equal(fromBrief.step, "draw");
  const paint = await cli("done", fromBrief.run, fromBrief.visit, "--claim", fromBrief.claim, "--result", '{"sketch":"s.png"}');
  assert.equal(paint.step, "paint");

  const fromSketch = await cli("start", "poster", "--start", "sketch", "--input", '{"sketch":"mine.png"}');
  assert.equal(fromSketch.step, "adopt");
  assert.deepEqual(fromSketch.inputs, { sketch: "mine.png" });
  const painted = await cli("done", fromSketch.run, fromSketch.visit, "--claim", fromSketch.claim, "--result", '{"sketch":"mine.png"}');
  assert.equal(painted.step, "paint");
  assert.deepEqual(painted.previous, { sketch: "mine.png" });
  assert.equal((await cli("history", fromSketch.run)).visits[0].step, "adopt");

  // A live edit keeps the run on its start: the replay begins at that start.
  await write(".overmaind/workflows/poster.md", (await readFile(join(project, ".overmaind/workflows/poster.md"), "utf8")).replace("Paint the poster from the sketch.", "Paint the poster in two colours from the sketch."));
  const resumed = await cli("resume", fromSketch.run, "--claim", painted.claim);
  assert.equal(resumed.step, "paint");
  assert.match(resumed.instructions, /two colours/);
  assert.equal((await cli("history", fromSketch.run)).visits.filter((v) => !v.superseded).length, 2);

  const campaign = await cli("start", "campaign");
  assert.equal(campaign.step, "adopt");
  assert.deepEqual(campaign.inputs, { sketch: "drafts/a.png" });

  // Automatic entry is author opt-in. Match by the whole set of keys, and
  // use the same rule for a caller whose bindings already supply those keys.
  const poster = (await readFile(join(project, ".overmaind/workflows/poster.md"), "utf8"))
    .replace("starts:", "startBy: inputs\nicon: Image\niconColor: Violet\ncategories: [Art, Editorial]\ninternal: true\nstarts:");
  await write(".overmaind/workflows/poster.md", poster);
  const automatic = await cli("start", "poster", "--input", '{"sketch":"found.png"}');
  assert.equal(automatic.step, "adopt");
  const metadata = await cli("show", "poster");
  assert.equal(metadata.startBy, "inputs");
  assert.equal(metadata.icon, "image");
  assert.equal(metadata.iconColor, "violet");
  const entry = (await cli("list")).find((workflow) => workflow.name === "poster");
  assert.deepEqual(entry.categories, ["Art", "Editorial"]);
  assert.equal(entry.internal, true);
  await assert.rejects(cli("start", "poster", "--input", '{"brief":"Fair","sketch":"found.png"}'), { code: "START_REQUIRED" });
  const called = (await readFile(join(project, ".overmaind/workflows/campaign.md"), "utf8"))
    .replace("start: sketch\n", "");
  await write(".overmaind/workflows/campaign.md", called);
  assert.equal((await cli("start", "campaign")).step, "adopt");

});

test("the first result stays available across alternate starts and subsequent visits", async (t) => {
  const { cli, write } = await fixture(t);
  await write("opening.md", `# Open a record

\`\`\`flow
starts:
  direct: {at: open, inputs: []}
  import: {at: adopt, inputs: []}
\`\`\`

## Open

Open a record.

| Outcome | Next step |
| --- | --- |
| done | [Read](#read) |

## Adopt

Adopt a record.

| Outcome | Next step |
| --- | --- |
| done | [Read](#read) |

## Read

\`\`\`flow
with: {original: $first.record, preceding: $last.record}
\`\`\`

Read both references.

| Outcome | Next step |
| --- | --- |
| again | [Open](#open) |
| done | [Finish](#end) |
`);
  const complete = (visit, ...flags) =>
    cli("done", visit.run, visit.visit, "--claim", visit.claim, ...flags);
  for (const [start, record] of [["direct", "first"], ["import", "imported"]]) {
    const opening = await cli("start", "opening.md", "--start", start);
    const first = await complete(opening, "--result", JSON.stringify({ record }));
    assert.deepEqual(first.inputs, { original: record, preceding: record });
    const retry = await complete(first, "--outcome", "again");
    const second = await complete(retry, "--result", '{"record":"second"}');
    assert.deepEqual(second.inputs, { original: record, preceding: "second" });
  }
});

test("a start must supply every input its reachable steps read", async (t) => {
  const { cli, write, project } = await fixture(t);
  await mkdir(join(project, ".overmaind/workflows"), { recursive: true });
  await write(
    ".overmaind/workflows/bad.md",
    "# Bad\n\n```flow\ninputs: [a, b]\nstarts:\n  only-a: {at: one, inputs: [a]}\n```\n\n## One\n\n```flow\nwith: {b: $input.b}\n```\n\nUse b.\n",
  );
  await assert.rejects(cli("validate", "bad"), /Start only-a does not supply b/);
  await write(
    ".overmaind/workflows/bad.md",
    "# Bad\n\n```flow\ninputs: [a]\nstarts:\n  one: {at: two}\n```\n\n## One\n\nFirst.\n\n## Two\n\nSecond.\n",
  );
  await assert.rejects(cli("validate", "bad"), /Unreachable steps: one/);
  await write(
    ".overmaind/workflows/caller.md",
    "# Caller\n\n## Call\n\n```flow\ncall: ./multi.md\nwith: {a: 1}\n```\n",
  );
  await write(
    ".overmaind/workflows/multi.md",
    "# Multi\n\n```flow\ninputs: [a]\nstarts:\n  x: {at: one}\n  y: {at: one}\n```\n\n## One\n\nWork.\n",
  );
  await assert.rejects(cli("validate", "caller"), /caller\.md#call: .*several starts/);
});
