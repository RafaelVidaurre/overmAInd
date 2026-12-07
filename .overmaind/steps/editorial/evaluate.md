# Evaluate a message

```flow
inputs:
  brief: The requested message and its intended reader.
  text: The draft to evaluate.
outcomes:
  accepted: The draft covers the brief for the intended reader.
  revise: The draft needs changes described in feedback.
```

Read the text against the brief. Report `accepted` if it covers the requested points for the intended reader. Otherwise report `revise` and describe the changes needed in the result field `feedback`.
