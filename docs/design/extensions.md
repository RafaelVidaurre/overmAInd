# Project extensions and visit results

The first extension lets a person open a specific workflow visit and inspect the image or model it produced. The same interface should let a test tool publish a failure report. Both integrations ship and update in the tools that understand the data.

## What goes where

| Owner | Responsibility |
| --- | --- |
| Workflow engine | Record which visit did the work, its outcome, its private JSON result, and the next step. A workflow runs with zero extensions. |
| Project extension registry | Load explicitly enabled manifests, validate capability versions, and resolve namespaced contributions. The project selects its integrations. |
| Result store and viewer | Attach an explicit publication to a visit, retain its revision, and display it on demand. The host controls navigation, accessibility, file delivery and fallback rendering. |
| Tool integration | Decide which tool record belongs to this visit, which artifacts may be shown, their names and roles, and how to open that revision in the originating tool. Jam owns concept approval, model inspection and generation. |

Today `Visit.result` is arbitrary JSON. Workflows bind it through `$last`; the CLI exposes it in history. The browser receives a deliberately narrower `VisitDTO`. Preserve that distinction. An **attachment** is material the producer explicitly publishes to the viewer. An **outcome** still selects a route. Publishing an attachment neither changes an outcome nor invites a browser to read arbitrary files mentioned in a result.

## One extension point to start

Give each capability a versioned contract and install it through an explicit project manifest. Ship **visit results v1** first. Add another capability when a second use case needs different host behavior. Routing, agent assignment and database access stay inside core. A CLI, an installed skill and a hand-authored workflow can all use the same publication protocol.

Projects enable integrations and authorize export directories in `.overmaind/extensions.json`.

```json
{
  "version": 1,
  "enabled": ["tools/example/overmaind-extension.json"],
  "exportRoots": ["reports"]
}
```

An illustrative third-party manifest:

```json
{
  "id": "test-report",
  "version": 1,
  "title": "Test reports",
  "description": "Shows the failing tests a check found on the step that ran it.",
  "capabilities": {
    "visit-results/v1": {
      "types": {
        "failure-report": {
          "label": "Test report",
          "presentations": ["text", "file"]
        }
      }
    }
  }
}
```

A manifest may also carry a `title` (up to 80 characters) and a `description` (up to 600) for people. The viewer's **Extensions** page shows each enabled extension with its title, what each capability contributes and any problem, such as a missing manifest, a duplicate ID or an unsupported capability version. It also lists the allowed tool origins and export roots. A broken manifest is shown beside the others rather than hiding them.

The type ID is `test-report/failure-report`. For Jam the corresponding types could be `jam/concept`, `jam/turnaround` and `jam/model`. A tool supplies its manifest and any producer code in its own distribution. Its setup command adds its single project entry idempotently and preserves other entries. This works with the skill-bundled CLI as well as a standalone install, without relying on npm module resolution from the CLI's install location. Resolve manifests relative to the project, require contained regular files, and reject duplicate extension IDs rather than applying a load-order override. Unknown capability versions disable just those contributions and appear in local diagnostics.

V1 presentations are host-owned: raster image, group of labeled images, self-contained GLB with orbit controls, audio, video, bounded plain text, or file metadata. A type that lists `audio` has its WAV, MP3 and Ogg artifacts (`audio/wav`, `audio/mpeg`, `audio/ogg`, up to 25 MiB each, checked by file signature) played inline, one player per take, on the visit and as review items. A type that lists `video` has its MP4 and WebM artifacts (`video/mp4`, `video/webm`, up to 50 MiB each, checked by file signature) played on a loop the same way, seekable by byte range; a review shows each clip on its stage, with its opening frame in the strip unless the publication supplies a `preview` still. The files a question shows illustrate it and are never review items. This gives tools a stable target and keeps the browser bundle independent of project dependencies. A type can also supply a revision-specific **Open in tool** action. Tools that need specialized controls can open their own UI. A future custom renderer would be a separate capability with an isolated execution and resource contract. Loading an installed module into the viewer's origin would grant more authority than drawing a result requires.

