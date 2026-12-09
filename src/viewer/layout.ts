import { workflowDescription } from "../markdown.js";
import { destination, type Workflow } from "../model.js";
import type { EdgeDTO, StartDTO, StepDTO, WorkflowDTO } from "./dto.js";
import { lead } from "./prose.js";

export const START = "@start";
export const END = "@end";

// Stored definitions may predate or postdate this build, so optional fields
// are read defensively.
type StoredStep = Workflow["steps"][number] & {
  parallel?: unknown;
  fork?: unknown;
};

export function stepDTO(step: StoredStep): StepDTO {
  return {
    id: step.id,
    title: step.title,
    kind: step.call
      ? "call"
      : step.fork
        ? "fork"
        : step.check
          ? "check"
          : "agent",
    summary: lead(step.instructions ?? ""),
    call: step.call ?? null,
    start: typeof step.start === "string" ? step.start : null,
    forks:
      step.fork && typeof step.fork === "object"
        ? Object.entries(step.fork as Record<string, { call?: unknown }>).map(
            ([name, branch]) => ({
              name,
              call: typeof branch?.call === "string" ? branch.call : "",
            }),
          )
        : [],
    each: Boolean(step.each),
    parallel:
      typeof step.parallel === "number" && Number.isFinite(step.parallel)
        ? step.parallel
        : null,
    outcomes: [...step.outcomes],
    outcomeNotes: { ...(step.outcomeNotes ?? {}) },
  };
}

/** The ways into a workflow. One unnamed start when none is declared. */
export function startsDTO(flow: Workflow): StartDTO[] {
  const notes = flow.inputNotes ?? {};
  const input = (name: string) => ({ name, description: notes[name] ?? null });
  if (!flow.starts)
    return [
      {
        name: null,
        at: flow.steps[0]?.id ?? "",
        description: null,
        inputs: flow.inputs.map(input),
      },
    ];
  return Object.entries(flow.starts).map(([name, start]) => ({
    name,
    at: start.at,
    description: start.description ?? null,
    inputs: start.inputs.map(input),
  }));
}

export const startNode = (name: string | null) =>
  name === null ? START : START + ":" + name;

export function edges(flow: Workflow): EdgeDTO[] {
  const index = new Map(flow.steps.map((s, i) => [s.id, i]));
  const merged = new Map<string, EdgeDTO>();
  const add = (from: string, to: string, outcome?: string) => {
    const id = from + "→" + to;
    const edge = merged.get(id) ?? {
      id,
      from,
      to,
      outcomes: [],
      loop:
        to !== END &&
        !from.startsWith(START) &&
        (index.get(to) ?? Infinity) <= (index.get(from) ?? -1),
    };
    if (outcome && !edge.outcomes.includes(outcome)) edge.outcomes.push(outcome);
    merged.set(id, edge);
  };
  for (const start of startsDTO(flow))
    if (start.at) add(startNode(start.name), start.at);
  for (const step of flow.steps)
    for (const outcome of step.outcomes)
      add(
        step.id,
        destination(flow, step, outcome) ?? END,
        step.outcomes.length > 1 ? outcome : undefined,
      );
  return [...merged.values()];
}

/**
 * What a call's outcomes mean when the author described them in the called
 * workflow instead of at the call. A call that selects a child output equal
 * to `$last.outcome` reports the outcome the child ended on, so the child
 * steps that end the run with that outcome describe it. An outcome gets a
 * meaning only when every such step gives the same non-empty one; a step
 * without a description, or two different descriptions, leave it without.
 * A description the call declares itself is kept.
 */
export function calledOutcomeNotes(
  step: Workflow["steps"][number],
  lookup: (file: string) => Workflow | undefined,
): Record<string, string> {
  if (!step.call || !step.select || step.outcomes.length < 2) return {};
  const child = lookup(step.call);
  if (!child || child.outputs?.[step.select] !== "$last.outcome") return {};
  const notes: Record<string, string> = {};
  for (const outcome of step.outcomes) {
    if (step.outcomeNotes && Object.hasOwn(step.outcomeNotes, outcome)) continue;
    const ending = child.steps.filter(
      (s) => s.outcomes.includes(outcome) && destination(child, s, outcome) === null,
    );
    const texts = new Set(ending.map((s) => s.outcomeNotes?.[outcome]?.trim() ?? ""));
    const [text] = texts;
    if (ending.length && texts.size === 1 && text) notes[outcome] = text;
  }
  return notes;
}

const cache = new Map<string, WorkflowDTO>();

/**
 * A workflow for the browser. With `lookup`, a call's outcomes the author
 * described only in the called workflow carry that description too.
 */
export function workflowDTO(
  flow: Workflow,
  lookup?: (file: string) => Workflow | undefined,
): WorkflowDTO {
  const dto = storedDTO(flow);
  if (!lookup) return dto;
  let changed = false;
  const steps = dto.steps.map((step, i) => {
    const notes = calledOutcomeNotes(flow.steps[i], lookup);
    if (!Object.keys(notes).length) return step;
    changed = true;
    return { ...step, outcomeNotes: { ...notes, ...step.outcomeNotes } };
  });
  return changed ? { ...dto, steps } : dto;
}

// A stored definition is identified by its content revision, so its DTO can
// be reused across requests and live updates.
function storedDTO(flow: Workflow): WorkflowDTO {
  const key = flow.file + "\n" + flow.revision;
  const hit = cache.get(key);
  if (hit) return hit;
  const dto: WorkflowDTO = {
    file: flow.file,
    title: flow.title,
    icon: flow.icon,
    iconColor: flow.iconColor,
    categories: flow.categories,
    internal: flow.internal,
    description: workflowDescription(flow.description),
    steps: flow.steps.map(stepDTO),
    edges: edges(flow),
    starts: startsDTO(flow),
  };
  if (cache.size > 200) cache.clear();
  cache.set(key, dto);
  return dto;
}
