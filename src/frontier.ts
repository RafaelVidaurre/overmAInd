import { entry, type Run, type Session, type Step, type Visit, type Workflow } from "./model.js";

export const live = (run: Run) =>
  run.visits.filter((visit) => !visit.superseded);
export const isCall = (step: Step) => Boolean(step.call || step.fork);

export interface Cursor {
  flow: Workflow;
  run: Run;
  step?: Step;
  visit?: Visit;
}

export function cursor(session: Session, run: Run): Cursor {
  const flow = session.definitions[run.file];
  const last = run.visits.findLast((v) => !v.superseded);
  const visit = last?.ended ? undefined : last;
  const id = last ? (last.ended ? last.next : last.step) : entry(flow, run.start).step;
  return { flow, run, visit, step: flow.steps.find((s) => s.id === id) };
}

export function childCount(step: Step, visit: Visit) {
  if (step.each) return (visit.inputs.items as unknown[]).length;
  return step.fork ? Object.keys(step.fork).length : 1;
}

// A call may schedule another child while siblings are waiting for an agent.
// An ordinary step always contributes exactly one place where work can advance.
export function frontier(session: Session, id = session.id): Cursor[] {
  const all: Cursor[] = [];
  function walk(run: Run) {
    if (run.outputs || run.superseded || session.finished) return;
    const here = cursor(session, run);
    const { step, visit } = here;
    if (!step || !visit || !isCall(step)) {
      all.push(here);
      return;
    }
    const pending = visit.children
      .map((id) => session.runs[id])
      .filter((r) => !r.outputs && !r.superseded);
    const total = childCount(step, visit);
    const width = step.parallel ?? (step.fork ? total : 1);
    if (
      (visit.children.length < total && pending.length < width) ||
      !pending.length
    )
      all.push(here);
    for (const child of pending) walk(child);
  }
  walk(session.runs[id]);
  return all;
}

export interface Work extends Cursor {
  step: Step;
  visit: Visit;
}
export function manual(c: Cursor): c is Work {
  return Boolean(c.visit && c.step && !isCall(c.step) && !c.step.check);
}

export const worklist = (session: Session, id = session.id) =>
  frontier(session, id).filter(manual);
