import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import {
  chooseStart,
  digest,
  destination,
  entry,
  fields,
  Problem,
  requireThat,
  type Fields,
  type Json,
  type Run,
  type Session,
  type Step,
  type Visit,
  type Workflow,
  type WaitAction,
} from "./model.js";
import {
  cursor,
  frontier,
  isCall,
  live,
  manual,
  worklist,
  childCount,
} from "./frontier.js";
import { attach, reviewPublications, verifyPublication } from "./publications.js";
import { attempt, Checks, Store } from "./services.js";

const now = () => new Date().toISOString();

const same = (a: unknown, b: unknown) => digest(a) === digest(b);

function resolveValue(spec: Json, env: Fields): Json {
  if (Array.isArray(spec)) return spec.map((v) => resolveValue(v, env));
  if (fields(spec)) return bind(spec, env);
  if (typeof spec !== "string" || !spec.startsWith("$")) return spec;
  if (spec.startsWith("$$")) return spec.slice(1);
  let value: Json = env;
  for (const part of spec.slice(1).split(".")) {
    requireThat(
      (fields(value) || Array.isArray(value)) && Object.hasOwn(value, part),
      "Missing value for " + spec,
    );
    value = (value as Fields)[part];
  }
  return value;
}

function bind(spec: Fields, env: Fields): Fields {
  return Object.fromEntries(
    Object.entries(spec).map(([k, v]) => [k, resolveValue(v, env)]),
  );
}

function context(run: Run): Fields {
  const completed = live(run).filter((v) => v.ended);
  return {
    input: run.inputs,
    first: completed[0]?.result ?? null,
    last: completed.at(-1)?.result ?? null,
    steps: Object.fromEntries(completed.map((v) => [v.step, v.result ?? null])),
  };
}

function checkInputs(flow: Workflow, inputs: Fields, start?: string) {
  const expected = entry(flow, start).inputs;
  requireThat(
    same([...expected].sort(), Object.keys(inputs).sort()),
    flow.file +
      (start ? " start " + start : "") +
      " expects inputs: " +
      (expected.join(", ") || "(none)"),
  );
}

function newRun(
  flow: Workflow,
  inputs: Fields,
  parent?: string,
  name?: string,
): Run {
  const start = chooseStart(flow, name, Object.keys(inputs));
  checkInputs(flow, inputs, start);
  return {
    id: randomUUID(),
    file: flow.file,
    parent,
    inputs,
    ...(start === undefined ? {} : { start }),
    visits: [],
  };
}

export function start(
  defs: Session["definitions"],
  file: string,
  inputs: Fields,
  startName?: string,
  runName?: string,
): Session {
  const root = newRun(defs[file], inputs, undefined, startName);
  if (runName !== undefined) root.name = runName;
  return {
    id: root.id,
    created: now(),
    updated: now(),
    runs: { [root.id]: root },
    definitions: defs,
  };
}

function signature(step: Step) {
  // Routes and descriptions do not change what a visit does.
  const { routes: _routes, outcomeNotes: _outcomes, inputNotes: _inputs, ...execution } = step;
  return digest({ ...execution, outcomes: [...step.outcomes].sort() });
}

function finishVisit(
  flow: Workflow,
  step: Step,
  visit: Visit,
  outcome: string,
  result: Json,
) {
  requireThat(
    step.outcomes.includes(outcome),
    "Expected an outcome from: " + step.outcomes.join(", "),
  );
  visit.result = result;
  visit.outcome = outcome;
  visit.next = destination(flow, step, outcome);
  visit.ended = now();
  const wait = visit.waits?.at(-1);
  if (wait && !wait.until) wait.until = visit.ended;
}

export function retire(session: Session, run: Run) {
  run.superseded = true;
  for (const v of run.visits)
    for (const id of v.children) retire(session, session.runs[id]);
}

// A finished visit still stands when only the step's wording changed: it did
// the same work. Compare with the title and instructions the visit ran with.
function sameWork(step: Step, v: Visit) {
  return (
    signature(step) === v.signature ||
    signature({ ...step, title: v.title, instructions: v.instructions }) === v.signature
  );
}

