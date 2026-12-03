# Active runs follow workflow edits

Active runs adopt the latest valid workflow revision so an author can correct a condition before an asset reaches it. The CLI keeps results for steps whose instructions and upstream dependencies are unchanged and recalculates which steps are ready. If an edit affects work an agent is doing, the CLI rejects a completion based on the superseded instructions and directs the agent to read the current step.