## Publishing exactly once

1. The producer selects a specific tool record and prepares a small publication. Its stable record key, type, human title, and ordered artifacts are explicit. Each artifact has a role, media type, display name, size and digest of its bytes. Labels and optional tool links are public to every person with viewer access. Claims, prompts, absolute paths and raw tool responses are omitted.
2. Provide a local CLI operation to **stage** a publication and copy its selected bytes into private, project-scoped content-addressed storage. Resolve relative files under explicitly configured export roots. Verify recorded digests, file type and size from the opened file. Use bounded reads and immutable writes. Do this before the run transaction. The returned receipt is local and opaque. Staging alone makes nothing visible in the viewer.
3. The normal `done` operation accepts an optional publication receipt alongside `--result`. Named mechanical checks may return one as a sibling of `outcome` and `result`. A receipt is bound to the project and intended producer record. The claim and visit checks on `done` still apply. The transaction verifies the staged receipt, associates it with the exact visit and commits its result and route together. Check adapters use already staged receipts; avoid file copying or provider calls under the SQLite write lock. Plain checks, existing JSON results and completions without attachments continue to work.
4. An identical completion retry returns the prior response. A different receipt, bytes or result for the same completion is a conflict. The same tool record may be referenced by multiple visits; each association is explicit. Never infer identity from a step title, clock time, provider job status, or the latest file found at a path.

A producer that recovers an output later can stage it and run `overmaind artifacts link RUN VISIT --publication RECEIPT --relation supplied`. Use the actual owning run and completed visit IDs from `history`, and the relation that describes the original work. The producer must match its immutable record to that visit. Linking adds an attachment without replaying the step or changing its outcome, completion receipt or finished time. Retrying the same link returns `linked: false`.

For example, Jam records concept revision A and stages its bytes once. The agent's producing visit publishes the receipt. A later accept/review visit can reference the same record as reviewed evidence; it does not claim to have generated it. Revising the image publishes B on a different visit. A person reopening A still sees A even if the working file now contains B. A supplied concept is labeled as an input adopted by the visit. The UI can resolve a parent stage's descendants through its actual call visit and show **from** the named child. Forks keep branch and visit identity. Deduplicate repeated references to the same record within that summary and preserve links to all originating visits.

### Example integration

The tool builds a manifest for one record, checks file hashes against the original evidence, and stages it. A native CLI entry point keeps producers language-independent.

```json
{
  "type": "test-report/failure-report",
  "record": "build-82/test-report/3",
  "title": "Failed tests",
  "artifacts": [
    { "role": "report", "file": "reports/82/failed.txt", "mediaType": "text/plain", "sha256": "<recorded SHA-256>" }
  ]
}
```

```sh
overmaind artifacts stage --manifest @report.json --json
overmaind done RUN VISIT --claim CLAIM --outcome retry --result '{"failed":2}' --publication RECEIPT
```

In the example, the run still routes on `retry` and downstream work still reads `failed`. Only the report is published. A wrapper such as Jam can generate the manifest and return the normal completion command with the receipt filled in. The person following a workflow need not learn the staging protocol. An extension that publishes nothing contributes no panel.

### Waiting for a human decision

A decision needs no extension: a step can ask with `wait --question` and a person answers in the viewer (see the README and [ADR 0003](../adr/0003-people-answer-decisions-in-the-viewer.md)). An extension can add a richer **review kind** with the `reviews/v1` capability, described below. A tool link remains for review a tool must host itself.

### Review kinds (`reviews/v1`)

A review kind lets a person judge each published item on a step, and lets the extension turn those verdicts into the step's outcome. The viewer draws the review; no extension code runs in the browser.

