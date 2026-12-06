# Visit results: what readers and authors see

This document records the interaction design and its prototype. The live viewer in 0.5.0 supports visit attachments, diagram thumbnails and review actions. The [extension protocol](../extensions.md) documents the shipped interfaces.

Open [mockup.html](mockup.html) in any browser. It's one self-contained file with invented data. It shows desktop and phone, reruns, a batch of nested calls, a project without Jam, missing bytes, and a test report from an unrelated tool.

## The reader's question

"What did attempt 3 of Generate actually make?" Today the answer is in Jam's catalog or on disk, and the run only says `regenerate`. The person wants to land on that visit and see the image or model it produced. Then they want to know why the run went back, and to compare it with the attempt before. Every choice below serves that path. Anything that doesn't stays one level deeper.

## Words on screen

| Word | Meaning to the reader |
| --- | --- |
| **Attachment** | Something a visit published for people to see: an image, a set of labelled images, a 3D model, a text report or a file's details. Same word as the architecture. A visit without attachments looks the way it does today. |
| **Attempt** | The nth visit to the same step in one run. The header says "Generate · attempt 3 of 3", and the run-wide number appears beside it as `visit #5`. People count attempts; the CLI counts visits. Both stay visible. |
| **Made here / Supplied / Reviewed here** | How an attachment relates to this visit. A Compare visit that inspects Generate's mesh shows it under *Reviewed here*, with a link to the attempt that made it. It never claims to have made it. |
| **Open in Jam** (or any tool) | Leaves the viewer for the tool that owns the record, at that exact revision. |

"Result" stays a CLI and engine word for the private JSON. The viewer never labels anything "result", so nobody expects to find the JSON there.

## Disclosure ladder

Each level answers a narrower question. A reader moves down by asking, and no level loads anything from the one below it.

| Level | Where | What it shows | What it loads |
| --- | --- | --- | --- |
| 0 · Count | Run card, diagram node, visit row | A paperclip with a count, such as `📎 2`. A node counts its latest attempt. A run card counts the whole tree. | Counts from the overview and a small still for diagram steps with an image |
| 1 · Description | Step inspector, a visit's header | Each attachment's title, type label, relation, size and format, e.g. "Lantern sprite mesh · 3D model · GLB · 4.1 MB · Made here" | Descriptors, on selecting a step or visit |
| 2 · Preview | Visit view | Images, image groups and text inline. A model shows its preview still. | Raster and text bytes, when the visit opens. Images below the fold load as they scroll into view. |
| 3 · Inspect | Visit view, for the attachment on the stage | A rotatable 3D model, full-resolution zoom, side-by-side comparison with another attempt | The staged GLB (or both sides of a compare), loaded as soon as it is shown; progress states the size ("Loading 3D model · 40% of 4.1 MB"). Side cards and the diagram never fetch a GLB. With Save-Data on, a **Load 3D model · 4.1 MB** button asks first. |
| 4 · Tool | Action row | "Open in Jam" at that record's revision | Nothing in the viewer |
| — · Record | "Technical details" (collapsed) | Type ID, record key, digest, byte size, the extension that declared the type and the contract version | Already loaded |

A diagram step can show a small thumbnail of its recorded output. Selecting the thumbnail opens the exact source visit, including when a parent displays an image from its child. Full-size images and model files load on inspection.

## The visit view

A new route, `#/run/<run>/visit/<n>`, gives each visit its own address. It's the place the person asked for, and the link an agent hands them after finishing a step.

Contents, top to bottom:

1. **Header.** Breadcrumbs for nested runs, then "Generate · attempt 3 of 3", the visit's status chip, `visit #5`, its duration and owner. Previous and next arrows step between attempts of the same step, not between visits of the run, so a reader can follow one step's iterations.
2. **Why this attempt.** Shown from attempt 2 onward. It's one line naming the visit that sent the run back: "Compare (attempt 2) reported **regenerate**". If that visit published a short note, the line adds its first sentence: "Left horn missing." The line links to that visit. It answers "why is there a third one?" before the reader asks.
3. **Stage.** The headline attachment, large. That's the first attachment the visit *made*, in publication order. If it made none, use the first supplied or reviewed attachment in publication order. A model shows its preview still while its GLB loads, then the rotatable model in its place. A failed read keeps the still and offers **Try again**. A labelled image group is a strip with captions. Text is set in a bounded, scrollable monospace block.
4. **Attempt strip.** One small tile per attempt of this step, each with its outcome underneath. The current tile is highlighted. On a step's first attempt the strip is hidden.
5. **Compare with attempt N−1.** A toggle under the stage. It shows two images side by side with the same captions, two models on a shared orbit camera, or a line diff for text. It's disabled with a reason when the other side has no attachment of the same type, or its bytes are unavailable.
6. **Other attachments.** Each remaining one is a card at level 2. They're grouped under *Made here*, *Supplied* and *Reviewed here*, and each *Reviewed* card links to the visit that made it.
7. **Facts.** Outcome and route taken, the type's facts from the publication's labels (e.g. "9.8k triangles · 2 materials"), and waits and check failures as on today's visit rows.
8. **Actions.** "Open in Jam", when the extension is enabled and its origin is reachable from this device.
9. **Technical details**, collapsed (level "Record" above).

**Desktop.** The visit view replaces the diagram column, so the stage gets the wide side, and the inspector column holds items 6–9. Back returns to the diagram with that step still selected. Esc does the same.

