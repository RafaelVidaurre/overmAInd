---
name: overmaind-run
description: Start, inspect, resume, or hand off a project workflow using the overmaind CLI.
---

Use Node.js 24+ and run commands from the user's project. If `overmaind` is on PATH, use it directly. Otherwise use this skill's bundled CLI for every command, including arguments returned by the CLI. Replace `SKILL_DIR` with the absolute directory containing this SKILL.md:

```sh
npx --yes --prefer-offline --package="SKILL_DIR/assets/overmaind.tgz" -- overmaind runs --json
```

**Pick up the right run.** For new work, use `list`, `show NAME`, then `start NAME --input JSON --agent LABEL`. For ongoing work, use `runs` and `status RUN` to identify it, then `resume RUN --agent LABEL`. Use the original project and machine. If the run used a custom `OVERMAIND_STATE_DIR`, the successor needs that location too.

**Follow the response.** Perform the instructions when the response grants you a `claim`. Read the inputs, previous result, and handoff notes. Submit the returned `command` as individual arguments, adding the chosen `--outcome` and JSON `--result`. Each completion returns the next work or the final outputs. Keep the claim in your session. While you hold it, `next RUN --claim KEY` refreshes your instructions.

- For an external dependency, record `wait RUN VISIT --claim KEY --reason TEXT`. Submit the result when the dependency resolves.
- To pass unfinished work on, use `release RUN VISIT --claim KEY --note TEXT`. Record what was actually performed, artifact locations, and the next action. Give the successor the root run ID.
- On `busy`, the ready visits already have owners. A deliberate recovery after the previous worker stops uses `resume RUN --takeover OWNERSHIP --note TEXT` with the ownership generation shown by `status`. Use `history RUN` to check side effects before repeating work. An edit that replaces assigned work follows the same handoff rule.
- On `STALE_VISIT`, read the current work before acting. A lost completion reply can be recovered by repeating the identical submission. For authorized parallel work, each worker resumes the same root and receives its own visit.
