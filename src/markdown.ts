import { readFileSync, readdirSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { toString } from "mdast-util-to-string";
import type { RootContent, Table } from "mdast";
import { parseDocument } from "yaml";
import {
  chooseStart,
  digest,
  entry,
  fields,
  Problem,
  requireThat,
  type Fields,
  type Start,
  type Step,
  type Workflow,
} from "./model.js";

const markdown = unified().use(remarkParse).use(remarkGfm);
const configBlock = (node: RootContent) =>
  node.type === "code" && node.lang === "flow";
const slug = (s: string) =>
  s
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "");
const allowedKey = (key: string) =>
  !["__proto__", "constructor", "prototype"].includes(key);
const routeTable = (node: RootContent): node is Table =>
  node.type === "table" &&
  node.children[0]?.children
    .map((c) => toString(c).trim().toLowerCase())
    .join("|") === "outcome|next step";

function config(nodes: RootContent[], keys: string[]): Fields {
  const blocks = nodes.filter(configBlock);
  requireThat(blocks.length <= 1, "Use at most one flow block per section.");
  if (!blocks.length) return {};
  const block = blocks[0];
  if (block.type !== "code") throw new Error("Expected code block");
  const parsed = parseDocument(block.value);
  requireThat(
    !parsed.errors.length,
    parsed.errors.map((x) => x.message).join("\n"),
  );
  const value: unknown = parsed.toJS({ maxAliasCount: 0 });
  requireThat(fields(value), "A flow block must be a mapping.");
  for (const key of Object.keys(value))
    requireThat(keys.includes(key), "Unknown flow field: " + key);
  // All stored definitions and CLI values must round-trip as ordinary JSON.
  requireThat(
    JSON.stringify(value, (_k, v) => {
      requireThat(
        typeof v !== "number" || Number.isFinite(v),
        "Use finite numbers.",
      );
      return v;
    }) !== undefined,
    "Expected JSON-compatible values",
  );
  return value;
}

function strings(value: unknown, label: string): string[] {
  requireThat(
    Array.isArray(value) &&
      value.every((x) => typeof x === "string" && x.trim() && allowedKey(x)),
    label + " must be a list of non-empty strings.",
  );
  return value as string[];
}

function names(value: unknown, label: string): string[] {
  const list = strings(value, label);
  requireThat(new Set(list).size === list.length, "Duplicate " + label);
  return list;
}

function object(value: unknown, label: string): Fields {
  requireThat(
    fields(value) && Object.keys(value).every(allowedKey),
    label + " must be a mapping.",
  );
  return value;
}

const markdownText = (source: string, nodes: RootContent[]) =>
  nodes
    .map((node) =>
      source.slice(node.position!.start.offset, node.position!.end.offset),
    )
    .join("\n\n");

/** Present the introduction without top-level code blocks owned by extensions. */
export function workflowDescription(source: string): string {
  const prose = markdown.parse(source).children.filter((node) => node.type !== "code");
  return markdownText(source, prose);
}

function doc(source: string) {
  const nodes = markdown.parse(source).children;
  requireThat(
    nodes[0]?.type === "heading" && nodes[0].depth === 1,
    "Start with a # title.",
  );
  const title = toString(nodes[0]).trim();
  requireThat(title.length > 0, "Empty document title.");
  requireThat(
    !nodes.slice(1).some((n) => n.type === "heading" && n.depth === 1),
    "Use a single # title.",
  );
  const text = (nodes: RootContent[]) => markdownText(source, nodes);
  return { nodes: nodes.slice(1), title, text };
}

// `inputs` and `outcomes` are lists of names, or mappings from each name to
// a short description for the people and agents who read the workflow.
function described(value: unknown, label: string) {
  if (value === undefined) return undefined;
  if (Array.isArray(value)) return { names: value, notes: undefined };
  const map = object(value, label);
  const notes: Record<string, string> = {};
  for (const [name, note] of Object.entries(map)) {
    requireThat(name.trim(), label + " must have non-empty names.");
    requireThat(
      note === null || typeof note === "string",
      "Describe " + name + " in " + label + " with text, or leave it empty.",
    );
    if (typeof note === "string" && note.trim()) notes[name] = note.trim();
  }
  return {
    names: Object.keys(map),
    notes: Object.keys(notes).length ? notes : undefined,
  };
}

function inputList(value: unknown) {
  const list = described(value, "inputs");
  return { inputs: names(list?.names ?? [], "inputs"), notes: list?.notes };
}

