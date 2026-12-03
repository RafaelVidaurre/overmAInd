# Draft a message

Write a short message that meets the supplied brief.

```flow
inputs: [brief]
outputs: {text: $steps.write.text}
```

## Write

Write the message for the intended reader. On a return visit, use the previous evaluation's feedback and the earlier text in the run history. Report the message in the result field `text`.

## Evaluate

```flow
use: ../../steps/editorial/evaluate.md
with: {brief: $input.brief, text: $steps.write.text}
```

| Outcome | Next step |
| --- | --- |
| accepted | [Finish](#end) |
| revise | [Write](#write) |
