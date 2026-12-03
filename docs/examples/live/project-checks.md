# Live project checks

Inspect the project's authored workflows and the running viewer together. Repeat the checks at the requested interval until the observation window closes.

```flow
inputs: [url, until]
outputs: {lastSample: $steps.sample, observation: $last}
```

## Sample

```flow
fork:
  definitions: {call: ./definitions.md}
  viewer:
    call: ./viewer.md
    with: {url: $input.url}
```

## Observe

Inspect both results. Record the observation time. At the next sampling interval, report `again` while the requested window remains open. Report `complete` once the window ends.

| Outcome | Next step |
| --- | --- |
| again | [Sample](#sample) |
| complete | [Finish](#end) |
