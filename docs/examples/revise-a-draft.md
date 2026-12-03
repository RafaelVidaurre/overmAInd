# Revise a draft

**Input** — A brief describing the intended audience and what the draft must cover.

**Output** — The accepted draft.

```flow
inputs: [brief]
outputs:
  draft: $last.draft
```

## Draft

Write a draft that satisfies the brief. If this step is reached again, revise the existing draft using the feedback from the last evaluation. The run history contains the previous draft. Report the text in the result field `draft`.

## Evaluate

```flow
with:
  brief: $input.brief
  draft: $steps.draft.draft
```

Read the draft against the brief. Report `accepted` if it covers the requested points for the intended audience. Otherwise report `revise` and name the changes needed.

| Outcome | Next step |
| --- | --- |
| `accepted` | [Deliver](#deliver) |
| `revise` | [Draft](#draft) |

## Deliver

```flow
with:
  draft: $steps.draft.draft
```

Return the accepted text in the result field `draft`.