```json
{
  "id": "jam",
  "version": 1,
  "capabilities": {
    "reviews/v1": {
      "kinds": {
        "catalog": {
          "label": "Catalog review",
          "verdicts": [
            { "name": "approved", "label": "Approve" },
            { "name": "changes", "label": "Needs changes", "note": "Sends it back with what to fix." },
            { "name": "rejected", "label": "Reject" }
          ],
          "decide": ["node", "./jam.mjs", "decide"]
        }
      }
    }
  }
}
```

The kind's ID is `jam/catalog`. It has two to six verdicts, listed from the most to the least favourable: the viewer marks the first as a yes, the last as a no and any between as a maybe. A verdict's optional `note`, up to 160 characters, says what choosing it does, and the viewer shows it beside the verdict. Give every verdict that settles more than its label says a note, and give a person who accepts with reservations a verdict of their own: overall words are passed on, but nothing reads them for the outcome. A `decide` argument that starts with `./` or `../` names a file relative to the manifest, so a tool can ship its manifest and script together wherever the project keeps the tool; it must stay inside the project. Other arguments pass through unchanged. The producer publishes the items on the visit, then waits for the review:

```sh
overmaind wait RUN VISIT --claim KEY --reason "Review the concept" --question @brief.md \
  --publication RECEIPT --relation made --review jam/catalog
```

When a candidate changes during an open review, stage the corrected record and use its receipt in both places:

```sh
overmaind wait RUN VISIT --claim KEY --reason "Review the corrected capture" \
  --review jam/catalog --publication NEW_RECEIPT --relation made --review-publication NEW_RECEIPT
```

`--publication` attaches the staged result to the visit. Each `--review-publication` selects one attachment for this question, including an attachment made by the same command. Repeat the selector for a review of several receipts. Omitting it selects all reviewable publications attached when the question is asked. The wait and its selection take effect together. The same claim can replace a pending review directly, and an identical retry keeps its `asked` timestamp. The viewer, relayed verdicts and the extension's `decide` command use the recorded selection. A page showing the earlier question must reload before answering. The visit history retains the earlier waits and attachments. A completed review keeps the person's verdicts.

The command prints the items it asks about under `review.items`, each with its `id`, `label`, `title`, `record` and `slot`; an agent relaying the review uses those IDs. Each published file on the visit is an item, except files whose role is `preview` or `note`; a model's `preview` still stands for the model. A kind whose publications are each one change sets `"items": "publications"`: each publication on the visit is then one item, labelled with its title and judged once, and its files are the item's views. The person steps through the views with the arrow keys and gives the change one verdict, so a change shown as a whole screen and several close-ups, or as a before and after, is not judged file by file. Such an item's `slot` is `null` and it lists `views`, the labels of its files, in order. The default, `"items": "files"`, judges every file. The person picks a verdict for every item, may comment on each, and may add overall words. The viewer passes the answer to the CLI, which runs the `decide` command in the project the way it runs a named check: no shell, ten-second limit, run and visit IDs in `OVERMAIND_RUN_ID` and `OVERMAIND_VISIT_ID`. It receives one JSON object on stdin:

```json
{
  "run": "…", "visit": "…", "step": "paint", "kind": "jam/catalog",
  "asked": "2026-12-09T10:38:01.416Z",
  "outcomes": ["accepted", "revise"],
  "words": "Close.",
  "answeredIn": "viewer", "relay": null,
  "items": [
    { "id": "3f2a…:day", "record": "concept/ember-cage/19", "type": "jam/concept", "title": "Ember cage · v19",
      "slot": "day", "role": "view", "label": "Day", "verdict": "approved", "comment": null }
  ]
}
```

For a kind that judges publications, an item's `slot` and `role` are `null`, its `label` is the publication's title, and `views` lists its files as `{ "slot", "role", "label" }`.

