# overmAInd scope

People and agents author reusable workflow graphs in Markdown and interact with them through a CLI built with Effect in TypeScript. Agents follow the steps. Authors can use semantic or mechanical conditions to route between steps and compose workflows from other workflows.

An optional live viewer displays the project’s workflows and those same runs on desktop and mobile. It is read-only except that a person can answer a decision a step asked.

## Starting a run

The CLI lists the workflows available in a project and describes what each one is for. An agent can discover and start a workflow from an ongoing conversation. overmAInd tracks the run. The agent’s harness controls agent creation and any delegation the agent chooses to use.

A run and its history are local to the machine where it starts. Workflow definitions can be shared as project files. Cross-machine run handoff is outside the product scope.

## Authoring a workflow

One Markdown file is sufficient to define and run a complete workflow, including its local steps and routes. Authors can reference reusable steps or call other workflows.

Ordinary steps run in document order. When a step branches, the workflow gives each branch an explicit destination. A destination can point to an earlier step to form a loop. The [revision workflow](examples/revise-a-draft.md) illustrates this rule. Its headings and routing table are executable notation.

## Workflow visibility

- An author can read the pipeline, understand its possible routes, and change it in Markdown.
- A person can browse a project’s workflows in the viewer, with their instructions, routes and child calls, before starting any run.
- A person can use the CLI to see which step a run has reached.
- An agent can use the CLI to find what comes next from the authored workflow and the run’s recorded progress, including the results of any judgments the workflow calls for.

## Edits during a run

Active runs follow edits to the workflow. [Decision on workflow revisions](adr/0001-active-runs-follow-workflow-edits.md)

## Workflow composition

The author chooses what one run represents. A workflow can take a list as input and call another workflow once per item. The list length is determined at runtime. Each call has its own progress and uses the same workflow definition. A per-item call is sequential by default. Authors may set a parallel width, or fork into named child workflows, with a join over all their outputs.

A workflow declares its inputs. Whether a person starts it from the CLI or another workflow calls it, the caller supplies those inputs explicitly.

The author also declares which results the workflow returns. A caller can use those outputs without knowing which internal steps produced them.

A step declares its possible outcomes. Each workflow that uses the step maps those outcomes to its own destinations. A question or evaluation can be a reusable step in its own right. Authors can change a route or send it back to an earlier step while sharing a single step definition across workflows. [Decision on reusable steps](adr/0002-step-outcomes-and-workflow-routes.md)

## Inspecting a run

The CLI can show each visit to a step in order, including its inputs, result, and the route taken. This lets a person or agent reconstruct why a run looped and what allowed it to move on. Finished and cancelled run trees can be pruned by an explicit cutoff date. The CLI previews the affected runs before deletion and keeps active runs.

## Moving a run forward

When a person or agent reports a step complete, the CLI records its result, resolves any conditions and joins it can, and returns the next ready steps with their Markdown instructions or a reference to them. If none are ready, the response indicates whether the run is waiting or finished.

One advance can resolve several consecutive routing decisions. The CLI can execute a check defined for a mechanical condition. A command given as work in an ordinary step is performed by the agent following that step, and its completion is reported through the CLI. Three such steps in sequence require three reported completions.


## Work ownership

Starting or resuming a run atomically grants one available agent visit. The grant fences writes to that visit. Releasing it records a handoff note; a successor can resume using the root run ID. Recovery from an interrupted session requires an explicit takeover of the observed ownership generation. A local transaction orders competing claims, completions, and handoffs. Inspecting a run has no execution side effects.
