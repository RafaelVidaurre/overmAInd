# AgentFlow audit

AgentFlow 0.2.4 checks whether every step is reachable and shows which prerequisites block each ready-work decision. Both behaviors are relevant to overmAInd. Its graph can also expose several independent steps at once. The initial overmAInd pilot joined an ordered set of child runs. The current runtime adds an explicit fork and a bounded per-item call. [Upstream revision][pin] · [overmAInd scope](../scope.md) · [Batch workflow](../../.overmaind/workflows/editorial/batch.md)

## What ships

| Surface | Behavior at the audited revision |
| --- | --- |
| Authoring and discovery | `create` scaffolds a linear flow or imports DeepSeek-compatible graph JSON. Each flow has a master Markdown document and per-node workspaces. `flow.json` supplies the topology. On load, disk Markdown supplies current instructions. `render` refreshes generated structure when the structure signature changes. `list` summarizes flow progress. `read --json` returns the master text, ordered step contents and relative paths, and a logic contract. [CLI authoring and reading][author] · [Document loading and rendering][docs] |
| Validation and evaluation | `validate` checks IDs, edge endpoints, duplicates, self-edges, input and output presence, gate arity, branch handles and reachability from an input. Multi-node cycles pass structural validation. `evaluate --values` gives a stateless diagnostic. IF/ELSE, AND, OR, NOT, NAND, NOR, XOR and XNOR use `truthy`, `falsy` or `nonEmpty` on whole results or selected fields. XOR uses odd parity. [Validator][validation] · [Gate semantics][logic] · [Diagnostic command][diagnostic] |
| Execution and observation | The harness performs agent, mapAgent and output work. A mapAgent is one executable node with one completion. Input, condition and merge resolve automatically. `next --json` gives all ready IDs, relative Markdown paths, fingerprints, waits, skipped nodes, gates and edge states. The agent reads those files. `done` accepts JSON evidence, recompiles and prints the next work as text. `status` also recompiles and writes state. [Runtime][engine] · [CLI work and observation][commands] |
| Editing and recovery | Studio increments revisions on changed step instructions and semantic graph edits. Fingerprints include a node and its ancestors. Studio reconciliation keeps matching results and recomputes routes. `result` replaces a result and invalidates descendants. `undo` clears the node and descendants. `delete --yes` moves the entire flow to trash. One mutable `state.json` belongs to each definition. The CLI has no separate run identity or ordered visit history. [Studio edits][studioedit] · [Reconciliation and correction][edits] · [Storage][storage] · [Archive][archive] |
| Studio and installations | The localhost HTTP/SSE canvas includes workflow creation, graph and instruction editing, layout, validation, evaluation, done/undo, a document rail, English and Chinese UI, and runtime overlays. Draft saves allow disconnected nodes and under-connected gates during construction. The shell and PowerShell installers distribute the CLI and skill for ZCode, Claude Code and Codex. `doctor` checks the Node version, Studio assets and skill installation paths. The optional Electron pet polls Studio for status. Its display preferences live separately. [Studio server][studio] · [Canvas][canvas] · [Installer][install] · [Pet runtime][pet] |

## What the public entry points did

The local checkout matched upstream HEAD `25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2`. On Node 26.8.1, all four CLI and three Studio HTTP tests passed via `node --test test/*.test.mjs`, and `npm run check` passed. The CLI probes below used isolated temporary roots. The audit covered the installer, browser UI and Electron pet through source review. It did not exercise installation, browser gestures or the separate Electron size regression. [CLI tests][clitests] · [Studio tests][studiotests] · [Package scripts][package] · [Pet regression][pettest]

- **Acyclic join.** Removing the shipped demo’s Fix → Check edge allowed Check and Audit to start together. Publish finished first, then Audit passed, then Deliver became ready. After Deliver completed, Fix was correctly skipped, but text `next` still suggested checking for blocked work. Its completion count includes the skipped executable. A caller benefits from an explicit finished state. [Demo][demo] · [Join evaluation][engine] · [Completion reporting][commands] · [Progress calculation][edits]
- **Repeated visits.** In the unmodified demo, a failed Check exposed Fix. Completing Fix and a passing Audit left zero ready steps. A separate run in which both checks passed also stopped after Publish, before Deliver. The compiler traverses the stored node sequence once for a cyclic graph and retains a done set keyed by node ID. overmAInd issues a new visit ID each time a route returns to a step and records each completion in order. [Demo][demo] · [Node ordering][ordering] · [Compiler][engine] · [Local visit tests](../../test/cli.test.mjs)
- **External edits.** After `next`, editing the active `STEP.md` changed the instructions returned by `read --json`. A submission carrying the old revision still succeeded. A direct disk edit does not increment the stored revision, and the freshness check returns immediately for an equal revision. overmAInd’s [live-edit decision](../adr/0001-active-runs-follow-workflow-edits.md) covers precisely this editing path. [Document loading][docs] · [Freshness check][edits]
- **Machine-readable discovery.** `af list --json` returned human-readable text. The dispatcher passes positional arguments first, while the list handler expects options first, so that handler also misses `--root`. The functional CLI tests discover IDs through the filesystem and miss this case. [List handler][author] · [Dispatcher][dispatch] · [CLI tests][clitests]

## Decisions for overmAInd

1. **Validate reachability.** The original validator accepted Build → Publish even when it stranded Review. The compiler now walks routes and fallthrough from the first step; loops remain legal. [Markdown compiler](../../src/markdown.ts)
2. **Make concurrency an author choice.** A named fork joins independent child workflows. A per-item call accepts a parallel width and returns outputs in input order. CLI race tests cover out-of-order completion, exclusive ownership, and loops on one branch. [CLI coverage](../../test/cli.test.mjs)
3. **Keep the viewer read-only.** Render the authored graph, active branches, waits and ordered visits from local run records. Markdown remains the editor. A separate topology file, desktop pet, and provider-specific agent installer add little to the agreed scope. [Product scope](../scope.md)

[pin]: https://github.com/kanghelyu/agent-flow/tree/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2
[author]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/bin/af.mjs#L120-L232
[docs]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/lib/document-workflow.js#L299-L395
[validation]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/lib/flow-validation.js#L14-L124
[logic]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/lib/logic-semantics.js#L34-L159
[diagnostic]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/bin/af.mjs#L234-L264
[engine]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/lib/execution-runtime.mjs#L216-L408
[commands]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/bin/af.mjs#L266-L395
[studioedit]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/studio/server.mjs#L426-L449
[edits]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/lib/execution-runtime.mjs#L410-L521
[storage]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/lib/flow-service.mjs#L23-L61
[archive]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/bin/af.mjs#L426-L440
[studio]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/studio/server.mjs#L203-L652
[canvas]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/studio/index.html
[install]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/INSTALL.md
[pet]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/RUNTIME.md
[clitests]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/test/cli.test.mjs
[studiotests]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/test/studio.test.mjs
[package]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/package.json
[pettest]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/studio-pet/scripts/pet-size-regression.mjs
[demo]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/examples/logic-gate-demo-en.json
[ordering]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/lib/document-workflow.js#L38-L79
[dispatch]: https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/bin/af.mjs#L494-L525
