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
  /** Author's description of when each outcome is reported. */
  outcomeNotes?: Record<string, string>;
  /** Author's description of the bindings supplied to a reusable step. */
  inputNotes?: Record<string, string>;
  routes: Record<string, string>;
  bindings?: Fields;
  check?: string[];
  namedCheck?: boolean;
  call?: string;
  each?: string;
  parallel?: number;
  fork?: Record<string, { call: string; bindings: Fields; start?: string }>;
  select?: string;
  /** Named start of the called workflow. */
  start?: string;
}

/** A named way into a workflow: where it begins and what it needs. */
export interface Start {
  at: string;
  inputs: string[];
  description?: string;
}

export interface Workflow {
  file: string;
  title: string;
  description: string;
  inputs: string[];
  /** Author's description of each input, when written as a mapping. */
  inputNotes?: Record<string, string>;
  /** Declared starts. Without them a run begins at the first step. */
  starts?: Record<string, Start>;
  /** Select a named start when exactly one start accepts the supplied keys. */
  startBy?: "inputs";
  icon?: string;
  iconColor?: string;
  categories?: string[];
  /** Keep this workflow out of the default viewer library. */
  internal?: true;
  outputs: Fields;
  steps: Step[];
  revision: string;
}

/** How a publication relates to a visit; `shown` images illustrate its question. */
export type Relation = "made" | "supplied" | "reviewed" | "shown";
export interface PublicationRef {
  receipt: string;
  relation: Relation;
}
export interface WaitAction {
  label: string;
  url: string;
}

/**
 * A person's answer to a decision. `viewer`: given in the viewer on this
 * machine. `relay`: an agent passed it on, naming where the person said it.
 */
export interface Answer {
  outcome: string;
  words?: string;
  /** A review kind's answer: the person's verdict on each item. */
  review?: { kind: string; items: { id: string; verdict: string; comment?: string }[] };
  via: "viewer" | "relay";
  relay?: string;
  at: string;
  /** The answer this one replaced, when the person changed their answer. */
  replaces?: Answer;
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
  leftUnclaimed?: true;
  publications?: PublicationRef[];
  completionPublication?: PublicationRef;
  instructions: string;
  waits?: {
    since: string;
    reason: string;
    action?: WaitAction;
    kind?: "approval" | "processing";
    /** Markdown a person reads before answering a decision. */
    question?: string;
    /** The extension review kind the person answers with, such as `jam/catalog`. */
    review?: string;
    /** Ordered publication receipts this review was asked about. Absent on older waits. */
    reviewPublications?: string[];
    until?: string;
  }[];
  /** A person's answer to the decision this visit waited on. */
  answer?: Answer;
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
  /** Optional public display name for this instance. Commands still use its ID. */
  name?: string;
  file: string;
  parent?: string;
  inputs: Fields;
  /** Declared start the run began at; absent for a workflow without starts. */
  start?: string;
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

/** The start a run uses, or undefined when the workflow declares none. */
export function startOf(flow: Workflow, name: string | undefined) {
  if (name === undefined) return undefined;
  const start = flow.starts?.[name];
  requireThat(
    start && Object.hasOwn(flow.starts!, name),
    flow.file + " no longer declares the start " + name + ".",
  );
  return start;
}

/** Choose a start for a new run of a workflow. */
export function chooseStart(
  flow: Workflow,
  name: string | undefined,
  supplied?: readonly string[],
): string | undefined {
  const names = Object.keys(flow.starts ?? {});
  if (name === undefined) {
    if (names.length <= 1) return names[0];
    if (flow.startBy === "inputs" && supplied) {
      const matching = names.filter((start) => {
        const expected = flow.starts![start].inputs;
        return expected.length === supplied.length && expected.every((key) => supplied.includes(key));
      });
      if (matching.length === 1) return matching[0];
    }
    throw new Problem(
      "START_REQUIRED",
      flow.file +
        " has several starts. Choose one with --start: " +
        names
          .map(
            (n) =>
              n + " (inputs: " + (flow.starts![n].inputs.join(", ") || "none") + ")",
          )
          .join("; "),
    );
  }
  requireThat(
    names.includes(name),
    flow.file +
      " has no start " +
      name +
      (names.length ? ". Starts: " + names.join(", ") : ". It declares no starts."),
  );
  return name;
}

/** First step and required inputs for a run of this workflow. */
export function entry(flow: Workflow, name: string | undefined) {
  const start = startOf(flow, name);
  return start
    ? { step: start.at, inputs: start.inputs }
    : { step: flow.steps[0].id, inputs: flow.inputs };
}
