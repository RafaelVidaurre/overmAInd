# overmAInd

People and agents use overmAInd to define reusable project workflows in Markdown.

## Language

**Workflow** — A reusable graph of **steps** connected by **routes**. A workflow can call another workflow.

**Run** — One occurrence of following a **workflow**, with its own progress. Each call to another **workflow** starts a distinct run of that workflow.

**Start** — A named way into a **workflow**: the **step** a **run** begins at and the inputs it needs. A workflow without declared starts has one, at its first step, needing every input.

**Visit** — One occurrence of a **step** within a **run**. Following a **route** back to the same step creates another visit.

**Step** — A unit of work described in Markdown that declares its possible **outcomes**. A step written inside a **workflow** is an *inline step*.

**Reusable step** — A **step** defined in its own Markdown file with the inputs it needs and the **outcomes** it can report. Each **workflow** using it supplies the inputs and chooses the **routes**.

**Outcome** — A result a **step** can report and a **workflow** can use to select a **route**.

**Route** — A connection defined by a **workflow** that specifies where execution goes after a **step** reports an **outcome**. A route can lead back to an earlier step.

**Condition** — An author-defined criterion for moving from one **step** to another.

**Semantic condition** — A **condition** that an agent evaluates by interpreting the author's criterion in context.

**Mechanical condition** — A **condition** whose result can be computed by a check the author specifies.

**Claim** — The capability held by the agent responsible for a **visit**. A handoff releases it; a takeover replaces it after the previous worker stops.

**Fork** — A **step** that starts named child **runs**. The parent continues once every branch has returned its outputs.

### People

**Decision** — A question a waiting **visit** puts to a person: pick one of the step's **outcomes**, optionally with their own words. An agent can relay a person's answer but never gives one.
_Avoid_: approval, verdict

**Review** — A **decision** about work a step produced, which the person examines before choosing an **outcome**. Reviews need no **extension**; an extension can add a richer kind of review, such as judging each published item on its own.
_Avoid_: approval, sign-off

**Review kind** — A way of examining work during a **review**, contributed by an **extension** as a **capability**. The extension turns the person's judgements into the step's outcome.

### Extensions

**Extension** — A tool's declaration of what it adds to overmAInd. A project chooses which extensions to enable; a **workflow** behaves the same with none.
_Avoid_: plugin, integration, add-on

**Capability** — A versioned kind of contribution an **extension** can make, such as publishing results on a **visit**.

**Publication** — Material a tool deliberately shows on a **visit** for people to inspect, such as an image, a model or a report. It never changes the visit's **outcome**.
_Avoid_: attachment, artifact (for the whole), output