// Replay the path actually taken. A change to an unvisited branch does not
// erase work. Preserve invalidated visits as part of the historical record.
//
// A run that loops visits the same steps round after round. An edit sets
// aside work from the earliest changed visit whose step does not come round
// again, so the current round restarts under the new definition and earlier
// rounds, with their called runs, stay as they happened.
export function reconcile(session: Session, defs: Session["definitions"]) {
  if (session.finished || same(defs, session.definitions)) return;
  const root = session.runs[session.id];
  checkInputs(defs[root.file], root.inputs, root.start);

  // Before 0.20.1 an open visit took a step's new wording but kept the
  // signature of its old wording, so the next edit of any workflow set it
  // aside. A live visit worded as the definitions it was last reconciled
  // with did that same work: it would have been set aside otherwise.
  for (const run of Object.values(session.runs)) {
    if (run.superseded) continue;
    const steps = session.definitions[run.file]?.steps ?? [];
    for (const v of run.visits) {
      const step = !v.superseded && steps.find((s) => s.id === v.step);
      if (step && step.title === v.title && step.instructions === v.instructions) v.signature = signature(step);
    }
  }

  // Whether replaying a run under the new definitions would change it.
  function changes(run: Run): boolean {
    const flow = defs[run.file];
    const visits = live(run);
    if (stale(run, flow, visits).length) return true;
    const last = visits.at(-1);
    const step = last && flow.steps.find((s) => s.id === last.step);
    const done = last?.ended && step ? destination(flow, step, last.outcome!) === null : false;
    const outputs = done ? bind(flow.outputs, context(run)) : undefined;
    return JSON.stringify(outputs) !== JSON.stringify(run.outputs);
  }

  // Indexes of live visits that no longer match the definition: a step that
  // is gone, changed, reached by a route that now goes elsewhere, or a
  // finished call whose called run would change.
  function stale(run: Run, flow: Workflow, visits: Visit[]): number[] {
    const bad: number[] = [];
    let expected: string | null = entry(flow, run.start).step;
    visits.forEach((v, i) => {
      const step = flow.steps.find((s) => s.id === v.step);
      let wrong = expected !== v.step || !step || !sameWork(step, v);
      if (!wrong && step && isCall(step))
        for (const id of v.children) {
          const child = session.runs[id];
          if (!sameInterface(defs[child.file], child) || (v.ended && changes(child))) wrong = true;
        }
      if (wrong) bad.push(i);
      expected = v.ended && step ? destination(flow, step, v.outcome!) : v.step;
    });
    return bad;
  }

  function replay(run: Run): boolean {
    const flow = defs[run.file];
    const visits = live(run);
    const bad = stale(run, flow, visits);
    const steps = visits.map((v) => v.step);
    const from = bad.length
      ? bad.find((i) => !steps.slice(i + 1).includes(steps[i])) ?? bad.at(-1)!
      : visits.length;
    let invalid = false;
    let expected: string | null = entry(flow, run.start).step;
    visits.forEach((v, i) => {
      const step = flow.steps.find((s) => s.id === v.step);
      if (i < from) {
        if (step && !v.ended) {
          // Open work reads the current wording, and records it as the work it does.
          v.title = step.title;
          v.instructions = step.instructions;
          v.signature = signature(step);
          if (isCall(step)) for (const id of v.children) replay(session.runs[id]);
        }
        if (v.ended && step) {
          expected = destination(flow, step, v.outcome!);
          // Only the last kept visit may take a route the edit changed;
          // earlier ones are history.
          if (i === from - 1 && v.next !== expected) {
            (v.reroutes ??= []).push({ from: v.next ?? null, to: expected, revision: flow.revision });
            v.next = expected;
          }
        }
        return;
      }
      if (i === from && step && isCall(step) && v.ended && sameWork(step, v) && v.children.every((id) => sameInterface(defs[session.runs[id].file], session.runs[id]))) {
        // Keep the child run IDs and their independent progress. Revisit
        // the join and the parent's downstream work with the new outputs.
        for (const id of v.children) replay(session.runs[id]);
        run.visits.push({
          id: randomUUID(),
          step: v.step,
          title: step.title,
          instructions: step.instructions,
          revision: flow.revision,
          signature: v.signature,
          inputs: v.inputs,
          previous: v.previous,
          started: now(),
          children: [...v.children],
        });
        v.superseded = now();
        invalid = true;
        return;
      }
      v.superseded = now();
      for (const id of v.children) retire(session, session.runs[id]);
      invalid = true;
    });
    const previous = run.outputs;
    delete run.outputs;
    if (!invalid && visits.length && expected === null && visits.at(-1)!.ended)
      run.outputs = bind(flow.outputs, context(run));
    return invalid || JSON.stringify(previous) !== JSON.stringify(run.outputs);
  }
  const assigned = worklist(session).filter((w) => w.visit.owner);
  replay(root);
  for (const { run, visit } of assigned) {
    if (visit.superseded || run.superseded)
      (session.displaced ??= []).push({ run: run.id, visit: visit.id });
  }
  if (root.outputs) session.finished = now();
  session.definitions = defs;
}

