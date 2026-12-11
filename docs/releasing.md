# Releasing overmAInd

The package manifest supplies the version for the CLI and both skill packages. Ship the same version under a matching annotated Git tag and GitHub Release. Choose a patch version for compatible fixes, a minor version for new behavior, and document any compatibility changes explicitly while the major version is zero. Keep published tags fixed.

1. Start with a clean checkout and fetch all release tags and their history. Use Node.js 24+ and npm. Run `npm version VERSION --no-git-tag-version` to update the manifest and shrinkwrap. Update the install examples and release notes.
2. Run `npm ci` and `npm run verify:release` for the unit, packaging, and historical upgrade checks. The two installed skills embed identical runtime archives and the release packages ship npm shrinkwraps. Its `test:upgrade` stage upgrades each reachable earlier stable release directly to the candidate. A targeted reproduction accepts one or more tags after `--`. The test uses each historical CLI to create a waiting run and checks its claim, history, loop, and final output after upgrading. If the run format changes, add tests for its migration, rollback on failure, and refusal by older supported clients.
3. Review the diff, including the two bundled skill archives. Commit and push the verified tree. Create the annotated `vVERSION` tag on that commit. Publish the release with `gh release create vVERSION --verify-tag`, attaching the versioned CLI and skills archives and their `SHA256SUMS`. Include upgrade and rollback details for users.
4. In a fresh project, install the tagged skill from GitHub and check its bundled CLI version. Install the standalone release archive in a clean npm prefix and check the same version.

Storage format numbers cover the SQL tables and the session JSON. Increment the format when a prior guarded binary could misinterpret or overwrite the new representation. Check compatibility under the writer lock and migrate inside the existing transaction. Viewers and inspection commands must also read a compatible snapshot. A release that changes the layout must specify how to restore a consistent database backup before running an older incompatible binary.

## Upgrading to 0.22.0

0.22.0 changes run storage to format 4. Stop every overmAInd process that uses the state directory, including the viewer and agents running an older skill-bundled CLI, and back up the complete state directory as described under **Upgrading to 0.4.0**. Install the matching CLI and skills, then restart the viewer. The first write or `overmaind migrate` upgrades a project's database to format 4. Existing visits, claims, pending reviews and recorded answers carry over.

A review wait now records the publications it asks about. When a candidate changes after its review was asked, the agent can attach the corrected publication and ask about it alone with `wait --review KIND --review-publication RECEIPT`; repeat the flag to ask about several. The person then judges only the selected items, and earlier publications stay in the visit's history without needing a verdict. Without the flag a review asks about every reviewable publication attached at that moment, as before. A review asked before the upgrade keeps using its visit's attachments until it is answered or replaced.

Releases 0.2.0 through 0.21.0 refuse format 4, because they would ask about every publication on the visit; 0.1.0 has no such check and must not be pointed at upgraded state. To roll back, stop overmAInd, move the upgraded state directory aside, restore the whole pre-upgrade backup and matching workflow definitions, and then start the earlier CLI or viewer. Keep the directory you moved aside to retain the work done since the upgrade.

## Upgrading to 0.21.0

Install the matching CLI and skills, then restart the viewer. Storage format and claims are unchanged. A decision in the viewer now takes two steps: the person chooses an outcome, then sends it, so a click on an outcome or a key on a focused button no longer answers. Until the step after an answer finishes, the person can change it from the answered visit, and an agent can relay a change with `answer RUN VISIT --change --outcome NAME --relay WHERE`. The visits the earlier answer led to are set aside, an agent holding one is told so on its next command, and the visit keeps the earlier answer under `answer.replaces`. A review's verdicts cannot be changed this way. Rolling back to 0.20.1 keeps every run readable; it shows the latest answer and ignores `replaces`.

## Upgrading to 0.20.1