const startPattern = /^[a-z0-9][a-z0-9-]*$/;

function startName(value: unknown, id: string): string | undefined {
  if (value === undefined) return undefined;
  requireThat(
    typeof value === "string" && startPattern.test(value),
    id + ": start must name a start in lowercase words joined by hyphens.",
  );
  return value;
}

// Starts are named ways into a workflow. Each names its first step and the
// inputs a caller supplies for it.
function startList(
  value: unknown,
  inputs: string[],
  steps: Map<string, unknown>,
): Record<string, Start> | undefined {
  if (value === undefined) return undefined;
  const map = object(value, "starts");
  const entries = Object.entries(map);
  requireThat(entries.length > 0, "starts needs at least one start.");
  const out: Record<string, Start> = {};
  for (const [name, spec] of entries) {
    requireThat(
      startPattern.test(name),
      "Start names use lowercase words joined by hyphens: " + name,
    );
    requireThat(
      fields(spec) &&
        Object.keys(spec).every((k) => ["at", "inputs", "description"].includes(k)),
      "Start " + name + " takes at, inputs and description.",
    );
    const at = spec.at;
    requireThat(
      typeof at === "string" && steps.has(at),
      "Start " + name + " needs at: the ID of a step in this workflow.",
    );
    const needs = spec.inputs === undefined ? [...inputs] : names(spec.inputs, "start " + name + " inputs");
    for (const input of needs)
      requireThat(
        inputs.includes(input),
        "Start " + name + " lists " + input + ", which is not a declared input.",
      );
    const description = spec.description;
    requireThat(
      description === undefined || (typeof description === "string" && description.trim()),
      "Start " + name + " description must be text.",
    );
    out[name] = {
      at,
      inputs: needs,
      ...(typeof description === "string" ? { description: description.trim() } : {}),
    };
  }
  return out;
}

/** Input names read by `$input.NAME` expressions anywhere in a value. */
function inputRefs(value: unknown): string[] {
  if (typeof value === "string")
    return value.startsWith("$input.") ? [value.slice(7).split(".")[0]] : [];
  if (Array.isArray(value)) return value.flatMap(inputRefs);
  if (fields(value)) return Object.values(value).flatMap(inputRefs);
  return [];
}

const stepKeys = [
  "id",
  "use",
  "outcomes",
  "with",
  "check",
  "call",
  "each",
  "parallel",
  "fork",
  "select",
  "start",
];
const sharedKeys = ["inputs", "outcomes", "check", "icon", "iconColor"];

/**
 * An author's optional icon and color for a workflow card or a reusable
 * step. They are names the viewer looks up, so any well-formed name is
 * accepted and an unknown one falls back there. Appearance never reaches a
 * step's execution or its signature.
 */
function appearance(icon: unknown, iconColor: unknown) {
  requireThat(
    icon === undefined || (typeof icon === "string" && /^[a-z][a-z0-9-]{0,31}$/i.test(icon.trim())),
    "icon must be an icon name.",
  );
  requireThat(
    iconColor === undefined || (typeof iconColor === "string" && /^[a-z][a-z0-9-]{0,31}$/i.test(iconColor.trim())),
    "iconColor must be a color name.",
  );
  return {
    ...(typeof icon === "string" ? { icon: icon.trim().toLowerCase() } : {}),
    ...(typeof iconColor === "string" ? { iconColor: iconColor.trim().toLowerCase() } : {}),
  };
}

function behavior(checkValue: unknown, outcomeValue: unknown, defaults: string[]) {
  const check = checkValue === undefined ? undefined : strings(checkValue, "check");
  requireThat(!check || check.length > 0, "Empty check command");
  const namedCheck = check && outcomeValue !== undefined ? true : undefined;
  const declared = described(outcomeValue, "outcomes");
  const outcomes = check && !namedCheck
    ? ["pass", "fail"]
    : names(declared?.names ?? defaults, "outcomes");
  return { check, namedCheck, outcomes, outcomeNotes: declared?.notes };
}

interface ReusableStep extends ReturnType<typeof behavior> {
  title: string;
  instructions: string;
  inputs?: string[];
  inputNotes?: Record<string, string>;
  /** Viewer appearance only; never copied onto a workflow's step. */
  icon?: string;
  iconColor?: string;
}

export class Library {
  private cache = new Map<string, Workflow>();
  private reusable = new Map<string, ReusableStep>();
  // Reusable step files by workflow and step ID. Kept beside the parsed
  // definition so stored workflows and their revisions stay unchanged.
  private shared = new Map<string, Map<string, string>>();
  constructor(readonly root: string) {}