function sameInterface(flow: Workflow, run: Run) {
  try {
    checkInputs(flow, run.inputs, run.start);
    return true;
  } catch {
    return false;
  }
}

function openVisit(flow: Workflow, run: Run, step: Step): Visit {
  const env = context(run);
  let inputs: Fields;
  if (step.fork) {
    inputs = Object.fromEntries(
      Object.entries(step.fork).map(([name, branch]) => [
        name,
        bind(branch.bindings, env),
      ]),
    );
  } else if (step.each) {
    const items = resolveValue(step.each, env);
    requireThat(Array.isArray(items), step.each + " must resolve to a list.");
    inputs = {
      items: items.map((item) => bind(step.bindings ?? {}, { ...env, item })),
    };
  } else {
    inputs = step.bindings
      ? bind(step.bindings, env)
      : step.call
        ? {}
        : run.inputs;
  }
  const visit = {
    id: randomUUID(),
    step: step.id,
    title: step.title,
    revision: flow.revision,
    signature: signature(step),
    inputs,
    instructions: step.instructions,
    previous: env.last,
    started: now(),
    children: [],
  };
  run.visits.push(visit);
  return visit;
}

function advanceCall(
  session: Session,
  flow: Workflow,
  run: Run,
  step: Step,
  visit: Visit,
) {
  const branches = step.fork ? Object.keys(step.fork).sort() : [];
  const children = visit.children.map((id) => session.runs[id]);
  if (children.length < childCount(step, visit)) {
    const index = children.length;
    const name = branches[index];
    const file = step.fork ? step.fork[name].call : step.call!;
    const inputs = step.fork
      ? (visit.inputs[name] as Fields)
      : step.each
        ? (visit.inputs.items as Fields[])[index]
        : visit.inputs;
    const child = newRun(
      session.definitions[file],
      inputs,
      run.id,
      step.fork ? step.fork[name].start : step.start,
    );
    visit.children.push(child.id);
    session.runs[child.id] = child;
    return;
  }
  const output = step.fork
    ? Object.fromEntries(
        branches.map((name, i) => [name, children[i].outputs!]),
      )
    : step.each
      ? { items: children.map((r) => r.outputs!) }
      : children[0].outputs!;
  const outcome = step.select ? output[step.select] : step.outcomes[0];
  requireThat(
    typeof outcome === "string",
    "Child output " + step.select + " must name an outcome.",
  );
  finishVisit(flow, step, visit, outcome, output);
}

