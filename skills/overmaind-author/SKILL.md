---
name: overmaind-author
description: Create or revise reusable Markdown workflow graphs, outcomes, and child workflow calls for overmAInd.
---

Use Node.js 24+ and run commands from the user's project. Invoke this skill’s bundled CLI for every command, including the arguments returned for the next step. This keeps the instructions and runtime on the same release. Replace `SKILL_DIR` with the absolute directory containing this SKILL.md:

```sh
npx --yes --prefer-offline --package="SKILL_DIR/assets/overmaind-0.15.0.tgz" -- overmaind list
```

Use `overmaind new NAME` to scaffold a discovered workflow under `.overmaind/workflows/`. One Markdown file suffices. Give it a `#` title, a short description of when to use it, and `##` headings for steps. Write each step so a fresh agent can act using its supplied inputs.

Ordinary steps run in document order. For a branch, attach a two-column Markdown table headed `Outcome` and `Next step`. Each row maps one outcome to a heading link or `#end`. Link back to an earlier heading for a loop. Use an explicit step `id` when its heading may change.

Put machine-readable settings in fenced `flow` YAML. A workflow declares `inputs` and public `outputs`. Describe what each input supplies and when each outcome applies. When a workflow has more than one way in, declare named `starts` with `at` (first step), `inputs` (the subset it needs) and a `description`. Each start must supply the inputs used by the steps it can reach. A step’s `with` maps values from `$input`, `$first`, `$last`, or `$steps.STEP`. Use `$first` when different starts open the same kind of record and later visits need the original result.

Run `overmaind steps` to discover reusable steps. When multiple workflows need the same work in one visit, put its instructions, `inputs`, and `outcomes` in a titled Markdown file under `.overmaind/steps/`. Reference it with `use`, bind exactly its inputs with `with`, and route the outcomes in the workflow. It may set `icon` and `iconColor` like a workflow, so people can tell it apart in the viewer. Use a child workflow when the work needs its own routes, starts, or multiple visits.

Use `call` with explicit `with` bindings for another workflow. Use `each` and `$item` for a runtime list. Add `parallel: 2` (or another width) only when items can proceed independently. Choose a start of a called workflow with `start: NAME`. A `fork` maps named branches to child calls and joins their public outputs under those names. Each child has its own run history.

Give every step a first sentence that says who does what from what; the viewer shows it on the step's card. Use an agent step for judgment or external work. Use `check: [executable, argument]` for a repeatable mechanical observation; the CLI runs it with bound JSON inputs on stdin. Plain checks report `pass` or `fail`.

Validate through `overmaind validate NAME` and inspect the resolved routes with `show NAME`. For a live edit, consider which in-flight visits your change affects: rewording a step leaves its finished visits standing, while changing what a step does restarts it, and only the latest round when the step repeats in a loop. `validate` also rejects a `$steps.NAME` binding that a route can reach before NAME has run. Exercise meaningful paths with disposable inputs when the workflow's external actions permit it.