Install the matching CLI and skills, then restart the viewer. Storage format and claims are unchanged. Before 0.20.1, a visit still open when its step was reworded took the new wording but kept a record of the old one, so the next edit to any workflow in the project set that visit aside as changed work, with the visits after it and the runs it called. 0.20.1 records the new wording, and on the first edit after upgrading it repairs live visits that took a rewording this way, so they stand. Work already set aside stays in the history; continue those runs from where they now are. Rolling back to 0.20.0 keeps every run readable and brings the problem back.

## Upgrading to 0.20.0

Install the matching CLI and skills, then restart the viewer. Storage, claims and runs are unchanged. A review kind can set `"items": "publications"` so that each publication is one item with one verdict, its files shown as views. Earlier releases ignore the field and judge each file, so a manifest that sets it works on both. When a project enables a manifest that sets it, a review already waiting changes from one item per file to one item per publication: reload a viewer page opened before, and an agent relaying verdicts with the old item IDs is told the current ones. Answers already given keep their verdicts and labels. Rolling back to 0.19.0 judges each file again.

## Upgrading to 0.19.0

Install the matching CLI and skills, then restart the viewer. Storage, claims and runs are unchanged. A question can show MP4 and WebM clips with `![caption](clip.mp4)`, and a result type that lists the new `video` presentation has its MP4 and WebM artifacts played on the visit and judged as review items. Files a question shows are no longer review items: a review asked with a question that shows files has fewer items after the upgrade. A viewer page loaded before the restart, or an agent relaying verdicts that include such a file, gets "Judge only the items on this step"; reload the page, or relay verdicts for the listed items only. Rolling back to 0.18.1 keeps every run readable: it offers clips as downloads and shows a clip in a question as its caption in brackets.

## Upgrading to 0.18.1

Install the matching CLI and skills, then restart the viewer. Nothing else changed: the review's row for marking the items left shows its buttons instead of their names as text.

## Upgrading to 0.18.0

Install the matching CLI and skills, then restart the viewer. Storage, claims and runs are unchanged. A review kind's verdict may carry a `note` saying what choosing it does. 0.17.1 and earlier ignore it, so a manifest with notes works on both. The viewer redraws reviews: one item large, a strip of every item, a side-by-side grid and a full-screen view, with arrow and number keys. Escape now closes an open picture or leaves a text field instead of leaving the page.

## Upgrading to 0.17.1

Install the matching CLI and skills. Storage, claims and runs are unchanged. A review kind's decide command also receives `answeredIn` (`viewer` or `relay`) and `relay`, where a relayed answer was given. Commands that ignore unknown fields are unaffected.

## Upgrading to 0.17.0

Install the matching CLI and skills, then restart the viewer. Storage, claims and runs are unchanged. A question can also show a self-contained GLB model, which the viewer draws in its 3D viewer, and WAV, MP3 or Ogg audio, which it plays. Rolling back to 0.16.0 keeps every run readable; 0.16.0 shows each model or sound in a question as its caption in brackets.

## Upgrading to 0.16.0

Install the matching CLI and skills, then restart the viewer. Storage, claims and runs are unchanged. `wait --question` publishes the PNG, JPEG and WebP images its Markdown names as `![caption](path)`, relative to the question file and inside the project, and the viewer draws them in the question. They are attached to the visit with the new relation `shown`, and the stored question names them as `figure:` references. A decision is now answered with one button per outcome. Rolling back to 0.15.0 keeps every run readable: 0.15.0 lists question images among the visit's results and shows each one in the question as its caption in brackets.

## Upgrading to 0.15.0

Install the matching CLI and skills, then restart the viewer. Storage, claims and runs are unchanged. Result types can list the `audio` presentation: WAV, MP3 and Ogg artifacts are checked by their file signature when published and the viewer plays them, including as review items. A publication staged by 0.14.x keeps its recorded media types, so audio it stored as a download stays a download. Rolling back to 0.14.1 keeps every run readable. 0.14.1 offers audio published by 0.15.0 as a download, and audio it publishes itself is stored as a download.

## Upgrading to 0.14.1