export const advance = (session: Session) =>
  Effect.gen(function* () {
    const checks = yield* Checks;
    const store = yield* Store;
    if (session.displaced?.length) return;
    delete session.blocked;
    // A cycle consisting entirely of checks still yields control to the caller.
    const failed = new Set<string>();
    const deadline = Date.now() + 10000;
    for (
      let n = 0;
      n < 128 && Date.now() < deadline && !session.finished;
      n++
    ) {
      const action = frontier(session).find(
        (c) => !manual(c) && !(c.visit && failed.has(c.visit.id)),
      );
      if (!action) return;
      const { run, flow, step } = action;
      try {
        if (!step) {
          run.outputs = bind(flow.outputs, context(run));
          if (!run.parent) session.finished = now();
          continue;
        }
        const visit = action.visit ?? openVisit(flow, run, step);
        if (isCall(step)) {
          advanceCall(session, flow, run, step, visit);
          continue;
        }
        if (!step.check) continue;
        const checked = yield* Effect.either(
          checks
            .execute(
              step.check,
              visit.inputs,
              step.namedCheck ? step.outcomes : undefined,
              { run: run.id, visit: visit.id },
            )
            .pipe(
              Effect.tap((r) =>
                attempt(() => verifyPublication(store.db, r.publication)),
              ),
            ),
        );
        if (checked._tag === "Left") {
          (visit.checkErrors ??= []).push({
            at: now(),
            message: checked.left.message,
          });
          session.blocked = checked.left.message;
          failed.add(visit.id);
          continue;
        }
        finishVisit(
          flow,
          step,
          visit,
          checked.right.outcome,
          checked.right.result,
        );
        attach(visit, checked.right.publication);
      } catch (e) {
        return yield* Effect.fail(
          e instanceof Problem ? e : new Problem("ADVANCE", String(e)),
        );
      }
    }
    if (!session.finished)
      session.blocked =
        "Automatic advance yielded at its work limit. Use next to continue.";
  });

// Waiting is reported by the actor performing the work. Observation never
// guesses whether an agent is running or whether a human has responded.
export function waitFor(
  session: Session,
  token: string,
  reason: string | null,
  action?: WaitAction,
  kind?: NonNullable<Visit["waits"]>[number]["kind"],
  question?: string,
  review?: { kind: string; publications: string[] },
) {
  const work = worklist(session).find((w) => w.visit.id === token);
  const { visit, run } = work ?? {};
  if (!run || !visit || visit.id !== token || visit.ended || session.finished)
    throw new Problem("STALE_VISIT", "Read the current visit with next.");
  const step = session.definitions[run.file].steps.find(
    (s) => s.id === visit.step,
  )!;
  requireThat(
    !step.call && !step.check,
    "Only an agent step can report a wait.",
  );
  requireThat(
    reason === null || reason.trim(),
    "Provide --reason explaining what the visit is waiting for.",
  );
  const previous = visit.waits?.at(-1);
  // Capture an open legacy review before another wait attaches a new candidate.
  if (previous?.review && !previous.until && !previous.reviewPublications)
    previous.reviewPublications = reviewPublications(visit.publications ?? []);
  if (reason === null) {
    if (previous && !previous.until) previous.until = now();
    return;
  }
  const waits = (visit.waits ??= []);
  if (
    previous?.reason === reason &&
    !previous.until &&
    previous.action?.url === action?.url &&
    previous.kind === kind &&
    previous.question === question &&
    previous.review === review?.kind &&
    (!review || same(previous.reviewPublications, review.publications)) &&
    previous.action?.label === action?.label
  )
    return;
  // The viewer and the extension use "since" as the identity of this question.
  const since = new Date(Math.max(Date.now(), previous ? Date.parse(previous.since) + 1 : 0)).toISOString();
  if (previous && !previous.until) previous.until = since;
  waits.push({
    since,
    reason,
    ...(action && { action }),
    ...(kind && { kind }),
    ...(question && { question }),
    ...(review && { review: review.kind, reviewPublications: review.publications }),
  });
}

