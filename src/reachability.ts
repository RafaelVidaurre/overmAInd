import { destination, fields, type Step, type Workflow } from "./model.js";

const END = "\u0000end";

/** Each `$steps.NAME`, `$first` and `$last` a binding reads. */
function refs(value: unknown, out: { steps: Set<string>; previous: Set<string> }) {
  if (typeof value === "string") {
    if (value.startsWith("$steps.")) out.steps.add(value.slice(7).split(".")[0]);
    else if (/^\$(first|last)\./.test(value)) out.previous.add(value.split(".")[0]);
  } else if (Array.isArray(value)) for (const v of value) refs(v, out);
  else if (fields(value)) for (const v of Object.values(value)) refs(v, out);
  return out;
}

function stepRefs(step: Step) {
  const out = { steps: new Set<string>(), previous: new Set<string>() };
  refs(step.bindings, out);
  refs(step.each, out);
  for (const branch of Object.values(step.fork ?? {})) refs(branch.bindings, out);
  return out;
}

function successors(flow: Workflow, step: Step): string[] {
  const outcomes = step.outcomes.length ? step.outcomes : ["done"];
  return [...new Set(outcomes.map((o) => destination(flow, step, o) ?? END))];
}

/**
 * For each step a start reaches, the steps that have finished on every route
 * from that start to it: its dominators, without the step itself.
 */
function alwaysBefore(flow: Workflow, at: string): Map<string, Set<string>> {
  const byId = new Map(flow.steps.map((s) => [s.id, s]));
  const reach: string[] = [];
  const preds = new Map<string, Set<string>>();
  const pending = [at];
  const seen = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    reach.push(id);
    if (id === END) continue;
    for (const next of successors(flow, byId.get(id)!)) {
      if (!preds.has(next)) preds.set(next, new Set());
      preds.get(next)!.add(id);
      pending.push(next);
    }
  }
  const all = new Set(reach);
  const dom = new Map<string, Set<string>>(reach.map((id) => [id, id === at ? new Set([at]) : new Set(all)]));
  for (let changed = true; changed; ) {
    changed = false;
    for (const id of reach) {
      if (id === at) continue;
      let meet: Set<string> | undefined;
      for (const p of preds.get(id) ?? []) {
        const d = dom.get(p)!;
        meet = meet ? new Set<string>([...meet].filter((x: string) => d.has(x))) : new Set<string>(d);
      }
      const next = new Set(meet ?? []);
      next.add(id);
      if (next.size !== dom.get(id)!.size) {
        dom.set(id, next);
        changed = true;
      }
    }
  }
  for (const [id, d] of dom) d.delete(id);
  return dom;
}

/**
 * Bindings that read a step's result before that step can have run: a
 * `$steps.NAME` where some route from a start reaches the binding without
 * passing NAME, or a `$first.`/`$last.` field read where a run can begin.
 * Each such binding fails with "Missing value" at run time on that route.
 */
export function unreachedBindings(flow: Workflow): string[] {
  const problems: string[] = [];
  const starts = flow.starts
    ? Object.entries(flow.starts).map(([name, s]) => ({ name, at: s.at }))
    : [{ name: null as string | null, at: flow.steps[0].id }];
  const where = (name: string | null) => (name === null ? "" : " from start " + name);
  for (const start of starts) {
    const before = alwaysBefore(flow, start.at);
    for (const step of flow.steps) {
      const done = before.get(step.id);
      if (!done) continue;
      const { steps, previous } = stepRefs(step);
      for (const x of steps)
        if (!done.has(x))
          problems.push(step.id + " reads $steps." + x + ", but " + x + " has not always run before it" + where(start.name) + ".");
      if (step.id === start.at)
        for (const p of previous)
          problems.push(step.id + " reads a field of " + p + ", but nothing has run when a run begins there" + where(start.name) + ".");
    }
    const atEnd = before.get(END);
    if (atEnd)
      for (const x of refs(flow.outputs, { steps: new Set(), previous: new Set() }).steps)
        if (!atEnd.has(x))
          problems.push("The outputs read $steps." + x + ", but " + x + " has not always run when the workflow ends" + where(start.name) + ".");
  }
  return [...new Set(problems)];
}
