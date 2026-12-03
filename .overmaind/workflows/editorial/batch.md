# Draft a batch of messages

Supply a list of independent writing briefs. Receive the final texts in input order.

```flow
inputs: [briefs]
outputs: {messages: $last.items}
```

## Draft each message

```flow
call: ./draft.md
each: $input.briefs
with: {brief: $item}
```