`answeredIn` is `viewer` when the person answered in the viewer and `relay` when an agent passed on an answer given elsewhere, with `relay` naming where. overmaind identifies no one, so a tool that records who decided should treat a viewer answer as the person at that viewer and a relayed one as reported by an agent. It records the verdicts in the tool's own store and prints `{"outcome": "revise", "result": {…}}` with one of the step's outcomes. The visit finishes with that outcome and the result, plus `words` when given; the verdicts are kept on the visit's answer. If the command fails, nothing is recorded and the person sees the error and can send again. The same answer can reach the command twice after an interruption, so key what it records on the visit ID and `asked`. An agent passing on a review given elsewhere uses `overmaind answer RUN VISIT --verdicts '{"items":[{"id":"…","verdict":"approved"}]}' --relay WHERE`. If the extension is disabled, the viewer says so and the step waits for an agent to relay the answer.

A tool can supply a direct action link when it reports a wait. Configure its exact HTTP or HTTPS origin in `toolOrigins` in the project registry, or in a machine-local `.overmaind/extensions.local.json` containing `{"version":1,"toolOrigins":["https://review.example"]}`. `overmaind init` adds that local file to the project's ignore rules. Any authorized viewer user can follow the link. Keep claims and credentials out of the URL.

```sh
overmaind wait RUN VISIT --claim CLAIM --reason "Review the report" \
  --action-url https://review.example/reports/82 --action-label "Review report" \
  --publication RECEIPT --relation reviewed
```

The tool that records the decision can complete that same visit with its local claim and `done --leave-unclaimed`. overmAInd evaluates the author's routes and ready mechanical checks, then keeps the next agent visit available for `resume`. Replaying the same decision is idempotent. Tool integrations own delivery and retry of their decisions.

## Serving and retaining results

- The run overview includes an attachment count and a small WebP thumbnail when the visit has an eligible image. Load descriptors on selection and bytes on demand. Address a visit in the viewer by its run and stable visit ordinal, which the viewer already exposes. The host resolves that pair to internal IDs. Retrieve individual artifacts through scoped, opaque IDs and verify their membership in that visit. Never accept a browser-supplied filesystem path.
- Check the current host protections on every endpoint, including previews and ranged model downloads. Retain the read-only viewer's method, host and origin restrictions. Sniff raster formats and use a local, lazy GLB renderer with external network and companion-file references disabled. Jam can package multi-file models using its existing packing support. Unsupported or oversized formats get metadata and an explicit fallback. Tool links are limited to origins allowed by local configuration and opened on user action. A viewer behind a proxy must get a reachable tool origin or omit the action.
- Run pruning removes the visit associations. Remove blobs only when no retained visit references them. Use a short-lived staging lease during import/commit, and a collector that rechecks both references and leases under the same coordination lock before removal. A crash before commit leaves retryable or collectable staging data; a crash after commit leaves a complete association and durable bytes. The content-addressed blobs, derived thumbnails and publication metadata live in the same project SQLite database. A consistent database backup includes all of them. Staging refreshes a 24-hour lease. `prune --apply` collects unreferenced publications after this lease expires.
- Removing an extension preserves recorded titles, types and validated host presentations; a provider-specific action may become unavailable. A missing blob gets a precise unavailable state. Never substitute newer bytes. Old runs with no publications remain readable. Do not silently backfill history from current Jam files. An optional later importer would need an exact historical record and digest.

## Reader and author contract

[Open the interaction mockup](visit-results/mockup.html) or read the [reader and author design](visit-results/README.md). These decisions connect the interaction design to the publication protocol.

