# Workflow references for overmAInd

## AgentFlow

An agent asks `af next` for ready work, reads a step’s Markdown, performs it in its own session, and submits a result with `af done`. The shipped example asks the agent to run tests and return a Boolean field named `passed`. The gate reads that field and selects either Publish or Fix. The graph routes Fix back to Check. The engine can verify which route follows from the reported value. The agent supplies the underlying test result. [CLI contract](https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/README.md#L159-L168) · [Example graph](https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/examples/logic-gate-demo-en.json) · [Gate evaluation](https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/lib/execution-runtime.mjs#L311-L367)

Markdown carries the instructions. The loader requires `flow.json` for the graph, then reads the master document and overlays each step’s disk content. The renderer regenerates the marked structure section from the graph. That distinction matters for a CLI where editing Markdown must change the executable routes. [Flow loader](https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/lib/flow-service.mjs#L27-L38) · [Document synchronization](https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/lib/document-workflow.js#L299-L357)

AgentFlow has no built-in step for calling a separate workflow. Within one workflow, a condition can select a field from an upstream result. Its example reads the `passed` field from a test result to select a branch. [Supported step types](https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/lib/flow-validation.js#L4-L29) · [Example graph](https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/examples/logic-gate-demo-en.json)

## Beads formulas

The Beads release formula declares a GitHub Actions gate for `release.yml`. Four verification steps depend on `await-ci`, and local installation depends on all four. A formula step’s separate `condition` field filters steps at instantiation using input variables. The CI gate represents an outstanding wait during the run. [Release formula](https://github.com/gastownhall/beads/blob/c9d5848a9f844883f269ec59442bb95a0fdc5311/.beads/formulas/beads-release.formula.toml#L608-L760) · [Condition evaluator](https://github.com/gastownhall/beads/blob/c9d5848a9f844883f269ec59442bb95a0fdc5311/internal/formula/stepcondition.go#L1-L10) · [Gate semantics](https://github.com/gastownhall/beads/blob/c9d5848a9f844883f269ec59442bb95a0fdc5311/docs/workflows/formulas.md#gates)

A step can name an expansion formula and override its variables. During cooking, Beads replaces that step with the template’s steps, propagates its prerequisites to the expansion roots, and recursively resolves nested expansions. This is a concrete model for reuse when the full graph can be assembled before work starts. [Cook pipeline](https://github.com/gastownhall/beads/blob/c9d5848a9f844883f269ec59442bb95a0fdc5311/cmd/bd/cook.go#L189-L203) · [Inline expansion](https://github.com/gastownhall/beads/blob/c9d5848a9f844883f269ec59442bb95a0fdc5311/internal/formula/expand.go#L514-L576)

## The agent-facing CLI

AgentFlow assigns each step a Markdown path inside its workflow. Its validator accepts an agent node that produces a result and a separate condition node that evaluates it. The shipped IF/ELSE example branches on a Boolean field. I exercised that example with the CLI from revision `25cb3f0` in a temporary directory. After `check` reported `passed: false`, `fix` became ready. Completing `fix` and then the independent `audit` with `secure: true` left no ready work. Although the example contains a route from `fix` back to `check`, this run never offered a second visit to `check`. [Step paths](https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/lib/document-workflow.js#L140-L159) · [Shipped graph](https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/examples/logic-gate-demo-en.json)

AgentFlow’s `next --json` includes ready step IDs and Markdown paths, the revision, and blocked or skipped work. `done` records the result, resolves gates and prints ready steps as text. If nothing is ready, it suggests inspecting status. Project commands described by a step are performed by the agent. [CLI handlers](https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/bin/af.mjs#L260-L338) · [Execution model](https://github.com/kanghelyu/agent-flow#execution-model)

## Edits during a run

AgentFlow applies a saved graph revision to the current execution. It compares each step and its upstream graph across revisions, keeps completion and results for unchanged steps, and recomputes routes. An agent submitting against an older revision can finish if its execution fingerprint still matches. [Fingerprint calculation](https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/lib/execution-runtime.mjs#L64-L80) · [Completion check and reconciliation](https://github.com/kanghelyu/agent-flow/blob/25cb3f06fcaa8accf2c82a63ca5f6f6179a9d1c2/lib/execution-runtime.mjs#L427-L515)

Beads creates issues and dependencies when a formula is instantiated. A later formula edit takes effect on a fresh instance. An existing instance keeps its own issues, including steps nobody has started. [Molecule lifecycle](https://github.com/gastownhall/beads/blob/c9d5848a9f844883f269ec59442bb95a0fdc5311/docs/workflows/molecules.md) · [Pour implementation](https://github.com/gastownhall/beads/blob/c9d5848a9f844883f269ec59442bb95a0fdc5311/cmd/bd/pour.go#L195-L216)

## Proposals for overmAInd

- Test what Markdown-first means with one edit. If an author changes a route in Markdown, can they start a fresh run and see it take the new route?
- Use a real project workflow to decide who supplies each condition result. An agent could report a judgment. A mechanical check could run through the CLI or supply a result from an existing project tool.
- Use the same example to decide what a parent workflow needs to know when a child finishes. Completion alone may be enough, or the parent may need a result to choose its next step.

## Loops in AWS Step Functions

In AWS’s job poller, a Choice sends an unfinished job back to the wait state. The next status check is a new visit reached through an authored route. A task error can also trigger a retry, whose budget applies within one execution of that state. Standard workflow history assigns sequential IDs to events such as entering and exiting states, so repeated visits can be reconstructed in order. For overmAInd, a review that requests changes could send work back for another pass and retain both reviews in the run history. [Job poller, figure 36](https://docs.aws.amazon.com/pdfs/wellarchitected/latest/serverless-applications-lens/wellarchitected-serverless-applications-lens.pdf#page=88) · [Retry semantics](https://docs.aws.amazon.com/step-functions/latest/dg/concepts-error-handling.html) · [History events](https://docs.aws.amazon.com/step-functions/latest/apireference/API_HistoryEvent.html)
