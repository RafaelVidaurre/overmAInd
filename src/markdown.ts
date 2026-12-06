import { readFileSync, readdirSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { toString } from "mdast-util-to-string";
import type { RootContent, Table } from "mdast";
import { parseDocument } from "yaml";
import {
  digest,
  fields,
  Problem,
  requireThat,
  type Fields,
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
  const text = (nodes: RootContent[]) =>
    nodes
      .map((n) =>
        source.slice(n.position!.start.offset, n.position!.end.offset),
      )
      .join("\n\n");
  return { nodes: nodes.slice(1), title, text };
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
];
const sharedKeys = ["outcomes", "check"];

export class Library {
  private cache = new Map<string, Workflow>();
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
    const dir = resolve(this.root, ".overmaind/workflows");
    try {
      return readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith(".md"))
        .map((e) => this.path("", resolve(e.parentPath, e.name)))
        .sort();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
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
        const calls = step.fork
          ? Object.values(step.fork)
          : step.call
            ? [{ call: step.call, bindings: step.bindings }]
            : [];
        for (const binding of calls) {
          const child = binding.call;
          visit(child, [...stack, path]);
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
          requireThat(
            JSON.stringify(supplied) ===
              JSON.stringify([...flows[child].inputs].sort()),
            path +
              "#" +
              step.id +
              ": bind exactly the inputs declared by " +
              child,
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
    const header = config(intro, ["inputs", "outputs"]);
    const inputs = names(header.inputs ?? [], "inputs");
    const outputs = object(header.outputs ?? {}, "outputs");
    const description = text(intro.filter((n) => !configBlock(n)));
    const shared = new Map<string, string>();
    const steps = heads.map((offset, index): Step => {
      const title = toString(nodes[offset]);
      const body = nodes.slice(offset + 1, heads[index + 1]);
      let meta = config(body, stepKeys);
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
      if (meta.use !== undefined) {
        requireThat(
          !instructions &&
            !["check", "outcomes", "call"].some((k) => k in meta),
          id +
            ": shared instructions and outcomes belong in the referenced file.",
        );
        const path = this.path(dirname(file), meta.use);
        const source = doc(readFileSync(resolve(this.root, path), "utf8"));
        requireThat(
          !source.nodes.some(routeTable),
          path + ": route shared outcomes in the calling workflow.",
        );
        const base = config(source.nodes, sharedKeys);
        meta = { ...meta, ...base };
        instructions = source.text(source.nodes.filter((n) => !configBlock(n)));
        shared.set(id, path);
      }
      const check =
        meta.check === undefined ? undefined : strings(meta.check, "check");
      requireThat(!check || check.length > 0, "Empty check command");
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
                  ["call", "with"].includes(key),
                ),
              id + ": each fork branch needs a call and optional with.",
            );
            return [
              name,
              {
                call: this.path(dirname(file), value.call),
                bindings: object(value.with ?? {}, "with"),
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
        each === undefined ||
          (call && typeof each === "string" && each.startsWith("$")),
        "each needs a workflow call and a list expression.",
      );
      requireThat(
        select === undefined ||
          (call && !each && typeof select === "string" && select.length > 0),
        "select needs a single call and an output name.",
      );
      const routeNames = Object.keys(routes);
      const namedCheck =
        check && meta.outcomes !== undefined ? true : undefined;
      const outcomes =
        check && !namedCheck
          ? ["pass", "fail"]
          : names(
              meta.outcomes ??
                (routeNames.length && !meta.use ? routeNames : ["done"]),
              "outcomes",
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
        bindings:
          meta.with === undefined ? undefined : object(meta.with, "with"),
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
    const reachable = new Set<string>();
    const pending = [steps[0].id];
    const byId = new Map(
      steps.map((step, index) => [step.id, { step, index }]),
    );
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
    const unreachable = steps.filter((s) => !reachable.has(s.id));
    requireThat(
      !unreachable.length,
      "Unreachable steps: " + unreachable.map((s) => s.id).join(", "),
    );
    this.shared.set(file, shared);
    const model = { file, title, description, inputs, outputs, steps };
    return { ...model, revision: digest(model) };
  }
}
