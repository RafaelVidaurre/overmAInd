#!/usr/bin/env node
import { Effect, Either, Layer } from "effect";
import {
  appendFileSync,
  closeSync,
  existsSync,
  openSync,
  readSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  acknowledgeEdit,
  acquire,
  assertOwner,
  recordFor,
  release,
  repeat,
} from "./ownership.js";
import { allowedToolUrl, registry, shortText } from "./extensions.js";
import {
  attach,
  prepareFigures,
  preparePublication,
  publicationRef,
  reviewPublications,
  savePublication,
  verifyPublication,
} from "./publications.js";
import { storage } from "./storage-format.js";
import { display } from "./display.js";
import { projectRoot } from "./project.js";
import { Library, workflowDescription } from "./markdown.js";
import { unreachedBindings } from "./reachability.js";
import { answer, askedPublications, changeAnswer, judgements, openDecision, QUESTION_LIMIT, reviewItems } from "./decisions.js";
import { WorkflowCatalog } from "./viewer/catalog.js";
import {
  destination,
  fields,
  Problem,
  requireThat,
  type Json,
} from "./model.js";
import {
  advance,
  history,
  reconcile,
  report,
  start,
  view,
  waitFor,
} from "./run.js";
import { attempt, Checks, localStore, projectChecks, Store } from "./services.js";

const help = `overmAInd · follow a Markdown workflow

  --version                        Print the installed CLI version
  init                             Create the project's workflow directory
  new NAME                         Scaffold a workflow in that directory
  list                             Discover workflows and their purpose
  steps [STEP]                     List or inspect reusable steps
  skills [run|author]               Locate agent skills or read one
  show WORKFLOW                    Read instructions, outcomes and routes
  validate [WORKFLOW]              Check definitions and references
  start WORKFLOW [--name TEXT] [--start NAME] [--input JSON]
                                   Start a local run and get the next instructions
  extensions list                  Inspect enabled result types
  artifacts stage --manifest @FILE [--dry-run]
                                   Validate and stage an immutable visit result
  artifacts link RUN VISIT --publication RECEIPT --relation made|supplied|reviewed
                                   Add a staged result to an exact completed visit
  migrate                          Upgrade this project’s run storage without advancing runs
  runs                             List local runs
  rename RUN NAME                  Set a display name for a new or past run
  status RUN                       Inspect the last recorded state
  resume RUN [--agent NAME]         Acquire one available visit and return instructions
  next RUN                         Alias for resume; --claim KEY reopens held work
  release RUN VISIT --claim KEY --note TEXT
                                   Hand off unfinished work to another agent
  resume RUN --takeover OWNERSHIP --note TEXT
                                   Recover a visit after its previous worker stopped
  viewer                           Open the live viewer; people answer decisions there
  done RUN VISIT --claim KEY [--outcome NAME] [--result JSON]
                                   Record one result and return the next work
  wait RUN VISIT --claim KEY --reason TEXT      Record what an agent step is waiting for
    --publication RECEIPT [--relation made|supplied|reviewed]   Attach to done or wait
    --approval                  Mark a wait as needing a person's decision
    --question TEXT|@FILE       Ask that decision in Markdown; a person answers in the viewer
    --review KIND               Ask for an extension's review of each published item, e.g. jam/catalog
    --review-publication RECEIPT  Review only the named attachments (repeat for more than one)
    --processing                Report that an external job is executing
    --clear                     End the wait and retain this visit and claim
    --action-url URL [--action-label TEXT]   Open a human action from a waiting visit
    --leave-unclaimed                  Complete and leave the next agent visit available
  answer RUN VISIT --outcome NAME [--words TEXT] --relay WHERE
                                   Pass on a person's answer to a decision they gave elsewhere
  answer RUN VISIT --verdicts JSON [--words TEXT] --relay WHERE
                                   Pass on a person's review: {"items":[{"id","verdict","comment"}]}
  answer RUN VISIT --change --outcome NAME [--words TEXT] --relay WHERE
                                   Pass on a person changing their answer before the next step finishes
  history RUN                      Inspect visits, child IDs and routes
  cancel RUN                       End a root run and retain its history
  prune --before YYYY-MM-DD [--apply]
                                   Preview or remove finished run trees

WORKFLOW is a discovery name or a project-relative Markdown path.
Use --project DIR to choose a project and --json for compact JSON.
Use the same OVERMAIND_STATE_DIR as the original run if its creator selected custom state storage.
JSON arguments may also be read from @file or - (stdin).`;

