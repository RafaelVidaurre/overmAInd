#!/usr/bin/env node
import { Effect, Either, Layer } from "effect";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  acknowledgeEdit,
  acquire,
  assertOwner,
  recordFor,
  release,
  repeat,
} from "./ownership.js";
import { storage } from "./storage-format.js";
import { display } from "./display.js";
import { projectRoot } from "./project.js";
import { Library } from "./markdown.js";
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
import { attempt, localStore, projectChecks, Store } from "./services.js";

const help = `overmAInd · follow a Markdown workflow

  --version                        Print the installed CLI version
  init                             Create the project's workflow directory
  new NAME                         Scaffold a workflow in that directory
  list                             Discover workflows and their purpose
  skills [run|author]               Locate agent skills or read one
  show WORKFLOW                    Read instructions, outcomes and routes
  validate [WORKFLOW]              Check definitions and references
  start WORKFLOW [--start NAME] [--input JSON]
                                   Start a local run and get the next instructions
  migrate                          Upgrade this project’s run storage without advancing runs
  runs                             List local runs
  status RUN                       Inspect the last recorded state
  resume RUN [--agent NAME]         Acquire one available visit and return instructions
  next RUN                         Alias for resume; --claim KEY reopens held work
  release RUN VISIT --claim KEY --note TEXT
                                   Hand off unfinished work to another agent
  resume RUN --takeover OWNERSHIP --note TEXT
                                   Recover a visit after its previous worker stopped
  viewer                           Open the live read-only workflow viewer
  done RUN VISIT --claim KEY [--outcome NAME] [--result JSON]
                                   Record one result and return the next work
  wait RUN VISIT --claim KEY --reason TEXT      Record what an agent step is waiting for
  history RUN                      Inspect visits, child IDs and routes
  cancel RUN                       End a root run and retain its history
  prune --before YYYY-MM-DD [--apply]
                                   Preview or remove finished run trees

WORKFLOW is a discovery name or a project-relative Markdown path.
Use --project DIR to choose a project and --json for compact JSON.
Use the same OVERMAIND_STATE_DIR as the original run if its creator selected custom state storage.
JSON arguments may also be read from @file or - (stdin).`;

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

const spec: Record<string, { min: number; max: number; flags?: string[] }> = {
  init: { min: 0, max: 0 },
  new: { min: 1, max: 1 },
  list: { min: 0, max: 0 },
  skills: { min: 0, max: 1 },
  show: { min: 1, max: 1 },
  validate: { min: 0, max: 1 },
  start: { min: 1, max: 1, flags: ["input", "agent", "start"] },
  runs: { min: 0, max: 0 },
  migrate: { min: 0, max: 0 },
  status: { min: 1, max: 1 },
  next: { min: 1, max: 1, flags: ["agent", "visit", "claim"] },
  resume: {
    min: 1,
    max: 1,
    flags: ["agent", "visit", "claim", "takeover", "note"],
  },
  release: { min: 2, max: 2, flags: ["claim", "note"] },
  wait: { min: 2, max: 2, flags: ["reason", "claim"] },
  done: { min: 2, max: 2, flags: ["outcome", "result", "claim"] },
  history: { min: 1, max: 1 },
  cancel: { min: 1, max: 1 },
  prune: { min: 0, max: 0, flags: ["before", "apply"] },
};

function main() {
  const {
    values,
    positionals: [cmd, ...args],
  } = parseArgs({
    allowPositionals: true,
    options: {
      project: { type: "string" },
      json: { type: "boolean" },
      version: { type: "boolean", short: "v" },
      help: { type: "boolean", short: "h" },
      input: { type: "string" },
      start: { type: "string" },
      agent: { type: "string" },
      visit: { type: "string" },
      claim: { type: "string" },
      takeover: { type: "string" },
      note: { type: "string" },
      reason: { type: "string" },
      outcome: { type: "string" },
      result: { type: "string" },
      before: { type: "string" },
      apply: { type: "boolean" },
    },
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
              description: f.description,
              inputs: f.inputs.map((input) => ({
                name: input,
                ...(f.inputNotes?.[input] ? { description: f.inputNotes[input] } : {}),
              })),
              ...(f.starts
                ? {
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
      case "validate": {
        const files = args[0] ? [fileFor(args[0])] : lib.files();
        for (const file of files) lib.graph(file);
        return { valid: true, workflows: files };
      }
    }
  };

  const inspection =
    cmd === "runs" ||
    cmd === "history" ||
    cmd === "status" ||
    (cmd === "prune" && !values.apply);
  const operations = Effect.gen(function* () {
    const db = yield* Store;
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
    return yield* db.transaction(
      Effect.gen(function* () {
        if (cmd === "start") {
          const session = yield* attempt(() => {
            const inputs = json(values.input, {});
            requireThat(fields(inputs), "--input must be a JSON object.");
            const file = fileFor(args[0]);
            return start(lib.graph(file), file, inputs, values.start);
          });
          yield* advance(session);
          const work = yield* attempt(() => acquire(session, values));
          yield* attempt(() => db.save(session));
          return work;
        }
        const session = yield* attempt(() => db.get(args[0]));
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
              if (cmd === "wait") {
                waitFor(session, prior.id, values.reason ?? "");
                return { response: acquire(session, { claim: key }) };
              }
              const fresh = report(
                session,
                prior.id,
                values.outcome,
                json(values.result, {}),
              );
              return fresh
                ? { previous: { visit: prior, key } }
                : { response: repeat(session, prior, key) };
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
              acquire(session, {}, submitted.right.previous),
            );
          } else result = submitted.right.response;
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
