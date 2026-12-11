# overmAInd

overmAInd is a local CLI for following workflows written in Markdown. An agent in an existing session asks for work, reads a step, performs it, and submits its result. The CLI remembers the run, follows the author’s routes, and returns the next instructions. A human can use the same commands.

## Install for your agent

With Node.js 24+ and npm installed, run the skills installer from the project where the agent works. Install the current release:

```sh
npx skills add RafaelVidaurre/overmAInd@v0.22.0
```

Select `overmaind-author`, `overmaind-run`, or both, and choose your agent. Then ask **“Use overmaind-author to create a draft workflow”** or **“Use overmaind-run to follow the draft workflow.”** Each skill includes the built CLI. The first invocation can fetch runtime dependencies into npm's cache. Workflows and run state belong to the project where the agent runs the command.

You can also give the installer a direct HTTPS URL to the `overmaind-skills-0.22.0.tgz` release archive. For a downloaded file, extract it, then run `npx skills add <extracted-directory>/package/skills` from your project. The [skills CLI installation reference](https://github.com/vercel-labs/skills/blob/main/docs/commands.md#skills-add) covers project and global installation.

### Standalone terminal command

To put `overmaind` on your shell's PATH, install the prebuilt CLI from GitHub:

```sh
npm install --global https://github.com/RafaelVidaurre/overmaind/releases/download/v0.22.0/overmaind-0.22.0.tgz
overmaind --version
```


## Updating

Choose a tag from the [release notes](https://github.com/RafaelVidaurre/overmAInd/releases). Run the tagged `npx skills add` command again in the same project and select the skills you use. Commit the updated `skills-lock.json` and skill files according to your project's conventions. Teams following the development branch can use `npx skills check` and `npx skills update -p --source RafaelVidaurre/overmAInd`. For a standalone install, repeat the npm install command with the desired release archive.

Each installed skill runs a release-specific CLI archive so npm caches different releases separately. Use its documented command prefix with `--version` to see the active runtime. `overmaind --version` reports the standalone executable on your PATH. Restart a running viewer after updating it, then refresh any open viewer tabs.

Version 0.22.0 can resume runs created by 0.1.0 through 0.21.0, including outstanding visit claims. It upgrades run storage to format 4, which earlier releases refuse, so stop older writers and viewers and back up your run state before upgrading. [Backup and rollback instructions](docs/releasing.md#upgrading-to-0220).

## Use it in your project

With the skills installed, ask your agent to create or follow a workflow in the current repository. The shell examples below use the standalone command. To create your first workflow manually, run:

```sh
overmaind init
overmaind new draft
```

Edit `.overmaind/workflows/draft.md`. A complete first workflow can be this small:

```markdown
# Draft an invitation

Use this to draft a short invitation for the team.

## Write

Write a two-sentence invitation to Friday's demo at noon.

## Proofread

Read the previous result. Return the final invitation with the date and time intact.
```

Commit the Markdown so teammates can discover the same workflow. In an existing agent conversation opened in the project, ask **“Use overmaind-run to follow the draft workflow.”**

To drive the workflow yourself:

```sh
overmaind validate draft
overmaind start draft --name "Spring launch announcement"
```

Each reply gives you the next instructions and a completion command. Add `--result '{"draft":"Join us for the team demo on Friday at noon. Bring your questions."}'` to the first completion command so Proofread receives the text. Open `overmaind viewer` in a second terminal in the project to watch the run. The [revision example](docs/examples/revise-a-draft.md) adds an evaluation and a loop.

## Author a workflow

```sh
overmaind init
overmaind new release
overmaind list
overmaind show release
overmaind validate
```

Edit `.overmaind/workflows/release.md`. Its first heading is the title, its introduction describes when to use it, and each second-level heading starts a step. Ordinary paragraphs, lists, and code blocks become the agent’s instructions. A fenced block with the language `flow` holds YAML settings. A minimal workflow needs only a title, one step heading, and its instructions.

Steps run top to bottom. To branch, attach a Markdown table with the columns `Outcome` and `Next step`. The table belongs to the workflow. A target can be any step in that file, including an earlier one, or `#end` to finish. Falling through the last step also finishes. IDs default to lowercase heading words joined with hyphens. Set `id` in a step’s flow block to keep its identity across title edits.

### Inputs, results, and outputs

In the introduction’s flow block, `inputs` lists the required names and `outputs` maps the public return fields to values. Data passed at the CLI is JSON. For long input or result data, pass `@filename` or `-` for stdin.

```flow
inputs: [brief]
outputs:
  document: $steps.write.document
```

`inputs` can instead map each name to a sentence that tells a person what to supply. `list`, `show` and the viewer display those descriptions.

```flow
inputs:
  brief: What the document must cover and who reads it.
```

Each visit receives the workflow inputs by default and can see the previous result. A step’s `with` mapping chooses its own inputs. Expressions are whole values and support dotted property names and array indices.

| Expression | Value |
| --- | --- |
| `$input.brief` | Explicit input supplied to this run |
| `$first` | First completed visit’s result on this run's active path, initially null |
| `$last` | Previous completed visit’s result, initially null |
| `$steps.write.document` | Field from the latest completed visit to Write on the active path |
| `$item` | Current list item while binding a per-item call |
| `$$5` | Literal string `$5` |

`overmaind validate` rejects a `$steps.NAME` binding unless NAME runs on every route from every start to the step that reads it, and a `$first.` or `$last.` field read at a step where a run can begin. Either would otherwise fail with “Missing value” only when a run takes that route. `$last` is the previous result only; the outcome that routed it is not part of it.

A reported outcome chooses a route. The JSON result carries the work or evidence. An inline routing table declares its outcome labels.

### Reusable steps

A reusable step handles one visit. Put its title, instructions, `inputs`, and `outcomes` in a Markdown file under `.overmaind/steps/`. The workflow references the file with `use`, binds the inputs with `with`, and maps each outcome to its own route. Use a child workflow for work with its own routes, starts, or multiple visits.

`overmaind steps` lists the reusable steps in a project. `overmaind steps editorial/evaluate` shows a step's contract and where it's used. The viewer's **Reusable steps** page also links each use to its workflow. [Reusable step example](.overmaind/steps/editorial/evaluate.md) · [Workflow using it](.overmaind/workflows/editorial/draft.md)

### Organizing workflows

Set the workflow card’s icon, color, and categories in its opening flow block.

```flow
icon: cube
iconColor: teal
categories: [Art, 3D]
```

Set `internal: true` on a helper to keep it out of the default workflow list. Its callers can still open it.

A reusable step file accepts the same `icon` and `iconColor` in its flow block. The viewer shows them on the Reusable steps page and on the map nodes that use the step. They only change how the step looks: visits, revisions and claims are unaffected. A step without an icon gets a neutral mark for its kind.

- Icons include `workflow`, `image`, `cube`, `brush`, `pen`, `doc`, `code`, `bug`, `check`, `review`, `package`, `rocket`, `chart`, `data`, `chat`, `search`, `sound`, `video`, `globe` and `gear`.
- Colors include `gray`, `red`, `orange`, `amber`, `green`, `teal`, `blue`, `indigo`, `violet` and `pink`.

### Ways to start

By default a run begins at the first step and needs every input. A workflow with more than one way in declares named `starts`. Each start names its first step, the inputs it needs (a subset of `inputs`, all of them by default), and a short description. Validation checks that every step a start can reach, and every output, reads only inputs that start supplies.

```flow
inputs:
  brief: What the poster should say.
  sketch: Path of a sketch you already have.
starts:
  brief:
    at: draft
    inputs: [brief]
    description: Draw the poster from the brief
  sketch:
    at: adopt
    inputs: [brief, sketch]
    description: Begin from an existing sketch
```

Choose a start with `start WORKFLOW --start NAME`. Add `startBy: inputs` to the opening flow block to select the only start whose required input keys exactly match the supplied keys. If there is no unique match, the CLI lists the starts and asks for an explicit choice. A call or fork branch can choose explicitly with `start: NAME`. When the called workflow uses `startBy: inputs`, its `with` keys can select the start. The run records the start it used; `list` and the viewer show every start with its inputs.

### Calling a workflow

Place a call in a step’s flow block. Paths for `call` and `use` are relative to the containing file. The child receives the explicit inputs in `with`; its public outputs become the calling step’s result. For a single call, the optional `select` field names a returned output whose value selects a route in the caller. When that output is the child's `$last.outcome`, the viewer describes each of the caller's outcomes with the child's own description of the outcome it ended on, unless the call declares `outcomes` with descriptions of its own.

```flow
call: ./draft.md
each: $input.briefs
with:
  brief: $item
```

With `each`, the CLI starts one child run per item. The default width is one. Add `parallel: 3` to allow up to three unfinished children at once. The parent resumes when all children finish and receives `{"items":[...]}` in input order. An empty list returns an empty result list. Every child has its own ID for status and history. Commands that advance the tree use the root run ID. Branches may revisit earlier steps inside a workflow. Cyclic workflow imports fail validation. [Batch example](.overmaind/workflows/editorial/batch.md)

To run different workflows together, define a named fork. Each branch accepts the same explicit input mapping as a single call. The parent joins their public outputs into an object keyed by branch name. Another agent can resume the same root to take a free branch. [Executable fork and loop](docs/examples/live/project-checks.md)

```flow
fork:
  definitions: {call: ./definitions.md}
  viewer:
    call: ./viewer.md
    with: {url: $input.url}
```

### Mechanical conditions

An ordinary step that contains a shell example is work for the agent. To have the CLI run a mechanical condition, declare `check` as an executable and argument list. A check runs in the project directory with its bound inputs as JSON on stdin. The environment supplies the owning run and visit IDs in `OVERMAIND_RUN_ID` and `OVERMAIND_VISIT_ID`. Exit 0 reports `pass` and exit 1 reports `fail`. Map both outcomes in the routing table. Other exit codes, launch errors, or timeouts leave a visible wait that `next` can retry.

```flow
check: [node, scripts/check-output.mjs]
with:
  artifact: $last.path
```

For a check with named outcomes, also declare `outcomes`, exit 0, and print one JSON object such as `{"outcome":"revise","result":{"reason":"missing dimensions"}}`. Checks are project-authored programs executed with the current user’s permissions. Use repeatable observations as checks: an interruption can cause a check to run again. A check has a ten-second timeout. An advance through a mechanical loop yields after ten seconds or 128 transitions and returns a continuation command.

## Operate a run

| Command | What it gives the caller |
| --- | --- |
| `rename RUN "New name"` | Name an existing run, including a finished one |
| `start WORKFLOW [--name TEXT] [--start NAME] --input JSON` | New run and first work after automatic routing |
| `done RUN VISIT --claim KEY --outcome NAME --result JSON` | Next work, wait reason, or finished outputs |
| `wait RUN VISIT --claim KEY --reason TEXT` | Recorded wait for a human, external result, or other dependency. Complete the same visit when ready. |
| `status RUN` | Last recorded state without executing checks |
| `resume RUN [--agent LABEL]` | Apply valid edits, advance checks and acquire an available visit. `next` is an alias. |
| `release RUN VISIT --claim KEY --note TEXT` | Give up the visit, leaving context for a successor |
| `history RUN` | Ordered visits with inputs, instructions, results, selected routes, waits, and child run IDs |
| `runs` | Local root runs for this project |
| `cancel RUN` | A closed run with its history retained |
| `prune --before YYYY-MM-DD` | Preview of finished or cancelled runs older than the UTC date. Add `--apply` to remove those run trees. |

Run commands accept a discovery name such as `editorial/draft` or a project-relative Markdown path. `--project DIR` selects the project explicitly. Otherwise the CLI searches upward for the nearest project marker (`.overmaind` or `.git`) and uses the current directory if neither exists.

Live edits take effect on the next advance. The CLI compares the work already visited with the new definition, preserves unaffected results and rejects a superseded visit ID. Rewording a step's title or instructions leaves its finished visits standing, and open visits show the new text. When a changed step repeats in a loop, only the latest round restarts; earlier rounds and the runs they called stay as they happened. Call `next` for current instructions after a stale completion. Repeating an identical successful submission is safe. Superseded visits remain inspectable. If a definition is invalid, the command reports the error and the saved run remains available through `status`.

Runs live in a project-specific SQLite database under `$XDG_STATE_HOME/overmaind`, defaulting to `~/.local/state/overmaind`. Set `OVERMAIND_STATE_DIR` to choose another local state directory. A transaction covers the root and all its children. Cleanup affects run records and leaves workflow sources and produced files in place.

## Handoff and recovery

A **visit ID** identifies work in history. Its **claim** lets one worker report that work. Use the command arguments returned in the JSON reply. Inspection through `status`, `history`, and the viewer is read-only, except that a person can answer a decision in the viewer. Competing resumes either receive distinct visits permitted by a fork or get `busy`.

To hand off, release the visit with a short note describing completed work and artifact locations. A fresh agent calls `resume RUN` on the same machine in the same project. With a custom state directory, pass its location as well. If a process disappears holding a visit, confirm it stopped, inspect `status RUN`, then use `resume RUN --takeover OWNERSHIP --note TEXT`. The previous capability is immediately fenced. An edit that displaces assigned work also requires acknowledgment or takeover. Repeating external side effects is the worker's responsibility; consult the handoff and history first.

Each visit carries its own claim, including a second visit to the same step after a loop. A repeated successful submission recovers its continuation if that grant is still current. Claims have no clock-based expiry.

## Decisions and human review

A step can ask a person to decide. The agent waits with the question in Markdown:

```sh
overmaind wait RUN VISIT --claim KEY --reason "Approve the stage plan" --question @plan.md
```

Files in the question are shown with it: `![Noise map](noise-map.png)` publishes that file from the project, relative to the question file, and draws it where it appears, with its alt text as the caption. PNG, JPEG and WebP images open full size, and images on one line form a gallery. A self-contained GLB model turns in the 3D viewer, WAV, MP3 and Ogg audio plays, and MP4 and WebM clips play on a loop. No extension is needed. The viewer shows the question, the step's outcomes to choose from, a box for the person's own words and a send button: choosing an outcome never sends it on its own. Until the step after the answer finishes, the person can change it from the answered visit ("Change answer"); the visits it led to are set aside and the run goes on from the new outcome, keeping the earlier answer on record. An agent relays such a change with `answer RUN VISIT --change --outcome NAME [--words TEXT] --relay WHERE`. The answer finishes the visit with the chosen outcome and `{"words": "..."}` as its result, so the next step can bind `$last.words`. The agent that asked keeps no hold on the visit: the next agent visit stays available for `resume`. `--approval` without `--question` still asks a decision whose question is the reason. When a person answers somewhere else, an agent passes the answer on and says where:

```sh
overmaind answer RUN VISIT --outcome revise --words "Drop the props stage" --relay "chat with the producer"
```

An extension can add a richer kind of review, such as judging each published image on its own as approved, needing changes or rejected. The step publishes the items and waits with `--review KIND`, for example `--review jam/catalog`; the viewer shows one item large at a time with its verdicts and a comment box, a strip of every item with its verdict, a side-by-side view to compare them and a full-screen view. The arrow keys move between items and the number keys pick a verdict and go on to the next item still to judge. A kind can judge each published change once: its files, such as a whole screen and its close-ups, are views of one item that the arrows step through. When a candidate changes after its review was asked, publish the corrected one and wait again with `--review-publication RECEIPT` so the person judges only it; the earlier publications stay in the visit's history. The extension turns the verdicts into the step's outcome. See [review kinds](docs/design/extensions.md#review-kinds-reviewsv1).

The viewer accepts answers only from the page it served, so another web page cannot answer for you. It hands the answer to the CLI in the checkout that owns the run. overmAInd does not identify people: an answer given in the viewer counts as the person at that viewer.


An integration can publish specific files on a visit. The run diagram displays a thumbnail when a result has an image or model preview. Open it to inspect the recorded revision. A parent workflow can show a thumbnail from a child, and selecting it opens the child visit that supplied it.

A waiting visit can offer a button that opens the exact item in its review tool. The tool records the person's decision and reports the outcome on the original visit. The diagram then updates live. For integrations, the handoff consists of two commands:

```sh
overmaind wait RUN VISIT --claim KEY --reason "Waiting for a decision" --action-label "Open review" --action-url URL
overmaind done RUN VISIT --claim KEY --outcome OUTCOME --result JSON --leave-unclaimed
```

The integration keeps the claim in its local service, retries delivery if interrupted, and leaves the next step available to an agent. The viewer opens the URL only when its origin is enabled in the project. Integrations can attach evidence with `--publication RECEIPT` on either command. See the [extension protocol](docs/design/extensions.md) for staging, registration and retention. The viewer's Extensions page lists what each enabled extension adds and any problem with its setup.

## Live viewer

Run `overmaind viewer` and open the printed URL. **Runs** (`#/runs`) puts decisions, released steps and blocked runs first, then open runs, then earlier runs. **Workflows** (`#/workflows`) lists every workflow once with its icon and categories. Filter by category (`#/workflows/category/NAME`) or search. Workflows marked `internal: true` sit under Internal workflows; any other workflow is listed whether or not something calls it. "Customize icons and categories" on that page, and on each workflow's details, shows the lines to add and the available icons and colors. The bare URL opens Runs, or Workflows before the first run. A review with a linked action opens directly in the tool that requested it.

When a step needs a person's decision, the agent can run `overmaind wait RUN VISIT --claim KEY --reason TEXT --question @FILE`, described under [Decisions and human review](#decisions-and-human-review). Include an action URL instead when the person makes that decision in a tool. When an external tool confirms a job is executing, use `wait --processing` with its description. Use `wait --clear` when the dependency resolves and work on the same step continues. An agent that releases a step leaves it available for a successor. A claim identifies its owner until completion, release, or takeover.

Open a workflow to explore its diagram before starting a run. Steps a run takes only one of, such as making an image or reviewing one the person supplied, sit side by side when they lead to the same step. Select a start to see what happens first and what you supply; its input names and `overmaind start` command are one disclosure away. Any discoverable workflow can be started this way, including one that other workflows call. Select a step to see what it does or runs, what each outcome means, and where it leads. Point at a route to highlight where it leaves and where it lands, with the meaning of its outcomes. Colors follow the graph and the run, not outcome names: a selected step has a heavy ring, a route back to an earlier step is dashed amber, and routes a run took are heavier. The Key on the diagram explains each mark. The step's outcome rows highlight the same routes from the keyboard or a touch screen. An outcome label repeated on many routes, such as one fallback from every step, is drawn once. Return keys, the file and its revision sit under Technical details.

Open a run to see its current work, the route it took, and recent history. Routes the run took keep their labels, and a step's outcomes say which the run took. Called runs use the name the author gave the call. Select a thumbnail to open the result attached to that visit. Earlier attempts, execution details, and other attachments are available from the visit.

Runs are stored per checkout, and one viewer shows the runs of every git worktree of its project's repository. A run started in another worktree is tagged with that worktree's branch, and its page draws the workflow as that run recorded it. Workflows and Reusable steps come from the viewer's own checkout. Worktrees added or removed while the viewer runs appear or drop out within seconds.

The viewer follows changes to workflow Markdown and local run state while agents work. Browsing is read-only; answering a decision is the one change a person can make there. See `overmaind viewer --help` for binding and reverse-proxy options.

## Agent skills

Use `overmaind skills run` for resumable execution and handoffs, or `overmaind skills author` for creating workflows. The package ships both as standard [agent skills](skills/). Agents in this checkout can discover them in their project skills directory.

## Development

Run `npm run package:skills` after changing the CLI or skill instructions. It refreshes both skill directories and writes the CLI, skill collection, and checksums to `release/`. The [release procedure](docs/releasing.md) covers append-only storage migrations and tests direct upgrades from historical releases.

```sh
npm ci
npm test
```

The TypeScript code uses Effect for command execution, errors, service dependencies, and resource lifetimes. The test suite drives the built CLI across separate processes using temporary projects and local databases. [Product scope](docs/scope.md) · [Glossary](GLOSSARY.md)
