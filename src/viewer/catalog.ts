import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { Library } from "../markdown.js";
import { destination, type Step, type Workflow } from "../model.js";
import type {
  DefinitionStepDTO,
  ReusableStepDefinitionDTO,
  ReusableStepEntryDTO,
  ReusableStepUseDTO,
  WorkflowDefinitionDTO,
  WorkflowEntryDTO,
} from "./dto.js";
import { workflowDTO } from "./layout.js";
import { prose, summary } from "./prose.js";

const WORKFLOWS = ".overmaind/workflows";
const STEPS = ".overmaind/steps";

const calls = (step: Step) =>
  step.fork
    ? Object.values(step.fork).map((b) => b.call)
    : step.call
      ? [step.call]
      : [];

const expression = (value: unknown) =>
  typeof value === "string" ? value : JSON.stringify(value);

const bindings = (step: Step) =>
  Object.entries(step.bindings ?? {}).map(([name, value]) => ({
    name,
    value: expression(value),
  }));

interface Snapshot {
  fingerprint: string;
  library: Library;
  entries: WorkflowEntryDTO[];
  /** Every file a reader may open: listed workflows and their calls. */
  discoverable: Set<string>;
  loaded: Map<string, Workflow>;
  failures: Map<string, string>;
  problems: Map<string, string>;
  details: Map<string, WorkflowDefinitionDTO>;
  steps: Map<string, ReusableStepDefinitionDTO>;
}

// Reads the project's workflow Markdown on demand. It never writes files,
// creates directories or opens the run database. Each definition is parsed
// and validated on its own so one broken file cannot hide the rest.
export class WorkflowCatalog {
  private snapshot: Snapshot | undefined;
  private sources = new Set<string>();

  constructor(readonly root: string) {}