/** Text given inline, from @file, or from - (stdin). */
function text(value: string, name: string, max: number): string {
  const source =
    value === "-" ? readFileSync(0, "utf8") : value.startsWith("@") ? readFileSync(value.slice(1), "utf8") : value;
  requireThat(source.trim(), "Provide the " + name + ".");
  requireThat(source.length <= max, "The " + name + " is longer than " + max + " characters.");
  return source;
}

function json(text: string | undefined, fallback: Json): Json {
  if (text === undefined) return fallback;
  const source =
    text === "-"
      ? readFileSync(0, "utf8")
      : text.startsWith("@")
        ? readFileSync(text.slice(1), "utf8")
        : text;
  try {
    return JSON.parse(source);
  } catch {
    throw new Problem("USAGE", "Expected valid JSON, @file, or -.");
  }
}

// A producer manifest is bounded independently from the artifact bytes it names.
function manifest(text: string): unknown {
  const max = 256 * 1024;
  if (text !== "-" && !text.startsWith("@")) {
    requireThat(
      Buffer.byteLength(text) <= max,
      "Publication manifest exceeds 256 KiB.",
    );
    return JSON.parse(text);
  }
  const input = text === "-" ? 0 : openSync(text.slice(1), "r");
  try {
    const bytes = Buffer.alloc(max + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(input, bytes, offset, bytes.length - offset, null);
      if (!n) break;
      offset += n;
    }
    requireThat(offset <= max, "Publication manifest exceeds 256 KiB.");
    return JSON.parse(bytes.toString("utf8", 0, offset));
  } finally {
    if (text !== "-") closeSync(input);
  }
}

const spec: Record<string, { min: number; max: number; flags?: string[] }> = {
  init: { min: 0, max: 0 },
  new: { min: 1, max: 1 },
  list: { min: 0, max: 0 },
  steps: { min: 0, max: 1 },
  skills: { min: 0, max: 1 },
  show: { min: 1, max: 1 },
  validate: { min: 0, max: 1 },
  start: { min: 1, max: 1, flags: ["input", "agent", "start", "name"] },
  extensions: { min: 1, max: 1 },
  artifacts: { min: 1, max: 3, flags: ["manifest", "dry-run", "publication", "relation"] },
  runs: { min: 0, max: 0 },
  rename: { min: 2, max: 2 },
  migrate: { min: 0, max: 0 },
  status: { min: 1, max: 1 },
  next: { min: 1, max: 1, flags: ["agent", "visit", "claim"] },
  resume: {
    min: 1,
    max: 1,
    flags: ["agent", "visit", "claim", "takeover", "note"],
  },
  release: { min: 2, max: 2, flags: ["claim", "note"] },
  wait: {
    min: 2,
    max: 2,
    flags: [
      "reason",
      "approval",
      "processing",
      "clear",
      "claim",
      "publication",
      "relation",
      "action-url",
      "action-label",
      "question",
      "review",
      "review-publication",
    ],
  },
  answer: { min: 2, max: 2, flags: ["outcome", "verdicts", "words", "relay", "asked", "change"] },
  done: {
    min: 2,
    max: 2,
    flags: [
      "outcome",
      "result",
      "claim",
      "publication",
      "relation",
      "leave-unclaimed",
    ],
  },
  history: { min: 1, max: 1 },
  cancel: { min: 1, max: 1 },
  prune: { min: 0, max: 0, flags: ["before", "apply"] },
};

