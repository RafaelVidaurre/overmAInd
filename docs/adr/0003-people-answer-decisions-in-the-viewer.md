# People answer decisions in the viewer

A step that needs a person's decision asks it in the viewer, and the person answers there by choosing one of the step's outcomes and adding their own words. Before this, the viewer was strictly read-only, so every project sent decisions somewhere else (a chat question relayed back by an agent, or a tool used for the wrong purpose). A decision is core: it works with no extension. Extensions can add richer kinds of review, such as judging each published item separately, which the viewer draws while the extension decides the outcome.

The viewer does not write run storage itself. It passes the answer to the CLI in the checkout that owns the run, so the CLI stays the only writer and the answer goes through the same reconcile, route and check path as `done`. overmAInd stays local and identifies no one: an answer given in the viewer counts as the person at that viewer. A token in the page the viewer served guards the one write request, so another web page cannot answer. An agent that receives an answer elsewhere records it with `answer --relay`, naming where the person said it.

## Considered options

- **Keep the viewer read-only and link to a separate decision page.** Rejected: every project would need such a page, and the person would leave the place where they see the run.
- **Embed each tool's own review page in the viewer.** Rejected for now: the tool's server must be running and its page would run inside overmAInd. A tool supplies a review kind instead, and the viewer draws it.
- **Identify the person (for example, through the network they connect from).** Deferred: overmAInd is local, and the way someone chooses to serve the viewer should not make overmAInd depend on it. Proper sign-in can come later without changing the names.