  /** Error text without this machine's absolute paths. */
  private describe(error: unknown) {
    let text = error instanceof Error ? error.message : String(error);
    text = text.replace(
      /ENOENT: no such file or directory, \w+ '([^']*)'/g,
      (_, path: string) => "missing file " + path,
    );
    for (const prefix of new Set([this.root + sep, this.root]))
      text = text.split(prefix).join("");
    text = text.replace(/^(\S+): missing file \1$/, "Missing file $1");
    return text.length > 600 ? text.slice(0, 599) + "…" : text;
  }

  /** Changes when a definition file or one it references changes. */
  fingerprint(): string {
    const library = new Library(this.root);
    const files = new Set([...library.files(), ...library.stepFiles(), ...this.sources]);
    const hash = createHash("sha256");
    for (const file of [...files].sort()) {
      hash.update(file + "\0");
      try {
        const stat = statSync(resolve(this.root, file));
        hash.update(stat.mtimeMs + ":" + stat.ctimeMs + ":" + stat.size + "\n");
      } catch {
        hash.update("missing\n");
      }
    }
    return hash.digest("hex").slice(0, 16);
  }

  private current(): Snapshot {
    const fingerprint = this.fingerprint();
    if (this.snapshot?.fingerprint === fingerprint) return this.snapshot;
    const library = new Library(this.root);
    const listed = library.files();
    const loaded = new Map<string, Workflow>();
    const failures = new Map<string, string>();
    const problems = new Map<string, string>();
    const discoverable = new Set(listed);
    const sources = new Set(listed);
    const stepUses = new Map<string, ReusableStepUseDTO[]>(
      library.stepFiles().map((file) => [file, []]),
    );
    const pending = [...listed];
    while (pending.length) {
      const file = pending.shift()!;
      let flow: Workflow;
      try {
        flow = library.load(file);
      } catch (e) {
        failures.set(file, this.describe(e));
        continue;
      }
      loaded.set(file, flow);
      for (const step of flow.steps) {
        const shared = library.sharedStep(file, step.id);
        if (shared) {
          sources.add(shared);
          const uses = stepUses.get(shared) ?? [];
          uses.push({
            file,
            title: flow.title,
            step: step.id,
            stepTitle: step.title,
            with: bindings(step),
            routes: step.outcomes.map((outcome) => {
              const to = destination(flow, step, outcome);
              return { outcome, to, toTitle: flow.steps.find((arrow) => arrow.id === to)?.title ?? null };
            }),
          });
          stepUses.set(shared, uses);
        }
        for (const child of calls(step)) {
          sources.add(child);
          if (!discoverable.has(child)) {
            discoverable.add(child);
            pending.push(child);
          }
        }
      }
    }
    for (const file of loaded.keys()) {
      try {
        library.graph(file);
      } catch (e) {
        problems.set(file, this.describe(e));
      }
    }
    const entries = listed.map((file): WorkflowEntryDTO => {
      const flow = loaded.get(file);
      return {
        file,
        name: this.name(file),
        title: flow?.title ?? null,
        icon: flow?.icon,
        iconColor: flow?.iconColor,
        categories: flow?.categories,
        internal: flow?.internal,
        summary: flow ? summary(flow.description) : "",
        steps: flow?.steps.length ?? 0,
        inputs: flow ? [...flow.inputs] : [],
        starts: flow ? Object.keys(flow.starts ?? {}) : [],
        calls: flow ? [...new Set(flow.steps.flatMap(calls))] : [],
        problem: failures.get(file) ?? problems.get(file) ?? null,
      };
    });
    this.sources = sources;
    this.snapshot = {
      fingerprint: this.fingerprint(),
      library,
      entries,
      discoverable,
      loaded,
      failures,
      problems,
      details: new Map(),
      steps: new Map([...stepUses].sort(([a], [b]) => a.localeCompare(b))
        .map(([file, uses]) => [file, this.describeStep(library, file, uses)])),
    };
    return this.snapshot;
  }

  private name(file: string) {
    return file.startsWith(WORKFLOWS + "/") ? file.slice(WORKFLOWS.length + 1, -3) : null;
  }

  list(): WorkflowEntryDTO[] {
    return this.current().entries;
  }

  private describeStep(library: Library, file: string, uses: ReusableStepUseDTO[]): ReusableStepDefinitionDTO {
    const source = {
      file,
      name: file.startsWith(STEPS + "/") ? file.slice(STEPS.length + 1, -3) : null,
      workflowCount: new Set(uses.map((use) => use.file)).size,
      uses,
    };
    try {
      const step = library.loadStep(file);
      return {
        ...source,
        title: step.title,
        summary: summary(step.instructions),
        kind: step.check ? "check" : "agent",
        instructions: prose(step.instructions),
        inputs: step.inputs?.map((name) => ({
          name,
          description: step.inputNotes?.[name] ?? null,
        })) ?? null,
        outcomes: step.outcomes.map((name) => ({
          name,
          description: step.outcomeNotes?.[name] ?? null,
        })),
        check: step.check ?? null,
        problem: null,
        ...(step.icon && { icon: step.icon }),
        ...(step.iconColor && { iconColor: step.iconColor }),
      };
    } catch (e) {
      return {
        ...source, title: null, summary: "", kind: null,
        instructions: [], inputs: null, outcomes: [], check: null,
        problem: this.describe(e),
      };
    }
  }

  listSteps(): ReusableStepEntryDTO[] {
    return this.stepDefinitions().map(
      ({ file, name, title, summary, kind, workflowCount, problem, icon, iconColor }) =>
        ({ file, name, title, summary, kind, workflowCount, problem, ...(icon && { icon }), ...(iconColor && { iconColor }) }),
    );
  }

  stepDefinitions(): ReusableStepDefinitionDTO[] {
    return [...this.current().steps.values()];
  }

  stepDefinition(file: string): ReusableStepDefinitionDTO | undefined {
    return this.current().steps.get(file);
  }

  /** A discoverable definition, or undefined for any other path. */
  definition(file: string): WorkflowDefinitionDTO | undefined {
    const snap = this.current();
    if (!snap.discoverable.has(file)) return undefined;
    const hit = snap.details.get(file);
    if (hit) return hit;
    const flow = snap.loaded.get(file);
    const callers: WorkflowDefinitionDTO["callers"] = [];
    for (const [caller, parent] of snap.loaded)
      for (const step of parent.steps)
        if (calls(step).includes(file))
          callers.push({
            file: caller,
            title: parent.title,
            step: step.id,
            stepTitle: step.title,
          });
    let dto: WorkflowDefinitionDTO;
    if (!flow) {
      dto = {
        file,
        name: this.name(file),
        revision: null,
        title: null,
        description: [],
        inputs: [],
        outputs: [],
        steps: [],
        edges: [],
        starts: [],
        called: {},
        callers,
        error: snap.failures.get(file) ?? "The definition could not be read.",
        problems: [],
      };
    } else {
      const graph = workflowDTO(flow, (child) => snap.loaded.get(child));
      dto = {
        file,
        name: this.name(file),
        revision: flow.revision,
        title: flow.title,
        icon: flow.icon,
        iconColor: flow.iconColor,
        categories: flow.categories,
        internal: flow.internal,
        description: prose(graph.description),
        inputs: flow.inputs.map((name) => ({
          name,
          description: flow.inputNotes?.[name] ?? null,
        })),
        outputs: Object.keys(flow.outputs),
        steps: flow.steps.map((step, i): DefinitionStepDTO => ({
          ...graph.steps[i],
          instructions: prose(step.instructions),
          shared: snap.library.sharedStep(file, step.id) ?? null,
          items: step.each ?? null,
          select: step.select ?? null,
          with: bindings(step),
        })),
        edges: graph.edges,
        starts: graph.starts,
        called: Object.fromEntries(
          flow.steps
            .flatMap(calls)
            .map((child) => [child, snap.loaded.get(child)?.title ?? child]),
        ),
        callers,
        error: null,
        problems: snap.problems.has(file) ? [snap.problems.get(file)!] : [],
      };
    }
    snap.details.set(file, dto);
    return dto;
  }
}
