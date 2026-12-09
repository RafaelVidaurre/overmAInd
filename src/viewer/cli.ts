import { projectRoot } from "../project.js";
import { parseArgs } from "node:util";
import { stateDatabase } from "../services.js";
import { isLoopback, startViewer } from "./server.js";

const help = `overmaind viewer · watch this project's runs in a browser

  overmaind viewer [--port N] [--host ADDRESS] [--allow-host NAME]

Serves a read-only, live view of the current project: its workflow
definitions with steps, instructions, routes and loops, and its runs with
current and previous visits and nested or parallel child runs. Runs
started in the repository's other git worktrees are listed too, tagged with
their branch. It never changes run state or workflow files, and browsing
workflows needs no run.

  --project DIR       Choose the project (default: nearest .overmaind or .git)
  --port N            Port to listen on (default 4317, 0 picks a free port)
  --host ADDRESS      Interface to bind (default 127.0.0.1, loopback only)
  --allow-host NAME   Also accept requests addressed to NAME (repeatable),
                      for example a reverse proxy's hostname
  --json              Print the address as JSON

The viewer has no sign-in. Binding a non-loopback address exposes run
progress and workflow instructions to anyone who can reach it.`;

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      project: { type: "string" },
      port: { type: "string" },
      host: { type: "string" },
      "allow-host": { type: "string", multiple: true },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const rest = positionals.filter((p, i) => !(i === 0 && p === "viewer"));
  if (values.help || rest[0] === "help") {
    console.log(help);
    return;
  }
  if (rest.length)
    throw new Error("Unexpected argument " + rest[0] + ". See overmaind viewer --help.");
  const port = values.port === undefined ? 4317 : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("--port must be an integer from 0 to 65535.");
  const host = values.host ?? "127.0.0.1";
  const project = projectRoot(values.project);
  const viewer = startViewer({
    project,
    databaseFor: stateDatabase,
    host,
    port,
    allowHosts: values["allow-host"],
  });
  const { url } = await viewer.listening;
  if (values.json) console.log(JSON.stringify({ url, project }));
  else {
    console.log("overmaind viewer · " + url);
    console.log("Project " + project);
    if (!isLoopback(host))
      console.log(
        "Warning: listening on " + host + " without sign-in. Anyone who can reach it sees run progress and workflow instructions.",
      );
    console.log("Read-only, except answering decisions. Press Ctrl+C to stop.");
  }
  const stop = () => {
    void viewer.close().then(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

try {
  await main();
} catch (e) {
  process.exitCode = 1;
  console.error(
    JSON.stringify({
      error: "VIEWER",
      message: e instanceof Error ? e.message : String(e),
    }),
  );
}