Install the matching CLI and skills. Storage, claims and runs are as in 0.14.0. `wait --review` now also prints the items it asks about with their IDs, for agents that relay a review. A review kind's `decide` arguments that start with `./` or `../` now resolve against the manifest's folder instead of the project root; such a path must stay inside the project. A manifest that relied on 0.14.0 resolving `./` from the project root should name the path without `./` or relative to the manifest. 0.14.0 runs manifest-relative commands from the project root, so a tool that ships them needs 0.14.1.

## Upgrading to 0.14.0

Install the matching CLI and skills, then restart the viewer. Run storage remains format 3; nothing is migrated and claims stay valid. Extensions can declare review kinds with the `reviews/v1` capability, and `wait --review KIND` asks a person to judge each published item. The kind and the verdicts are new optional fields on the wait and the answer. Older CLIs and viewers ignore them: 0.13.0 lists the capability as unsupported, cannot ask or record a review, and shows a review wait as a plain decision. Upgrade the viewer with the CLI before a workflow uses `--review`. Rolling back to 0.13.0 keeps every run readable; answer open reviews by having an agent relay them after upgrading again.

## Upgrading to 0.13.0

Install the matching CLI and skills, then restart the viewer. Run storage remains format 3 and outstanding visit claims stay valid. Live edits change in two ways when a run next advances. Rewording a step's title or instructions no longer makes its visits stale: finished visits stand, and open visits keep their claim and show the new text. A real change to a step that repeats in a loop restarts only its latest round; earlier rounds and the child runs they called stay live. Runs that an older CLI already reconciled keep the visits it set aside. With mixed versions, an older CLI still treats a reworded step as changed and sets its visits aside, so upgrade every agent that advances a run before relying on rewording. `validate` now rejects `$steps.NAME` bindings that a route reaches before NAME runs; loading and running workflows is unchanged, so runs already under way continue. Option values may start with `-`, as in `--claim -abc`.

Decisions: `wait --question` stores the question on the wait, and a person's answer is stored on the visit, both as new optional fields in the session JSON. Nothing is migrated and runs paused on an earlier release keep their claims; an `--approval` wait recorded by an older CLI can be answered in the new viewer, with its reason as the question. An older CLI cannot ask a question or record an answer, and an older viewer shows a decision without its question or answer form, so upgrade the viewer together with the CLI. The viewer now accepts one kind of POST, answering a decision, guarded by a token in the page it served; every other request stays read-only. Install the matching skills: the run skill teaches agents to ask with `--question` and pass on answers with `answer --relay`.

Rolling back to 0.12.0 keeps every run readable and every claim valid. Recorded questions and answers stay in the run but 0.12.0 neither shows nor records them, so answer open decisions in a matching viewer or tell the agent instead. On its next advance, 0.12.0 sets aside visits of a step that was only reworded, as it did before.

## Upgrading to 0.12.0

Install the matching CLI and skills, then restart the viewer. Run storage remains format 3, and nothing is migrated. The viewer now lists the runs of every git worktree of its project's repository, each tagged with its worktree's branch; it reads their run databases read-only. A run of another worktree opens with the workflow it recorded. Rolling back to 0.11.0 only hides those runs again.

## Upgrading to 0.11.0

Install the matching CLI and skills, then restart the viewer. Run storage remains format 3.

Reusable steps can declare `inputs`, and an optional `icon` and `iconColor` for the viewer. Existing files without those fields use their existing bindings. Adding or changing an icon leaves workflow revisions and visit signatures unchanged. When declared inputs match a caller's existing bindings, adding the declaration or changing its descriptions preserves outstanding visit claims. The `$first` binding reads the first completed visit on the run's active path. Restore compatible Markdown definitions before rolling back to a CLI that cannot use new fields or bindings.

## Upgrading to 0.10.0

Install the matching CLI and skills, then restart the viewer. Run state and visit claims use the existing storage format. Workflow authors can add icons, categories, visibility, and input-based start selection. Older CLIs cannot read workflow files using these new fields. To roll back, restore compatible Markdown definitions before resuming with an older CLI.