const OPTIONS = {
  project: { type: "string" },
  json: { type: "boolean" },
  version: { type: "boolean", short: "v" },
  help: { type: "boolean", short: "h" },
  input: { type: "string" },
  start: { type: "string" },
  name: { type: "string" },
  agent: { type: "string" },
  visit: { type: "string" },
  claim: { type: "string" },
  takeover: { type: "string" },
  note: { type: "string" },
  manifest: { type: "string" },
  "dry-run": { type: "boolean" },
  approval: { type: "boolean" },
  processing: { type: "boolean" },
  clear: { type: "boolean" },
  "leave-unclaimed": { type: "boolean" },
  "action-url": { type: "string" },
  "action-label": { type: "string" },
  publication: { type: "string" },
  relation: { type: "string" },
  reason: { type: "string" },
  question: { type: "string" },
  review: { type: "string" },
  "review-publication": { type: "string", multiple: true },
  verdicts: { type: "string" },
  change: { type: "boolean" },
  words: { type: "string" },
  relay: { type: "string" },
  asked: { type: "string" },
  outcome: { type: "string" },
  result: { type: "string" },
  before: { type: "string" },
  apply: { type: "boolean" },
} as const;

/**
 * A value may start with "-": a claim key from another tool, or a note. The
 * parser would read `--claim -x` as a missing value, so join such a pair into
 * `--claim=-x` unless the next word is itself one of our options.
 */
function joinDashValues(argv: string[]): string[] {
  const flags = new Set<string>();
  for (const [name, o] of Object.entries(OPTIONS)) {
    flags.add("--" + name);
    if ("short" in o) flags.add("-" + o.short);
  }
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      out.push(...argv.slice(i));
      break;
    }
    const name = arg.startsWith("--") && !arg.includes("=") ? arg.slice(2) : null;
    const next = argv[i + 1];
    if (name && OPTIONS[name as keyof typeof OPTIONS]?.type === "string" && next?.startsWith("-") && next !== "-" && !flags.has(next)) {
      out.push(arg + "=" + next);
      i++;
    } else out.push(arg);
  }
  return out;
}

