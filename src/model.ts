import { createHash } from "node:crypto";

export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };
export type Fields = { [key: string]: Json };

export class Problem extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export function requireThat(value: unknown, message: string): asserts value {
  if (!value) throw new Problem("INVALID", message);
}

export function fields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function digest(value: unknown): string {
  const encoded = JSON.stringify(value, (_key, v) =>
    fields(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((key) => [key, v[key]]),
        )
      : v,
  );
  return createHash("sha256").update(encoded).digest("hex");
}

export interface Step {
  id: string;
  title: string;
  instructions: string;
  outcomes: string[];
  routes: Record<string, string>;
  bindings?: Fields;
  check?: string[];
  namedCheck?: boolean;
  call?: string;
  each?: string;
  parallel?: number;
  fork?: Record<string, { call: string; bindings: Fields }>;
  select?: string;
}

export interface Workflow {
  file: string;
  title: string;
  description: string;
  inputs: string[];
  outputs: Fields;
  steps: Step[];
  revision: string;
}

export interface Visit {
  id: string;
  step: string;
  title: string;
  revision: string;
  signature: string;
  inputs: Fields;
  previous: Json;
  owner?: { label: string; since: string; epoch: string; digest: string };
  transfers?: { at: string; from: string; to?: string; note: string }[];
  continuation?: string;
  instructions: string;
  waits?: { since: string; reason: string; until?: string }[];
  started: string;
  ended?: string;
  result?: Json;
  outcome?: string;
  next?: string | null;
  superseded?: string;
  reroutes?: { from: string | null; to: string | null; revision: string }[];
  children: string[];
  checkErrors?: { at: string; message: string }[];
}

export interface Run {
  id: string;
  file: string;
  parent?: string;
  inputs: Fields;
  visits: Visit[];
  outputs?: Fields;
  superseded?: boolean;
}

export interface Session {
  id: string;
  created: string;
  updated: string;
  runs: Record<string, Run>;
  definitions: Record<string, Workflow>;
  cancelled?: boolean;
  finished?: string;
  blocked?: string;
  displaced?: { run: string; visit: string }[];
}

export function destination(
  flow: Workflow,
  step: Step,
  outcome: string,
): string | null {
  const route = step.routes[outcome];
  if (Object.hasOwn(step.routes, outcome))
    return route === "end" ? null : route;
  return flow.steps[flow.steps.indexOf(step) + 1]?.id ?? null;
}
