// The viewer's public contract. Every field is copied deliberately from the
// stored session so that claim tokens, visit IDs, digests, inputs, results,
// check commands and check output never reach a browser.

export type RunStatus =
  | "active"
  | "waiting"
  | "blocked"
  | "finished"
  | "cancelled"
  | "superseded";

export interface RunSummaryDTO {
  id: string;
  workflow: string;
  title: string;
  status: RunStatus;
  created: string;
  updated: string;
  finished: string | null;
  /** Steps currently open anywhere in the run tree, deepest first. */
  current: { run: string; workflow: string; step: string; title: string }[];
  runs: number;
  activeRuns: number;
}

export interface StepDTO {
  id: string;
  title: string;
  kind: "agent" | "check" | "call" | "fork";
  /** Project-relative workflow file this step calls. */
  call: string | null;
  /** Named branches of a fork, each calling its own workflow. */
  forks: { name: string; call: string }[];
  each: boolean;
  parallel: number | null;
  outcomes: string[];
}

export interface EdgeDTO {
  id: string;
  from: string;
  to: string;
  outcomes: string[];
  /** Leads back to the same or an earlier step. */
  loop: boolean;
}

export interface LayoutNodeDTO {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  lines: string[];
}

export interface LayoutDTO {
  width: number;
  height: number;
  nodes: LayoutNodeDTO[];
  edges: {
    id: string;
    points: { x: number; y: number }[];
    label: { x: number; y: number } | null;
  }[];
}

export interface WorkflowDTO {
  file: string;
  title: string;
  description: string;
  steps: StepDTO[];
  edges: EdgeDTO[];
  layouts: { TB: LayoutDTO; LR: LayoutDTO };
}

export interface VisitDTO {
  /** 1-based position among this run's visits. Not a claim. */
  n: number;
  step: string;
  title: string;
  started: string;
  ended: string | null;
  outcome: string | null;
  next: string | null;
  superseded: boolean;
  owner: string | null;
  waiting: { reason: string; since: string } | null;
  waits: number;
  checkFailures: number;
  children: string[];
}

export interface RunDTO {
  id: string;
  parent: string | null;
  workflow: string;
  status: RunStatus;
  waitReason: string | null;
  /** Visit number in the parent run that started this run. */
  parentVisit: number | null;
  visits: VisitDTO[];
}

export interface SessionDTO {
  root: string;
  focus: string;
  created: string;
  updated: string;
  finished: string | null;
  status: RunStatus;
  blocked: "handoff" | "check" | "limit" | "other" | null;
  runs: RunDTO[];
  workflows: Record<string, WorkflowDTO>;
}