function main() {
  const {
    values,
    positionals: [cmd, ...args],
  } = parseArgs({
    args: joinDashValues(process.argv.slice(2)),
    allowPositionals: true,
    options: OPTIONS,
  });
  if (values.version && !cmd) {
    const { version } = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    );
    console.log(values.json ? JSON.stringify({ version }) : version);
    return;
  }
  if (!cmd || cmd === "help" || values.help) {
    console.log(help);
    return;
  }
  const usage = Object.hasOwn(spec, cmd) && spec[cmd];
  requireThat(
    usage && args.length >= usage.min && args.length <= usage.max,
    "Invalid command or arguments. See overmaind --help.",
  );
  for (const flag of Object.keys(values))
    requireThat(
      ["project", "json", ...(usage.flags ?? [])].includes(flag),
      "Unexpected flag --" + flag,
    );
  if (values.takeover)
    requireThat(
      values.note?.trim() && !values.claim && !values.visit,
      "Use --takeover OWNERSHIP with --note and without --claim or --visit.",
    );
  if (cmd === "resume" && values.note)
    requireThat(values.takeover, "Use --note with --takeover.");
  if (cmd === "skills") {
    const names = ["run", "author"];
    const available = names.map((name) => ({
      name,
      path: fileURLToPath(
        new URL("../skills/overmaind-" + name + "/SKILL.md", import.meta.url),
      ),
    }));
    const choice = args[0] && available.find((skill) => skill.name === args[0]);
    requireThat(!args[0] || choice, "Choose run or author.");
    if (choice) {
      const markdown = readFileSync(choice.path, "utf8");
      console.log(
        values.json ? JSON.stringify({ ...choice, markdown }) : markdown,
      );
    } else
      console.log(JSON.stringify(available, null, values.json ? undefined : 2));
    return;
  }
  const root = projectRoot(values.project);
  if (cmd === "extensions") {
    requireThat(args[0] === "list", "Use extensions list.");
    const { extensions, types, diagnostics } = registry(root);
    console.log(
      JSON.stringify(
        { extensions, types: Object.fromEntries(types), diagnostics },
        null,
        values.json ? undefined : 2,
      ),
    );
    return;
  }
  if (cmd === "artifacts") {
    if (args[0] === "link")
      requireThat(args.length === 3 && values.publication && values.relation && !values.manifest && !values["dry-run"],
        "Use artifacts link RUN VISIT --publication RECEIPT --relation made|supplied|reviewed.");
    else
      requireThat(args[0] === "stage" && args.length === 1 && values.manifest && !values.publication && !values.relation,
        "Use artifacts stage --manifest @FILE [--dry-run].");
  }
  const nameArg = cmd === "rename" ? args[1] : values.name;
  const runName = nameArg === undefined ? undefined : shortText(nameArg, "run name").trim();
  const reference = publicationRef(values.publication, values.relation);
  requireThat(!(values.processing && (values.approval || values["action-url"])),
    "--processing cannot be combined with --approval or a human action URL.");
  requireThat((values.question === undefined && values.review === undefined) || !(values.processing || values["action-url"]),
    "--question and --review are answered in the viewer; a wait with --action-url is answered in its tool.");
  const question = values.question === undefined ? undefined : text(values.question, "question", QUESTION_LIMIT);
  requireThat(cmd !== "answer" || Boolean(values.outcome) !== Boolean(values.verdicts), "Supply --outcome with the person's answer, or --verdicts for a review.");
  requireThat(!values.change || (cmd === "answer" && values.outcome), "--change takes the person's new --outcome.");
  const reviewKind = values.review === undefined ? undefined : registry(root).reviews.get(values.review);
  requireThat(values.review === undefined || reviewKind, "No enabled extension offers the review kind " + values.review + ". See overmaind extensions list.");
  requireThat(!values["review-publication"] || reviewKind, "--review-publication requires --review KIND.");
  requireThat(!values.clear || !(values.reason !== undefined || values.processing || values.approval || values.question !== undefined || reviewKind || values["action-url"] || reference),
    "Use wait --clear alone with the visit and claim.");
  const actionUrl = values["action-url"];
  const actionLabel = values["action-label"];
  requireThat(
    actionLabel === undefined || actionUrl !== undefined,
    "Supply --action-url with --action-label.",
  );
  const action =
    actionUrl === undefined
      ? undefined
      : {
          label: shortText(actionLabel ?? "Open review", "action label", 80),
          url: allowedToolUrl(root, actionUrl),
        };
  requireThat(
    !action || action.url,
    "Action link must use a configured tool origin.",
  );
  const lib = new Library(root);
  const fileFor = (arg: string) =>
    arg.endsWith(".md")
      ? lib.path("", arg)
      : lib.path(".overmaind/workflows", arg + ".md");
  const dir = join(root, ".overmaind", "workflows");

  const definitions = () => {
    switch (cmd) {
      case "init":
        mkdirSync(dir, { recursive: true });
        {
          const ignore = join(root, ".overmaind", ".gitignore");
          const contents = existsSync(ignore)
            ? readFileSync(ignore, "utf8")
            : "";
          if (!contents.split(/\r?\n/).includes("/extensions.local.json"))
            appendFileSync(
              ignore,
              (contents && !contents.endsWith("\n") ? "\n" : "") +
                "/extensions.local.json\n",
            );
        }
        return { directory: relative(root, dir), next: "overmaind new NAME" };
      case "new": {
        const name = args[0];
        requireThat(
          /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name),
          "Choose a lowercase, hyphenated workflow name.",
        );
        mkdirSync(dir, { recursive: true });
        const path = fileFor(name);
        writeFileSync(
          join(root, path),
          "# " +
            name.split("-").join(" ") +
            "\n\nDescribe when to use this workflow.\n\n## Begin\n\nDescribe the work to perform.\n",
          { flag: "wx" },
        );
        return {
          file: path,
          next: "Edit the Markdown, then run overmaind validate " + name,
        };
      }
      case "list":
        return lib.files().map((file) => {
          const name = relative(dir, resolve(root, file)).slice(0, -3);
          try {
            const f = lib.load(file);
            return {
              name,
              file,
              title: f.title,
              description: workflowDescription(f.description),
              categories: f.categories,
              internal: f.internal,
              inputs: f.inputs.map((input) => ({
                name: input,
                ...(f.inputNotes?.[input] ? { description: f.inputNotes[input] } : {}),
              })),
              ...(f.starts
                ? {
                    ...(f.startBy ? { startBy: f.startBy } : {}),
                    starts: Object.entries(f.starts).map(([start, s]) => ({
                      name: start,
                      ...s,
                    })),
                  }
                : {}),
            };
          } catch (e) {
            return {
              name,
              file,
              error: e instanceof Error ? e.message : String(e),
            };
          }
        });
      case "show": {
        const path = fileFor(args[0]);
        const flow = lib.graph(path)[path];
        return {
          ...flow,
          steps: flow.steps.map((step) => ({
            ...step,
            routes: Object.fromEntries(
              step.outcomes.map((outcome) => [
                outcome,
                destination(flow, step, outcome),
              ]),
            ),
          })),
        };
      }
      case "steps": {
        const catalog = new WorkflowCatalog(root);
        const definitions = catalog.stepDefinitions();
        const toEntry = (step: (typeof definitions)[number]) => ({
          file: step.file,
          name: step.name,
          title: step.title,
          description: step.summary || null,
          kind: step.kind,
          inputs: step.inputs,
          outcomes: step.outcomes,
          ...(step.problem && { error: step.problem }),
        });
        if (!args[0])
          return definitions.map((step) => ({
            ...toEntry(step),
            uses: step.uses.map(({ file, title, step, stepTitle }) => ({ file, title, step, stepTitle })),
          }));
        const name = args[0];
        const step = definitions.find((definition) => definition.name === name || definition.file === name);
        if (!step) throw new Problem("NOT_FOUND", "Unknown reusable step: " + name);
        return {
          ...toEntry(step),
          instructions: step.problem ? null : lib.loadStep(step.file).instructions,
          check: step.check,
          uses: step.uses,
        };
      }
      case "validate": {
        const files = args[0] ? [fileFor(args[0])] : lib.files();
        // A binding that reads a step's result before that step can have run
        // only fails at run time, on the route that skips it. Catch it here
        // rather than when loading, so runs already under way keep working.
        const unreached: string[] = [];
        for (const file of files)
          for (const problem of unreachedBindings(lib.graph(file)[file]))
            unreached.push(file + ": " + problem);
        if (unreached.length)
          throw new Problem("INVALID", [...new Set(unreached)].join("\n"), { bindings: [...new Set(unreached)] });
        const steps = args[0] ? undefined : lib.stepFiles();
        for (const file of steps ?? []) lib.loadStep(file);
        return { valid: true, workflows: files, ...(steps && { steps }) };
      }
    }
  };

  if (cmd === "artifacts" && values["dry-run"]) {
    return preparePublication(root, manifest(values.manifest!)).then((p) => {
      console.log(
        JSON.stringify({
          valid: true,
          type: p.body.type,
          predictedReceipt: p.receipt,
          artifactCount: p.body.artifacts.length,
        }),
      );
    });
  }

  const inspection =
    cmd === "runs" ||
    cmd === "history" ||
    cmd === "status" ||
    (cmd === "prune" && !values.apply);
  const operations = Effect.gen(function* () {
    const db = yield* Store;
    if (cmd === "artifacts") {
      if (args[0] === "link") {
        return yield* db.transaction(attempt(() => {
          const [, runId, visitId] = args;
          const session = db.get(runId);
          const visit = session.runs[runId].visits.find((v) => v.id === visitId);
          requireThat(visit?.ended, "Choose an exact, completed visit of this run.");
          verifyPublication(db.db, reference);
          const linked = attach(visit, reference);
          if (linked) db.save(session);
          return { run: runId, visit: visitId, publication: reference, linked };
        }));
      }
      const prepared = yield* Effect.tryPromise({
        try: () => preparePublication(root, manifest(values.manifest!)),
        catch: (e) =>
          e instanceof Problem ? e : new Problem("INVALID", String(e)),
      });
      return yield* db.transaction(
        attempt(() => savePublication(db.db, prepared)),
      );
    }
    if (cmd === "migrate")
      return yield* db.transaction(
        Effect.succeed({ storageFormat: storage.version }),
      );
    if (cmd === "runs")
      return yield* attempt(() => db.inspect(() => db.list()) ?? []);
    if (cmd === "history" || cmd === "status") {
      const session = yield* attempt(() => db.inspect(() => db.get(args[0])));
      if (!session)
        return yield* Effect.fail(
          new Problem("NOT_FOUND", "Unknown run in this project: " + args[0]),
        );
      if (cmd === "history")
        return yield* attempt(() => history(session, args[0]));
      return view(session, args[0]);
    }
    if (cmd === "prune") {
      const before = yield* attempt(() => {
        const value = values.before ?? "";
        requireThat(
          value &&
            /^\d{4}-\d{2}-\d{2}$/.test(value) &&
            new Date(value).toISOString().slice(0, 10) === value,
          "Supply --before YYYY-MM-DD (UTC).",
        );
        return value;
      });
      if (values.apply)
        return yield* db.transaction(attempt(() => db.prune(before, true)));
      return yield* attempt(
        () =>
          db.inspect(() => db.prune(before, false)) ?? {
            before,
            applied: false,
            runs: [],
          },
      );
    }
    // Images a question shows are read and checked before the write begins.
    const shown =
      cmd === "wait" && question !== undefined
        ? yield* Effect.tryPromise({
            try: () =>
              prepareFigures(
                root,
                question,
                values.question!.startsWith("@") ? dirname(resolve(values.question!.slice(1))) : process.cwd(),
              ),
            catch: (e) => (e instanceof Problem ? e : new Problem("INVALID", String(e))),
          })
        : undefined;
    return yield* db.transaction(
      Effect.gen(function* () {
        if (cmd === "start") {
          const session = yield* attempt(() => {
            const inputs = json(values.input, {});
            requireThat(fields(inputs), "--input must be a JSON object.");
            const file = fileFor(args[0]);
            return start(lib.graph(file), file, inputs, values.start, runName);
          });
          yield* advance(session);
          const work = yield* attempt(() => acquire(session, values));
          yield* attempt(() => db.save(session));
          return work;
        }
        const session = yield* attempt(() => db.get(args[0]));
        if (cmd === "rename") {
          const run = session.runs[args[0]];
          if (run.name !== runName) {
            run.name = runName;
            yield* attempt(() => db.save(session));
          }
          return { run: run.id, name: run.name, workflow: run.file };
        }
        yield* attempt(() =>
          requireThat(
            args[0] === session.id,
            "Advance or cancel using the root run ID: " + session.id,
          ),
        );
        if (cmd === "cancel") {
          if (!session.finished) {
            session.cancelled = true;
            session.finished = new Date().toISOString();
            yield* attempt(() => db.save(session));
          }
          return view(session);
        }
        if (!session.finished)
          yield* attempt(() =>
            reconcile(session, lib.graph(session.runs[session.id].file)),
          );
        const acknowledged = yield* attempt(() =>
          acknowledgeEdit(session, values, args[1]),
        );
        if (
          acknowledged &&
          (cmd === "wait" || cmd === "done" || cmd === "release")
        ) {
          yield* attempt(() => db.save(session));
          if (cmd === "release") return view(session);
          return {
            error: "STALE_VISIT",
            message:
              "The workflow edit replaced this assignment. Read the new instructions with resume.",
            current: view(session),
          };
        }
        let result;
        if (cmd === "release") {
          result = yield* attempt(() =>
            release(session, args[1], values.claim, values.note ?? ""),
          );
        } else if (cmd === "wait" || cmd === "done") {
          const submitted = yield* Effect.either(
            attempt(() => {
              const prior = recordFor(session, args[1]);
              assertOwner(prior, values.claim);
              const key = values.claim;
              verifyPublication(db.db, reference);
              const run = Object.values(session.runs).find((r) =>
                r.visits.includes(prior),
              )!;
              const published = () =>
                reference && {
                  receipt: reference.receipt,
                  attachmentCount: new Set(
                    prior.publications?.map((p) => p.receipt),
                  ).size,
                  route:
                    "#/run/" +
                    run.id +
                    "/visit/" +
                    (run.visits.indexOf(prior) + 1),
                };
              if (cmd === "wait") {
                const review = reviewKind && {
                  kind: values.review!,
                  publications: reviewPublications(
                    [...(prior.publications ?? []), ...(reference ? [reference] : [])],
                    values["review-publication"],
                  ),
                };
                // Agents relaying a review elsewhere need each item's id.
                const items = review && reviewKind
                  ? reviewItems(db.db, review.publications, reviewKind.items).map(
                      ({ id, label, title, record, slot, views }) =>
                        reviewKind.items === "publications" ? { id, label, title, record, slot: null, views: views.map((v) => v.label) } : { id, label, title, record, slot },
                    )
                  : [];
                requireThat(
                  !reviewKind || items.length,
                  "Publish the items to review on this visit with --publication first.",
                );
                if (shown?.prepared) savePublication(db.db, shown.prepared);
                waitFor(
                  session,
                  prior.id,
                  values.clear ? null : values.reason ?? "",
                  action && { url: action.url!, label: action.label },
                  values.processing ? "processing" : values.approval || question || reviewKind ? "approval" : undefined,
                  shown?.markdown ?? question,
                  review,
                );
                if (shown?.prepared) attach(prior, { receipt: shown.prepared.receipt, relation: "shown" });
                attach(prior, reference);
                return {
                  response: acquire(session, { claim: key }),
                  publication: published(),
                  review: reviewKind ? { kind: values.review!, items } : undefined,
                };
              }
              const fresh = report(
                session,
                prior.id,
                values.outcome,
                json(values.result, {}),
              );
              if (!fresh) {
                requireThat(
                  reference?.receipt === prior.completionPublication?.receipt &&
                    reference?.relation ===
                      prior.completionPublication?.relation &&
                    Boolean(values["leave-unclaimed"]) ===
                      Boolean(prior.leftUnclaimed),
                  "Completion retry differs from the original publication or handoff.",
                );
                return {
                  response: repeat(session, prior, key),
                  publication: published(),
                };
              }
              attach(prior, reference);
              if (reference) prior.completionPublication = reference;
              if (values["leave-unclaimed"]) prior.leftUnclaimed = true;
              return {
                previous: { visit: prior, key },
                publication: published(),
              };
            }),
          );
          if (Either.isLeft(submitted))
            result = {
              error: submitted.left.code,
              message: submitted.left.message,
              current: view(session),
            };
          else if (submitted.right.previous) {
            yield* advance(session);
            result = yield* attempt(() =>
              values["leave-unclaimed"]
                ? view(session)
                : acquire(session, {}, submitted.right.previous),
            );
          } else result = submitted.right.response;
          if (Either.isRight(submitted) && submitted.right.publication)
            result = { ...result, publication: submitted.right.publication };
          if (Either.isRight(submitted) && submitted.right.review)
            result = { ...result, review: submitted.right.review };
        } else if (cmd === "answer") {
          // The viewer marks the answers people give in it; any other caller
          // passes on an answer given elsewhere and says where.
          const via = process.env.OVERMAIND_ANSWERED_IN === "viewer" ? "viewer" : "relay";
          const common = { words: values.words, via, relay: values.relay, asked: values.asked } as const;
          const prior = yield* attempt(() => recordFor(session, args[1]));
          const asking = openDecision(prior);
          let fresh: boolean;
          if (values.verdicts !== undefined) {
            // A review's outcome comes from the extension that offers it: it
            // records the verdicts in its own tool and names the outcome.
            const kindId = asking?.review ?? prior.answer?.review?.kind;
            const kind = kindId ? registry(root).reviews.get(kindId) : undefined;
            const { listed, items } = yield* attempt(() => {
              requireThat(kindId, "This step asks for one answer; use --outcome.");
              requireThat(kind, "The extension that offers " + kindId + " is not enabled here.");
              const listed = reviewItems(db.db, askedPublications(prior), kind.items);
              return { listed, items: judgements(listed, kind, json(values.verdicts, null)) };
            });
            const review = { kind: kindId!, items };
            if (asking && (!values.asked || values.asked === asking.since)) {
              const run = Object.values(session.runs).find((r) => r.visits.includes(prior))!;
              const step = session.definitions[run.file].steps.find((x) => x.id === prior.step)!;
              const decided = yield* (yield* Checks).execute(
                kind!.decide,
                {
                  run: run.id,
                  visit: prior.id,
                  step: prior.step,
                  kind: kindId!,
                  asked: asking.since,
                  outcomes: step.outcomes,
                  words: values.words?.trim() || null,
                  // Where the person gave this answer, so the tool can record who decided.
                  answeredIn: via,
                  relay: via === "relay" ? values.relay ?? null : null,
                  // An item that is a whole publication names no one slot; its views list every file judged with it.
                  items: listed.map((item, i) => ({
                    id: item.id, record: item.record, type: item.type, title: item.title,
                    slot: kind!.items === "publications" ? null : item.slot, role: kind!.items === "publications" ? null : item.role, label: item.label,
                    ...(kind!.items === "publications" && { views: item.views.map(({ slot, role, label }) => ({ slot, role, label })) }),
                    verdict: items[i].verdict, comment: items[i].comment ?? null,
                  })),
                },
                step.outcomes,
                { run: run.id, visit: prior.id },
              );
              fresh = yield* attempt(() => answer(session, args[1], { ...common, outcome: decided.outcome, result: decided.result, review }));
            } else fresh = yield* attempt(() => answer(session, args[1], { ...common, outcome: "", review }));
          } else
            fresh = yield* attempt(() =>
              values.change
                ? changeAnswer(session, args[1], { ...common, outcome: values.outcome! })
                : answer(session, args[1], { ...common, outcome: values.outcome! }),
            );
          if (fresh) yield* advance(session);
          result = { answered: fresh, ...view(session) };
        } else {
          if (!session.finished) yield* advance(session);
          result = yield* attempt(() =>
            acquire(session, acknowledged ? { agent: values.agent } : values),
          );
        }
        yield* attempt(() => db.save(session));
        return result;
      }),
    );
  });

  const program: Effect.Effect<unknown, Problem> = [
    "init",
    "new",
    "list",
    "steps",
    "show",
    "validate",
  ].includes(cmd)
    ? attempt(definitions)
    : operations.pipe(
        Effect.provide(
          Layer.merge(localStore(root, inspection), projectChecks(root)),
        ),
      );
  return Effect.runPromise(Effect.either(program)).then((result) => {
    if (Either.isLeft(result)) throw result.left;
    const output = result.right;
    if (output && typeof output === "object" && "error" in output)
      process.exitCode = 1;
    console.log(values.json ? JSON.stringify(output) : display(cmd, output));
  });
}

try {
  await main();
} catch (e) {
  process.exitCode = 1;
  console.error(
    JSON.stringify({
      error: e instanceof Problem ? e.code : "ERROR",
      message: e instanceof Error ? e.message : String(e),
    }),
  );
}
