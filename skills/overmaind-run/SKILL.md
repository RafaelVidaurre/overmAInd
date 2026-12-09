---
name: overmaind-run
description: Start, inspect, resume, or hand off a project workflow using the overmaind CLI.
---

Use Node.js 24+ and run commands from the user's project. Invoke this skill’s bundled CLI for every command, including the arguments returned for the next step. This keeps the instructions and runtime on the same release. Replace `SKILL_DIR` with the absolute directory containing this SKILL.md:

```sh
npx --yes --prefer-offline --package="SKILL_DIR/assets/overmaind-0.13.0.tgz" -- overmaind runs --json
```

**Pick up the right run.** For new work, use `list`, `show NAME`, then `start WORKFLOW --name "Run name" --input JSON --agent LABEL`. Give each new run a short, recognizable name taken from the subject or deliverable in the brief, such as `Spring launch announcement`. Use a name suitable for the project viewer. To name or correct an existing run, use `rename RUN "Run name"`. Use the run ID for subsequent commands. When `list` shows several starts for a workflow, pick the one that matches what the person has and add `--start START`; supply exactly the inputs that start lists. For ongoing work, use `runs` and `status RUN` to identify it, then `resume RUN --agent LABEL`. Use the original project and machine. If the run used a custom `OVERMAIND_STATE_DIR`, the successor needs that location too.

**Follow the response.** Perform the instructions when the response grants you a `claim`. Read the inputs, previous result, and handoff notes. Submit the returned `command` as individual arguments, adding the chosen `--outcome` and JSON `--result`. Each completion returns the next work or the final outputs. Keep the claim in your session. While you hold it, `next RUN --claim KEY` refreshes your instructions.

- For an external dependency, record `wait RUN VISIT --claim KEY --reason TEXT`. When a person must decide, add `--question @FILE` with the proposal in Markdown; the step's outcomes are their choices. The person answers in the viewer, which finishes the visit and leaves the next visit for `resume`; their words arrive as `{"words": ...}` in the result. Tell the person the decision is waiting in the viewer, then stop. If they answer you somewhere else, record it with `answer RUN VISIT --outcome NAME [--words TEXT] --relay WHERE`, naming where they said it. Never answer a decision yourself. When an external tool confirms its job is executing, replace the wait with `--processing --reason TEXT` and name the work. If work continues on the same visit after the dependency resolves, use `wait RUN VISIT --claim KEY --clear`. For human review, use the project's review integration when available. It should register a clickable action for the exact revision and deliver the decision back to this visit. Give the person the direct action link. For a manual wait, retain the claim and submit the result when the dependency resolves.
- To pass unfinished work on, use `release RUN VISIT --claim KEY --note TEXT`. Record what was actually performed, artifact locations, and the next action. Give the successor the root run ID.
- On `busy`, the ready visits already have owners. A deliberate recovery after the previous worker stops uses `resume RUN --takeover OWNERSHIP --note TEXT` with the ownership generation shown by `status`. Use `history RUN` to check side effects before repeating work. An edit that replaces assigned work follows the same handoff rule.
- On `STALE_VISIT`, read the current work before acting. A lost completion reply can be recovered by repeating the identical submission. For authorized parallel work, each worker resumes the same root and receives its own visit.