**Phone.** The visit view is a full page. Bottom sheets are too short for a model. The stage sits on top at about 55% of the viewport height, with the attempt strip and Compare beneath it, and the rest scrolls below. A 3D model loads and shows on its own but stays inert to touch until the reader taps **Tap to rotate**. After that, one finger orbits, two fingers zoom, and a **Done** pill returns scrolling to the page, so the page can never get stuck inside the canvas. On a narrow screen, compare stacks the two sides vertically with one shared camera. The step sheet (today's bottom sheet) adds level-1 descriptions and an **Open attempt 3** button.

**Keyboard and screen readers.** Every attachment has its title as alt text. The 3D canvas gets arrow-key orbit, +/− zoom and a Reset button, and its label is the title plus "3D model". Arrow keys move between attempts when the strip has focus. Focus returns to the originating visit row on Back.

## Reruns

- The diagram node shows the visit count (as today) and the paperclip count for the latest attempt.
- The step inspector lists attempts newest first, each with its outcome and level-1 attachment titles. **Open attempt 3** sits at the top.
- Replaced visits (superseded by a workflow edit) keep their attachments, which stay hidden behind the existing "Show replaced visits" toggle. When shown, they're dimmed and labelled *replaced*, and they're never chosen as the default compare side.
- Each attempt shows its own bytes, even if the working file on disk was overwritten since. The architecture guarantees this. The design makes it legible: the technical details give the digest, and compare labels say "attempt 2", never "previous file".

## Nested calls

A call or fork visit shows what came back from its children, so a batch reads as a gallery and not as a list of run IDs.

- The parent's visit view replaces the stage with a **grid of children**. Each tile shows the child's headline attachment, its label, its status chip and attempt count, e.g. "Moss imp · accepted · 2 attempts". Tiles are in item order. Filter chips above the grid show *All 6 · Accepted 4 · In progress 1 · Waiting 1*, along with progress: "4 of 6 returned".
- A tile opens the visit in the child run that made the attachment, not the child run's overview. The breadcrumbs show the path back. A child still in progress shows its latest attempt's headline with a dashed border and the label "attempt 2 · in progress". It never looks returned.
- Fork branches are labelled by branch name. One branch's attachments never appear under another branch.
- If several visits in a child reference the same record (Generate made it, Compare reviewed it), the parent shows it once and links to the visit that made it. The *Reviewed by* references sit under the tile's details.
- A run card in the list counts attachments across the tree (`📎 12`), and clicking it lands on the run page as today.
- On the run page, open work keeps the Now band above the diagram, with its actions. Once nothing is open, the band is gone and the diagram starts right under the title row. The newest published thumbnail becomes one compact link beside the run's status chip. It shows the thumbnail, the label and a chevron, and it opens the exact attempt that published it. With nothing published there is no link. How the run started, when it began and ended, and its last step sit behind the clock control in the title row.

## When something is missing

A missing piece never leaves a blank and never shows other bytes in its place. Each state names what is missing and what still works. "Unavailable" is grey text in place of the preview. Amber is used only when something broke.

| Situation | Reader sees | Tone |
| --- | --- | --- |
| Jam not enabled in this project, removed after the run, or its contract version unknown | The same title, type label and preview, from the recorded presentation. "Open in Jam" disappears. Technical details say "Jam extension not enabled here; recorded with jam/model v1". | Neutral. Nothing to fix to *read* the run. |
| Tool origin not reachable from this device (a phone through a proxy) | The action is omitted. The technical details say why. | Neutral |
| Bytes pruned | Level-1 description stays. In place of the preview: "Stored file no longer kept: model.glb · 4.1 MB". The digest is in the details. Compare is disabled with this reason. | Neutral |
| Bytes fail their digest check | "Stored file is damaged and is not shown." The rest of the visit still renders. | Amber |
| Format can't be previewed, or file over the preview limit | A file card with the name, format and size, e.g. "180 MB is over the 50 MB preview limit". "Open in Jam" stays if available. | Neutral |
| Model loads but fails to render | The preview still stays on screen, with "This model couldn't be displayed: missing texture buffer" under it. | Amber |
| Run predates extensions, or step published nothing | No paperclip and no attachment sections. The visit view shows outcome, route and facts, as today's visit rows do. | Nothing to say |
| Viewer offline | The existing "Offline" indicator. Previews already loaded stay. Unloaded ones say "Reconnect to load". | Existing |

## A use that has nothing to do with Jam

A test tool ships the `test-report` extension from the architecture doc. A project's workflow loops *Run tests* (a mechanical check) → *Fix* (agent) → *Run tests*. In this example the check publishes two records: a bounded text summary and a JUnit file descriptor.

- The *Run tests* node shows `📎 2` for the two distinct records from its latest attempt.
- Attempt 2's visit view shows the failure text on the stage, plus a file card: "junit.xml · 48 KB · not previewable".
- **Compare with attempt 1** shows a line diff: one failure fixed, one still failing.
- The *Fix* visit has no attachments and looks the way it does today.

Nothing in that experience is Jam-shaped, so the generic host covers this case alone. The mockup's "Test report" scenario shows it.

## Jam as the first consumer

The [first slice](../extensions.md#first-implementation-slice-and-acceptance) keeps verdicts in Jam's catalog and limits overmAInd to host-owned presentations. Within that, Jam adds:

- **Types.** `jam/concept` (image), `jam/turnaround` (labelled image group: Front, Side, Back), `jam/model` (GLB plus a preview still), and a comparison sheet for the mesh check (labelled image group: Concept, Front, Left, Back, Right).
- **Facts as labels.** Triangles, materials, texture memory, provider. Jam already measures these per step record (`Metrics`).
- **Open in Jam.** Goes to that record's revision in the catalog. If a review is pending, it goes to the review itself, so "go decide" is one click from the visit.
- **Published notes.** When a check sends the run back, the comparison publishes a one-sentence note, which feeds the "Why this attempt" line.

**The demo case.** A person supplies a wooden chest concept, and the run waits while they review it in Jam. Visit #1 (*Review concept*) shows the concept under **Supplied**, never *Made here*. Its header shows overmAInd's own wait ("A person reviews the supplied concept in the Jam catalog") with **Open review in Jam**. The viewer doesn't copy "pending" into a label, because the verdict is Jam's and a copied label would go stale the moment the person decides. When the run continues, the first *Generate mesh* visit lists the same concept under *Supplied*, and the mesh it makes under *Made here*. The mockup's first scenario, "Jam · supplied concept pending review", shows it.

Clay, wireframe, texture inspection and verdicts stay in the catalog behind **Open in Jam**. They'd need a custom-renderer capability, which the architecture deliberately leaves for later.

## What a developer or agent does

### Tool author: adding a capability (Jam adapter, test reporter)

1. **Declare types.** The tool ships a manifest with the type IDs, a human `label` per type and the presentations each may use (format in [extensions.md](../extensions.md#one-extension-point-to-start)). Its setup command adds the one project entry. Labels are what readers see, so write "3D model", not "GLB asset".
2. **Choose a headline.** Publish attachments in reading order. The first *made* attachment is the stage. For a model, publish a preview still before the GLB. Without it, the reader sees a file card until they press Rotate.
3. **Write titles for people.** "Lantern sprite mesh", not `mesh_v3_final.glb`. Titles and labels are public to every viewer, so leave out prompts, paths and raw provider output.
4. **Stage from the tool's own command.** The tool builds the publication manifest from its own record and calls `overmaind artifacts stage --manifest @… --json`. Then it prints the finished `overmaind done … --publication RECEIPT` line for the agent to run. The tool's skill says this in one line, so the agent never assembles paths or digests by hand. Staging output should say "Attach this receipt with done or wait to make it visible", because an agent that has staged can easily believe it has published.
5. **Check what a reader will see before shipping.** See the dev loop below.

**Dev loop.** These are proposed commands. The first two belong to the initial contract. The sandbox is a later proposal.

- `overmaind extensions list` shows enabled capabilities, each type's label and presentations, and any conflict or unknown version, with the fix.
- `overmaind artifacts stage … --dry-run` prints the reader's level-1 card in the terminal without staging anything, e.g. "Lantern sprite mesh · 3D model · GLB · 4.1 MB · preview still available". It also warns about likely mistakes: no preview still for a model, a title that looks like a filename, a file over the preview limit.
- `overmaind viewer --try <receipt>` opens a scratch visit page showing that staged publication in every reader state: normal, compare, extension not enabled, bytes missing, phone width. It does this without touching any run. It's the state sheet in the mockup, filled with the author's own data.

### Agent following a step

- `done … --publication RECEIPT` refuses a bad receipt with `error:` and `fix:` lines, in the same style as Jam's CLI. Examples: "receipt was staged for another project — stage again from this checkout" or "receipt already attached to visit #3 with different bytes". Nothing is recorded on refusal.
- On success, `done` returns the attachment summary and, if a viewer is running, the visit's address. The agent hands that link to the person: "Attempt 3 of Generate is ready to look at: http://127.0.0.1:4317/#/run/…/visit/5". That one link is the whole point of this design.
- A step's Markdown keeps saying what to publish in ordinary prose ("Publish the mesh with its preview"). Steps need no new syntax, and a workflow with no extensions runs unchanged.

### Workflow author

Nothing is required. A step that should publish says so in its instructions. The workflow page doesn't change in v1. Later, a step inspector could list the attachment types its past visits published ("Usually attaches: 3D model"), learned from history and never declared.

## Delivery scope

The initial design covers visit links, immutable attachments, image and model inspection, publication during a wait, and an external review link. Labels describe the evidence at the time of the visit. Jam owns the current verdict. Revision comparison, the batch gallery and the developer sandbox in the mockup illustrate later work. The architecture specifies how ownership, count semantics, size limits and device-specific links work in the [reader and author contract](../extensions.md#reader-and-author-contract).

## Released vs designed

| Thing | Status |
| --- | --- |
| Visit rows, outcomes, routes, waits, replaced visits, nested-run breadcrumbs, desktop inspector, phone bottom sheet and tabs | **Released** in 0.4.0 |
| Attachments, the visit view and its address, the ladder, attempt strip, compare, child grid, missing-state table, extension types, `stage`, receipts, dry run, try page | **Design only** |
| Jam catalog, its viewers, reviews and measured metrics | **Released in Jam** (furanku-skills), not connected to overmAInd |