export function report(
  session: Session,
  token: string,
  outcome: string | undefined,
  result: Json,
) {
  const { run, visit } =
    worklist(session).find((w) => w.visit.id === token) ?? {};
  if (!run || !visit || visit.id !== token || visit.ended || session.finished) {
    const prior = Object.values(session.runs)
      .filter((r) => !r.superseded)
      .flatMap(live)
      .find((v) => v.id === token);
    if (
      prior?.ended &&
      (outcome === undefined || prior.outcome === outcome) &&
      same(prior.result, result)
    )
      return false;
    throw new Problem(
      "STALE_VISIT",
      "This visit is no longer current. Read the current instructions with next.",
    );
  }
  const flow = session.definitions[run.file];
  const step = flow.steps.find((s) => s.id === visit.step)!;
  requireThat(!step.call && !step.check, "This visit is advanced by the CLI.");
  const selected =
    outcome ?? (step.outcomes.length === 1 ? step.outcomes[0] : undefined);
  requireThat(
    selected,
    "Supply --outcome with one of: " + step.outcomes.join(", "),
  );
  finishVisit(flow, step, visit, selected, result);
  return true;
}

export function view(s: Session, id = s.id, target?: string) {
  const inspected = s.runs[id];
  const base = { run: id, root: s.id, name: inspected.name, workflow: inspected.file };
  if (s.displaced?.length && !s.finished) {
    const held = s.displaced.map((ref) => {
      const v = s.runs[ref.run].visits.find((v) => v.id === ref.visit)!;
      return {
        ...ref,
        step: v.step,
        owner: v.owner?.label,
        ownership: v.owner?.epoch,
      };
    });
    return {
      ...base,
      status: "handoff-required",
      reason:
        "The edit replaced assigned work. Its previous owner must acknowledge the change, or explicitly take over after that worker stops.",
      held,
    };
  }
  if (inspected.superseded) return { ...base, status: "superseded" };
  if (inspected.outputs)
    return { ...base, status: "finished", outputs: inspected.outputs };
  if (s.cancelled) return { ...base, status: "cancelled" };
  const work = worklist(s, id);
  const chosen =
    work.find((w) => w.visit.id === target) ??
    work.find((w) => !w.visit.owner) ??
    work[0] ??
    cursor(s, inspected);
  const { run, visit } = chosen;
  const flow = s.definitions[run.file];
  const step = flow.steps.find((x) => x.id === visit?.step);
  const ready = step && visit && !visit.ended && !step.check && !isCall(step);
  const common = { ...base, activeRun: run.id, activeWorkflow: run.file };
  if (!ready && s.blocked)
    return {
      ...common,
      status: "waiting",
      reason: s.blocked,
      command: ["next", s.id],
    };
  if (!ready) return { ...common, status: "waiting", command: ["next", s.id] };
  const wait = visit.waits?.at(-1);
  return {
    ...common,
    available: work
      .filter((w) => !w.visit.owner)
      .map((w) => ({ visit: w.visit.id, run: w.run.id, step: w.step.id })),
    owner: visit.owner?.label,
    ownership: visit.owner?.epoch,
    held: work
      .filter((w) => w.visit.owner)
      .map((w) => ({
        visit: w.visit.id,
        run: w.run.id,
        step: w.step.id,
        owner: w.visit.owner!.label,
        ownership: w.visit.owner!.epoch,
      })),
    transfers: visit.transfers,
    status: wait && !wait.until ? "waiting" : "ready",
    reason: wait?.until ? undefined : wait?.reason,
    ...(wait?.action && !wait.until && { action: wait.action }),
    ...(wait?.kind && !wait.until && { [wait.kind]: true }),
    step: step.id,
    title: step.title,
    visit: visit.id,
    instructions: step.instructions,
    inputs: visit.inputs,
    ...(step.inputNotes && { inputNotes: step.inputNotes }),
    previous: visit.previous,
    outcomes: step.outcomes,
    ...(step.outcomeNotes && { outcomeNotes: step.outcomeNotes }),
    revision: flow.revision,
    command: ["resume", s.id],
  };
}

export function history(s: Session, id: string) {
  const run = s.runs[id];
  requireThat(run, "Unknown run: " + id);
  return {
    run: run.id,
    name: run.name,
    workflow: run.file,
    parent: run.parent,
    inputs: run.inputs,
    outputs: run.outputs,
    superseded: run.superseded ?? false,
    visits: run.visits.map(
      ({ signature: _, owner, continuation: __, ...v }) => ({
        ...v,
        owner: owner?.label,
      }),
    ),
  };
}
