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

const cache = new Map<string, WorkflowDTO>();

// A stored definition is identified by its content revision, so its DTO can
// be reused across requests and live updates.
export function workflowDTO(flow: Workflow): WorkflowDTO {
  const key = flow.file + "\n" + flow.revision;
  const hit = cache.get(key);
  if (hit) return hit;
  const dto: WorkflowDTO = {
    file: flow.file,
    title: flow.title,
    description: flow.description,
    steps: flow.steps.map(stepDTO),
    edges: edges(flow),
    starts: startsDTO(flow),
  };
  if (cache.size > 200) cache.clear();
  cache.set(key, dto);
  return dto;
}