  /** Project-relative file a step's `use` resolved to, if any. */
  sharedStep(file: string, step: string): string | undefined {
    return this.shared.get(file)?.get(step);
  }

  path(base: string, reference: unknown): string {
    requireThat(
      typeof reference === "string" && reference.endsWith(".md"),
      "Use a Markdown file path.",
    );
    const file = relative(this.root, resolve(this.root, base, reference))
      .split(sep)
      .join("/");
    requireThat(
      !file.startsWith("../") && file !== "..",
      "Definition is outside the project: " + reference,
    );
    return file;
  }

  files(): string[] {
    return this.markdownFiles(".overmaind/workflows");
  }

  stepFiles(): string[] {
    return this.markdownFiles(".overmaind/steps");
  }

  private markdownFiles(dir: string): string[] {
    try {
      return readdirSync(resolve(this.root, dir), { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith(".md"))
        .map((e) => this.path("", resolve(e.parentPath, e.name)))
        .sort();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  }

  /** Read the same step definition for workflow authoring and discovery. */
  loadStep(file: string): ReusableStep {
    const cached = this.reusable.get(file);
    if (cached) return cached;
    try {
      const source = doc(readFileSync(resolve(this.root, file), "utf8"));
      requireThat(
        !source.nodes.some(routeTable),
        "Route shared outcomes in the calling workflow.",
      );
      const meta = config(source.nodes, sharedKeys);
      const inputs = meta.inputs === undefined ? undefined : inputList(meta.inputs);
      const step: ReusableStep = {
        title: source.title,
        instructions: source.text(source.nodes.filter((node) => !configBlock(node))),
        inputs: inputs?.inputs,
        inputNotes: inputs?.notes,
        ...behavior(meta.check, meta.outcomes, ["done"]),
        ...appearance(meta.icon, meta.iconColor),
      };
      requireThat(step.outcomes.length > 0, "Declare at least one outcome.");
      requireThat(step.instructions || step.check, "Provide instructions or a check.");
      this.reusable.set(file, step);
      return step;
    } catch (e) {
      throw new Problem(
        "DEFINITION",
        file + ": " + (e instanceof Error ? e.message : e),
      );
    }
  }

  load(file: string): Workflow {
    const cached = this.cache.get(file);
    if (cached) return cached;
    try {
      const flow = this.parse(file);
      this.cache.set(file, flow);
      return flow;
    } catch (e) {
      throw new Problem(
        "DEFINITION",
        file + ": " + (e instanceof Error ? e.message : e),
      );
    }
  }

  graph(file: string): Record<string, Workflow> {
    const flows: Record<string, Workflow> = Object.create(null);
    const visit = (path: string, stack: string[]) => {
      requireThat(
        !stack.includes(path),
        "Recursive workflow call: " + [...stack, path].join(" → "),
      );
      if (flows[path]) return;
      const flow = this.load(path);
      flows[path] = flow;
      for (const step of flow.steps) {
        const calls: { call: string; bindings?: Fields; start?: string }[] =
          step.fork
            ? Object.values(step.fork)
            : step.call
              ? [{ call: step.call, bindings: step.bindings, start: step.start }]
              : [];
        for (const binding of calls) {
          const child = binding.call;
          visit(child, [...stack, path]);
          let chosen: string | undefined;
          try {
            chosen = chooseStart(flows[child], binding.start, Object.keys(binding.bindings ?? {}));
          } catch (e) {
            throw new Problem(
              "INVALID",
              path + "#" + step.id + ": " + (e instanceof Error ? e.message : e),
            );
          }
          if (step.select)
            requireThat(
              Object.hasOwn(flows[child].outputs, step.select),
              path +
                "#" +
                step.id +
                ": " +
                child +
                " does not declare output " +
                step.select,
            );
          const supplied = Object.keys(binding.bindings ?? {}).sort();
          const expected = entry(flows[child], chosen).inputs;
          requireThat(
            JSON.stringify(supplied) === JSON.stringify([...expected].sort()),
            path +
              "#" +
              step.id +
              ": bind exactly the inputs " +
              (chosen ? "of start " + chosen + " of " : "declared by ") +
              child +
              ": " +
              (expected.join(", ") || "(none)"),
          );
        }
      }
    };
    visit(file, []);
    return flows;
  }

  private parse(file: string): Workflow {
    const source = readFileSync(resolve(this.root, file), "utf8");
    const { nodes, title, text } = doc(source);
    const heads = nodes.flatMap((n, i) =>
      n.type === "heading" && n.depth === 2 ? [i] : [],
    );
    requireThat(heads.length, "Define at least one ## step.");
    const intro = nodes.slice(0, heads[0]);
    const header = config(intro, ["inputs", "outputs", "starts", "startBy", "icon", "iconColor", "categories", "internal"]);
    const { inputs, notes } = inputList(header.inputs);
    const outputs = object(header.outputs ?? {}, "outputs");
    const description = text(intro.filter((n) => !configBlock(n)));
    const shared = new Map<string, string>();
    const steps = heads.map((offset, index): Step => {
      const title = toString(nodes[offset]);
      const body = nodes.slice(offset + 1, heads[index + 1]);
      const meta = config(body, stepKeys);
      const id = meta.id ?? slug(title);
      requireThat(
        typeof id === "string" && id.length && slug(id) === id && id !== "end",
        "Invalid step ID for " + title,
      );
      const tables = body.filter(routeTable);
      requireThat(tables.length <= 1, id + ": use one routing table.");
      const routes: Record<string, string> = Object.create(null);
      for (const row of tables[0]?.children.slice(1) ?? []) {
        requireThat(
          row.children.length === 2,
          id + ": expected two route columns.",
        );
        const [left, right] = row.children;
        const outcome = toString(left).trim();
        const link = right.children[0];
        requireThat(
          outcome && allowedKey(outcome) && !Object.hasOwn(routes, outcome),
          id + ": empty or duplicate outcome",
        );
        requireThat(
          right.children.length === 1 &&
            link.type === "link" &&
            link.url.startsWith("#"),
          id + ": link to a local step or #end.",
        );
        routes[outcome] = link.url.slice(1);
      }
      let instructions = text(
        body.filter((n) => !configBlock(n) && !routeTable(n)),
      );
      let reused: ReusableStep | undefined;
      if (meta.use !== undefined) {
        requireThat(
          !instructions &&
            !["check", "outcomes", "call"].some((k) => k in meta),
          id +
            ": shared instructions and outcomes belong in the referenced file.",
        );
        const path = this.path(dirname(file), meta.use);
        reused = this.loadStep(path);
        instructions = reused.instructions;
        shared.set(id, path);
      }
      const routeNames = Object.keys(routes);
      const { check, namedCheck, outcomes, outcomeNotes } = reused ?? behavior(
        meta.check,
        meta.outcomes,
        routeNames.length ? routeNames : ["done"],
      );
      requireThat(
        !(check && meta.call !== undefined),
        "A step cannot both check and call.",
      );
      const call =
        meta.call === undefined
          ? undefined
          : this.path(dirname(file), meta.call);
      let fork: Step["fork"];
      if (meta.fork !== undefined) {
        requireThat(
          !call && !check && !meta.use && meta.with === undefined,
          id + ": fork defines its own calls and input bindings.",
        );
        const entries = Object.entries(object(meta.fork, "fork"));
        requireThat(
          entries.length > 0,
          id + ": fork needs at least one branch.",
        );
        fork = Object.fromEntries(
          entries.map(([name, value]) => {
            requireThat(
              fields(value) &&
                Object.keys(value).every((key) =>
                  ["call", "with", "start"].includes(key),
                ),
              id + ": each fork branch needs a call and optional with and start.",
            );
            return [
              name,
              {
                call: this.path(dirname(file), value.call),
                bindings: object(value.with ?? {}, "with"),
                start: startName(value.start, id),
              },
            ];
          }),
        );
      }
      const parallel = meta.parallel;
      requireThat(
        parallel === undefined ||
          ((meta.each !== undefined || fork) &&
            typeof parallel === "number" &&
            Number.isSafeInteger(parallel) &&
            parallel > 0),
        id + ": parallel needs a positive integer on a fork or per-item call.",
      );
      const each = meta.each;
      const select = meta.select;
      requireThat(
        meta.start === undefined || call,
        id + ": start names a start of the workflow this step calls.",
      );
      requireThat(
        each === undefined ||
          (call && typeof each === "string" && each.startsWith("$")),
        "each needs a workflow call and a list expression.",
      );
      requireThat(
        select === undefined ||
          (call && !each && typeof select === "string" && select.length > 0),
        "select needs a single call and an output name.",
      );
      requireThat(outcomes.length > 0, id + ": invalid outcomes.");
      requireThat(
        (!call && !fork) || select || outcomes.length === 1,
        id + ": select a child output to choose between outcomes.",
      );
      requireThat(
        (!routeNames.length && outcomes.length === 1) ||
          (outcomes.length === routeNames.length &&
            outcomes.every((k) => Object.hasOwn(routes, k))),
        id + ": map every outcome exactly once.",
      );
      requireThat(
        instructions || check || call || fork,
        id + ": provide instructions, a check or a workflow call.",
      );
      let bindings = meta.with === undefined ? undefined : object(meta.with, "with");
      if (reused?.inputs) {
        const supplied = Object.keys(bindings ?? {});
        requireThat(
          supplied.length === reused.inputs.length &&
            reused.inputs.every((name) => supplied.includes(name)),
          id + ": bind exactly the inputs of " + shared.get(id) + ": " +
            (reused.inputs.join(", ") || "(none)"),
        );
        bindings ??= {};
      }
      return {
        id,
        title,
        instructions,
        outcomes,
        routes,
        check,
        namedCheck,
        call,
        each,
        fork,
        parallel,
        select,
        bindings,
        start: startName(meta.start, id),
        ...(outcomeNotes ? { outcomeNotes } : {}),
        ...(reused?.inputNotes ? { inputNotes: reused.inputNotes } : {}),
      };
    });
    requireThat(
      new Set(steps.map((s) => s.id)).size === steps.length,
      "Duplicate step ID.",
    );
    for (const s of steps)
      for (const target of Object.values(s.routes)) {
        requireThat(
          target === "end" || steps.some((t) => t.id === target),
          s.id + ": unknown destination #" + target,
        );
      }
    const byId = new Map(
      steps.map((step, index) => [step.id, { step, index }]),
    );
    const starts = startList(header.starts, inputs, byId);
    const { startBy, icon, iconColor, internal } = header;
    const categories = header.categories === undefined
      ? []
      : strings(header.categories, "categories").map((category) => category.trim().normalize("NFC"));
    requireThat(
      new Set(categories.map((category) => category.toLowerCase())).size === categories.length,
      "Duplicate categories.",
    );
    requireThat(internal === undefined || typeof internal === "boolean", "internal must be true or false.");
    requireThat(
      startBy === undefined || (startBy === "inputs" && starts),
      "startBy: inputs requires named starts.",
    );
    const look = appearance(icon, iconColor);
    const from = (first: string) => {
      const reachable = new Set<string>();
      const pending = [first];
      while (pending.length) {
        const current = pending.pop()!;
        if (current === "end" || reachable.has(current)) continue;
        reachable.add(current);
        const { step, index } = byId.get(current)!;
        const targets = Object.values(step.routes);
        pending.push(
          ...(targets.length ? targets : [steps[index + 1]?.id ?? "end"]),
        );
      }
      return reachable;
    };
    const reachable = new Set<string>();
    for (const [name, start] of Object.entries(starts ?? { "": { at: steps[0].id, inputs } })) {
      const path = from(start.at);
      for (const id of path) reachable.add(id);
      if (!starts) continue;
      // A start supplies only its own inputs. Steps it can reach and the
      // workflow outputs must not read any other input.
      const missing = new Set<string>();
      const uses = (value: unknown) => {
        for (const ref of inputRefs(value))
          if (!start.inputs.includes(ref)) missing.add(ref);
      };
      for (const id of path) {
        const step = byId.get(id)!.step;
        uses(step.bindings);
        uses(step.each);
        for (const branch of Object.values(step.fork ?? {})) uses(branch.bindings);
      }
      uses(outputs);
      requireThat(
        !missing.size,
        "Start " + name + " does not supply " + [...missing].join(", ") +
          ", which a step it reaches or an output reads. Add it to the start's inputs.",
      );
    }
    const unreachable = steps.filter((s) => !reachable.has(s.id));
    requireThat(
      !unreachable.length,
      "Unreachable steps: " + unreachable.map((s) => s.id).join(", "),
    );
    this.shared.set(file, shared);
    const model: Omit<Workflow, "revision"> = {
      file,
      title,
      description,
      inputs,
      ...(notes ? { inputNotes: notes } : {}),
      ...(starts ? { starts } : {}),
      ...(startBy === "inputs" ? { startBy } : {}),
      ...look,
      ...(categories.length ? { categories } : {}),
      ...(internal === true ? { internal } : {}),
      outputs,
      steps,
    };
    return { ...model, revision: digest(model) };
  }
}
