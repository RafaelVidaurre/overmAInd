import dagre from "@dagrejs/dagre";
import { destination, type Workflow } from "../model.js";
import type { EdgeDTO, LayoutDTO, StepDTO, WorkflowDTO } from "./dto.js";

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
    call: step.call ?? null,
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
  };
}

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
        from !== START &&
        (index.get(to) ?? Infinity) <= (index.get(from) ?? -1),
    };
    if (outcome && !edge.outcomes.includes(outcome)) edge.outcomes.push(outcome);
    merged.set(id, edge);
  };
  if (flow.steps[0]) add(START, flow.steps[0].id);
  for (const step of flow.steps)
    for (const outcome of step.outcomes)
      add(
        step.id,
        destination(flow, step, outcome) ?? END,
        step.outcomes.length > 1 ? outcome : undefined,
      );
  return [...merged.values()];
}

function wrap(text: string, width: number, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && (line + " " + word).length > width) {
      lines.push(line);
      line = word;
    } else line = line ? line + " " + word : word;
  }
  if (line) lines.push(line);
  if (lines.length > max) {
    lines.length = max;
    lines[max - 1] = lines[max - 1].slice(0, width - 1).trimEnd() + "…";
  }
  return lines.map((l) => (l.length > width ? l.slice(0, width - 1) + "…" : l));
}

function layout(
  flow: Workflow,
  routes: EdgeDTO[],
  rankdir: "TB" | "LR",
): LayoutDTO {
  const g = new dagre.graphlib.Graph({ multigraph: false });
  g.setGraph({
    rankdir,
    nodesep: rankdir === "TB" ? 36 : 28,
    ranksep: rankdir === "TB" ? 46 : 64,
    edgesep: 18,
    marginx: 24,
    marginy: 24,
  });
  g.setDefaultEdgeLabel(() => ({}));
  const lines = new Map<string, string[]>();
  for (const id of [START, END]) {
    lines.set(id, []);
    g.setNode(id, { width: 28, height: 28 });
  }
  for (const step of flow.steps) {
    const text = wrap(step.title || step.id, 24, 2);
    lines.set(step.id, text);
    const longest = Math.max(...text.map((l) => l.length), 8);
    const dto = stepDTO(step);
    // The kind line shares the top row with a visit badge.
    const kind =
      dto.kind.length +
      (dto.each ? 7 : 0) +
      (dto.forks.length ? 4 : 0) +
      (dto.parallel ? 3 + String(dto.parallel).length : 0);
    g.setNode(step.id, {
      width: Math.min(260, Math.max(150, longest * 7.4 + 48, kind * 7.6 + 92)),
      height: 40 + text.length * 17,
    });
  }
  for (const edge of routes) {
    const label = edge.outcomes.join(", ");
    g.setEdge(edge.from, edge.to, {
      id: edge.id,
      width: label ? Math.min(150, label.length * 6.6 + 14) : 0,
      height: label ? 20 : 0,
      labelpos: "c",
      minlen: 1,
      weight: edge.loop ? 1 : 3,
    });
  }
  dagre.layout(g);
  const graph = g.graph();
  return {
    width: Math.ceil(graph.width ?? 0),
    height: Math.ceil(graph.height ?? 0),
    nodes: g.nodes().map((id: string) => {
      const n = g.node(id);
      return {
        id,
        x: n.x ?? 0,
        y: n.y ?? 0,
        width: n.width,
        height: n.height,
        lines: lines.get(id) ?? [],
      };
    }),
    edges: routes.map((edge) => {
      const e = g.edge(edge.from, edge.to);
      return {
        id: edge.id,
        points: (e.points ?? []).map((p: { x: number; y: number }) => ({ x: p.x, y: p.y })),
        label:
          edge.outcomes.length && e.x !== undefined && e.y !== undefined
            ? { x: e.x, y: e.y }
            : null,
      };
    }),
  };
}

const cache = new Map<string, WorkflowDTO>();

// A stored definition is identified by its content revision, so its layout
// can be reused across requests and live updates.
export function workflowDTO(flow: Workflow): WorkflowDTO {
  const key = flow.file + "\n" + flow.revision;
  const hit = cache.get(key);
  if (hit) return hit;
  const routes = edges(flow);
  const dto: WorkflowDTO = {
    file: flow.file,
    title: flow.title,
    description: flow.description,
    steps: flow.steps.map(stepDTO),
    edges: routes,
    layouts: { TB: layout(flow, routes, "TB"), LR: layout(flow, routes, "LR") },
  };
  if (cache.size > 200) cache.clear();
  cache.set(key, dto);
  return dto;
}