## Upgrading to 0.9.0

Install the matching CLI and skills and restart the viewer. Run names are an optional field on individual run records in format 3. Older 0.8.x clients preserve them when advancing, and unnamed records still display their workflow title. Use `rename RUN "Name"` on an existing run at any point. Its ID, visits, outputs and claims stay valid.

## Upgrading to 0.8.0

Install matching CLI and skills, then restart the viewer to enable automatic previews on model visits. Existing runs, claims and publications use the same storage format as 0.7.x. Producers can link a verified historical result to its completed visit using the new CLI. Install 0.8.0 or later wherever a producer uses this command. Earlier 0.7.x clients can read the resulting attachments.

## Upgrading to 0.7.0

Install matching CLI and skills, then restart the viewer. This release adds an optional approval or processing marker to wait records. Existing waits, claims, and handoffs keep their meaning. The storage format remains 3. A 0.5.x or 0.6.x client treats a marked approval as a normal wait and can resume it. Use 0.7.0 or later to issue `wait --approval` or `wait --processing` and display those distinctions.

## Upgrading to 0.6.0

Install the matching CLI and skills and restart the viewer. Releases 0.5.0, 0.5.1, and 0.6.0 share storage format 3. You can switch between those versions with existing runs and visit claims intact. For installations older than 0.5.0, follow the backup and migration instructions below.

## Upgrading to 0.5.0

Stop processes that write to the project, stop the viewer, and back up the complete state directory as described below. Install matching CLI and skill versions. The next write or `overmaind migrate` adds storage for immutable publications, images and thumbnails. They live inside SQLite and are included in the same backup. Existing waits and claims carry over. Restart the viewer to load the new UI. A review tool that was waiting before this upgrade needs to associate its existing decision with that visit through its own integration.

Versions 0.2.0 through 0.4.0 refuse storage format 3. For rollback, stop the new processes, move the new state aside and restore the whole pre-upgrade backup before installing an earlier version. Restore matching workflow definitions. Preserve the newer state if it contains subsequent work.

## Upgrading to 0.4.0

Stop all overmAInd processes that use the state directory, including agents with older skill-bundled CLIs. Copy the full state directory to a private backup, including any SQLite sidecar files. The directory is `$OVERMAIND_STATE_DIR` when configured, otherwise `$XDG_STATE_HOME/overmaind`, defaulting to `~/.local/state/overmaind`. A copy of the complete directory covers all its projects and preserves visit claims. Keep the matching workflow Markdown in version control.

The first successful write upgrades each project's database to format 2. To roll back, stop the processes again, move the current state directory aside, restore the complete backup to its original location, and reinstall the previous CLI and skills. Restore compatible workflow definitions before resuming. Runs and changes since the backup remain in the directory you moved aside. Versions 0.2.0 through 0.3.0 refuse format 2. Version 0.1.0 lacks this guard and must only be used with compatible, restored data.

## Adding a storage migration

A release may keep the same storage format. When the representation changes, append one module in `src/migrations/` for the transition from format N to N+1. Register it in numeric order. Set `readsPrevious` according to whether the current read paths can interpret the previous representation without conversion. Include JSON values and their meaning in this decision. If inspection requires conversion, the CLI and viewer direct the user to `overmaind migrate`.

Use SQL and synchronous data transformations on the supplied connection. Each migration must leave the data in the form expected by its successor. Preserve identities, child relationships, ownership, and completed results. Allow any failed invariant to throw. The runner acquires the SQLite writer lock before checking the saved version, runs every pending step in order, and records the markers inside the same transaction. The first state-changing command commits the entire chain together with its own operation. An explicit `overmaind migrate` commits just the chain.

Add a regression using representative old data whenever a new format ships. Exercise direct upgrade from the oldest supported format, failure in a later step, retry after rollback, and an already-current database. A binary older than v0.2.0 has no future-format check. Account for it before the first incompatible layout change.
