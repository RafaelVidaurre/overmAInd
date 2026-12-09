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

/** The checkout a run was started in, named when the repository has several. */
export interface RunCheckoutDTO {
  folder: string;
  branch: string | null;
  /** The checkout the viewer was started in. */
  current: boolean;
}

export interface RunSummaryDTO {
  id: string;
  name?: string;
  workflow: string;
  title: string;
  status: RunStatus;
  created: string;
  updated: string;
  finished: string | null;
  /** Steps currently open anywhere in the run tree, deepest first. */
  current: { run: string; workflow: string; step: string; title: string; callTitle: string | null }[];
  runs: number;
  activeRuns: number;
  attachmentCount: number;
  checkout?: RunCheckoutDTO;
}

export interface StepDTO {
  id: string;
  title: string;
  kind: "agent" | "check" | "call" | "fork";
  /** Opening sentence of the step's instructions. */
  summary: string;
  /** Project-relative workflow file this step calls. */
  call: string | null;
  /** Named start of the called workflow. */
  start: string | null;
  /** Named branches of a fork, each calling its own workflow. */
  forks: { name: string; call: string }[];
  each: boolean;
  parallel: number | null;
  outcomes: string[];
  /** Author's description of when each outcome is reported. */
  outcomeNotes: Record<string, string>;
}

/** A way into a workflow. `name` is null for a workflow without starts. */
export interface StartDTO {
  name: string | null;
  /** First step. */
  at: string;
  description: string | null;
  inputs: { name: string; description: string | null }[];
}

export interface EdgeDTO {
  id: string;
  from: string;
  to: string;
  outcomes: string[];
  /** Leads back to the same or an earlier step. */
  loop: boolean;
}

export interface WorkflowDTO {
  file: string;
  icon?: string;
  iconColor?: string;
  categories?: string[];
  internal?: true;
  title: string;
  description: string;
  steps: StepDTO[];
  /** Routes, including one from each start (`@start` or `@start:NAME`). */
  edges: EdgeDTO[];
  starts: StartDTO[];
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
  claimedSince?: string;
  /** Latest explicit release of an open, unclaimed visit. Handoff notes stay private. */
  released?: { from: string; at: string };
  waiting: { reason: string; since: string; approval?: true; processing?: true; action?: { url: string; label: string } } | null;
  attachmentCount: number;
  attachmentRevision?: string;
  thumbnail?: { url: string; label: string; from: { run: string; n: number } };
  /** The decision this visit waits on, when a person can answer it here. */
  decision?: {
    asked: string;
    question: BlockDTO[] | null;
    outcomes: { name: string; note?: string }[];
    /** An extension's review: the person judges each item and the extension picks the outcome. */
    review?: {
      kind: string;
      label: string;
      unavailable?: true;
      verdicts: { name: string; label: string; note?: string }[];
      /** An item judged with several files lists each as a view; the item's own fields are its first view's. */
      items: { id: string; label: string; title: string; mediaType: string; url: string; preview?: string; views?: { label: string; mediaType: string; url: string; preview?: string }[] }[];
    };
  };
  /** A person's recorded answer. */
  answer?: {
    outcome: string; words?: string; via: "viewer" | "relay"; relay?: string; at: string; question?: BlockDTO[];
    review?: { kind: string; items: { label: string; verdict: string; verdictLabel: string; comment?: string }[] };
    /** The answer this one replaced. */
    replaced?: { outcome: string; at: string };
    /** Present while the person may still change the answer: the outcomes to choose from. */
    change?: { name: string; note?: string }[];
  };
  waits: number;
  checkFailures: number;
  children: string[];
}

export interface RunDTO {
  id: string;
  name?: string;
  parent: string | null;
  workflow: string;
  status: RunStatus;
  waitReason: string | null;
  /** Visit number in the parent run that started this run. */
  parentVisit: number | null;
  /** Author's title for this call, including the branch or item when applicable. */
  callTitle: string | null;
  /** Named start the run began at. */
  start: string | null;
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
  checkout?: RunCheckoutDTO;
}

// Workflow definitions discovered in the project. These come from the
// project's Markdown, not from run state. Check commands stay out of the
// browser; `overmaind show` prints them.

export type InlineDTO =
  | { t: "text"; v: string }
  | { t: "code"; v: string }
  | { t: "strong" | "em" | "del"; c: InlineDTO[] }
  | { t: "link"; href: string | null; c: InlineDTO[] }
  /** A file shown with a question: drawn as an image, a 3D model or a player. */
  | { t: "img"; src: string; alt: string; kind: "image" | "model" | "audio" | "video"; size: number }
  | { t: "br" };

export type BlockDTO =
  | { t: "p"; c: InlineDTO[] }
  | { t: "h"; depth: number; c: InlineDTO[] }
  | { t: "pre"; lang: string | null; v: string }
  | { t: "quote"; c: BlockDTO[] }
  | {
      t: "list";
      ordered: boolean;
      start: number | null;
      items: { checked: boolean | null; c: BlockDTO[] }[];
    }
  | { t: "table"; rows: InlineDTO[][][] }
  | { t: "hr" };

export interface WorkflowEntryDTO {
  file: string;
  icon?: string;
  iconColor?: string;
  categories?: string[];
  internal?: true;
  /** Name accepted by `overmaind start`; null outside the workflows directory. */
  name: string | null;
  title: string | null;
  summary: string;
  steps: number;
  inputs: string[];
  /** Names of declared starts; empty for a single implicit start. */
  starts: string[];
  /** Project-relative files this workflow calls directly. */
  calls: string[];
  /** Why the definition cannot be parsed or validated, if it cannot. */
  problem: string | null;
}

export interface DefinitionStepDTO extends StepDTO {
  instructions: BlockDTO[];
  /** Reusable step file supplying instructions and outcomes. */
  shared: string | null;
  /** List expression for a per-item call. */
  items: string | null;
  select: string | null;
  /** Input bindings written as authored expressions. */
  with: { name: string; value: string }[];
}

export interface StepUseDTO {
  file: string;
  title: string | null;
  step: string;
  stepTitle: string;
}

export interface ReusableStepUseDTO extends StepUseDTO {
  with: { name: string; value: string }[];
  routes: { outcome: string; to: string | null; toTitle: string | null }[];
}

export interface ReusableStepEntryDTO {
  file: string;
  /** Author's optional icon and color names, as on a workflow card. */
  icon?: string;
  iconColor?: string;
  name: string | null;
  title: string | null;
  summary: string;
  kind: "agent" | "check" | null;
  workflowCount: number;
  problem: string | null;
}

export interface ReusableStepDefinitionDTO extends ReusableStepEntryDTO {
  instructions: BlockDTO[];
  inputs: { name: string; description: string | null }[] | null;
  outcomes: { name: string; description: string | null }[];
  check: string[] | null;
  uses: ReusableStepUseDTO[];
}

export interface WorkflowDefinitionDTO {
  file: string;
  icon?: string;
  iconColor?: string;
  categories?: string[];
  internal?: true;
  name: string | null;
  /** Content revision, matching the one recorded by new runs. */
  revision: string | null;
  title: string | null;
  description: BlockDTO[];
  inputs: { name: string; description: string | null }[];
  outputs: string[];
  steps: DefinitionStepDTO[];
  edges: EdgeDTO[];
  starts: StartDTO[];
  /** Titles of workflows this one calls, by project-relative file. */
  called: Record<string, string>;
  /** Discoverable workflows with a step that calls this one. */
  callers: StepUseDTO[];
  /** The file itself could not be parsed. */
  error: string | null;
  /** Parsed, but validation of calls or bindings failed. */
  problems: string[];
}