| Decision | Contract |
| --- | --- |
| Identity and provenance | A publication identifies one immutable tool record revision and its ordered artifacts. Each visit association carries `made`, `supplied` or `reviewed`. The same revision can have different relations on different visits. A stable producer-defined slot identifies an artifact's purpose across revisions, such as `model` or `front-view`. |
| Pending review | The completing producer can publish a candidate before a separate review visit begins. When a single visit pauses for review of material it produced or received, allow `wait --publication RECEIPT` with the usual claim. Commit the wait and its association atomically; an identical retry reuses both. A subsequent completion preserves that evidence. Display recorded waits and outcomes as historical facts. The current verdict belongs in the originating tool. |
| Progressive loading | The diagram can display the visit’s thumbnail. The visit count counts distinct published records; the tree total deduplicates references to the same revision. Supplementary preview and note files stay inside the record. Select a visit for descriptors and bounded previews. Load full-size or 3D bytes on explicit inspection. Opening a workflow definition loads no run media. |
| Model and note roles | A model's optional `preview` is a raster still associated with the same model slot. Jam should supply one. Without it, show title, format, size and the inspection action. A short opt-in plain-text `note` can explain an outcome. Expose bounded note text in the visit detail, never by scanning private results or stdout. |
| Limits | Begin with proposed ceilings of 20 MiB per raster, 50 MiB per interactive GLB, and 64 KiB of inline text. Enforce separate decoded-pixel, geometry, texture-memory and total request budgets before rendering. Exceeding a preview budget leaves the record inspectable as metadata. Tune defaults with representative phone and desktop fixtures before release. |
| Nested calls and repeats | Address visits by run ID and ordinal. Label a fork with its public branch name and an item by its ordinal or explicitly published title. Keep arbitrary item inputs private. Pair the previous non-replaced visit of the same step by type and slot. If a pair is ambiguous, offer an explicit choice or omit comparison. The first release needs navigation between visits; the comparison and batch gallery can follow independently. |
| Agent handoff | An additive `publication` field on a successful `done` or `wait` response includes counts and the relative visit route. Preserve the existing next instruction and claim behavior. Supply an absolute URL only when an appropriate viewer origin has been configured. Tool links use the origin configured for that audience; remote phones must never be given the host machine's loopback address. |
| Author tooling | Include `extensions list` and `artifacts stage --dry-run` for validation. A dry run returns a `predictedReceipt` for comparison with existing visit attachments. Staging commits the bytes and issues the receipt. Defer the proposed `viewer --try` author sandbox until it can be isolated from the shared viewer. A staged but unpublished receipt is never readable through the regular viewer. |

## Implementation boundaries

Use the existing TypeScript/Effect services pattern. A registry layer loads manifests once per invocation or viewer configuration change. An artifact store layer stages, resolves and prunes publications. Pass validated receipt metadata to the existing visit completion path. Keep file operations out of migrations. Add public, bounded result DTOs beside the existing viewer DTOs. An `extensions list` diagnostic should explain enabled capabilities, incompatible contracts and conflicts without changing project state.

Storage format 3 adds SQLite tables for receipt metadata and content-addressed bytes. Each visit holds its explicit publication references in the existing session transaction. Fence older writers if pruning, backup or replay through an old CLI could strand or lose data. Verify direct upgrades from every released version with an outstanding claim. Contracts use their own major version independent of CLI, plugin-package and storage versions.

## First implementation slice and acceptance

1. Ship the generic API, CLI and accessible fallback with a plain-text report from an unrelated tool. Prove a one-file Markdown workflow works unchanged with the registry empty.
2. Add the Jam adapter upstream in furanku-skills. Publish the exact record and its files from the producing step, including prior-to-approval candidates. The current Jam observation adapter returns role and path for settled evidence; that alone cannot identify immutable bytes or make a pending candidate visible. Use Jam's actual record ID and file integrity evidence. Leave verdicts in the Jam catalog.
3. Verify with two concept revisions, a supplied image, and a GLB on a mesh visit. A parent call leads to the correct child; a sibling branch never shows another branch's output. Desktop and phone can show thumbnails without fetching original files. Keyboard users can inspect output and return to the same visit.
4. Exercise duplicate completions, stale claims, unsupported extensions, a missing catalog, corrupt blobs, hostile file content, interrupted imports and concurrent pruning. Upgrade an in-flight pre-extension run and verify history, next step and claim. Ship through the upstream release and skill-install paths, then test in a consumer via the installer.
