# Release 2.4 Field Notes

Shipping the *sync rewrite* to **every workspace** this week. The old ~~polling~~ path is gone, see @[Sync design](art_9f81ccfe0407a4c5) and the [migration guide](https://example.com/docs/migrate).

## Before you deploy

Press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd> to hard-reload. Water is H<sub>2</sub>O, area is r<sup>2</sup>, and this is <ins>underlined</ins> while this is <del>removed</del>.<br>Second line of the same paragraph :tada:

Literal characters stay literal: 2 \* 3, snake_case_name, \_not italic\_, a \`tick\`, \$5, and C:\Users\aleksandra.

### Steps

3. Drain the queue
4. Flip the flag
   - check `queue_depth` is 0
   - watch the dashboard
5. Announce in #release

1) Second list right after the first

- [x] Migrations applied
- [ ] Backfill finished
  - [ ] EU region

> [!WARNING]
> Restoring a checkpoint drops **unsaved** edits.

> [!TIP]
> Name your checkpoints before risky edits.

> A plain quote from the retro.
>
> > Nested: "we should have load-tested the fan-out."

## Numbers

| Region | Docs | Share |
| :--- | :---: | ---: |
| EU | 1,284 | 41% |
| US \| CA | 1,032 | 33% |

The p99 latency fell to $t_{99} = 180\,\text{ms}$ after the change[^lat].

$$
\sum_{i=1}^{n} w_i x_i \le C
$$

```math align=left
E = mc^2
```

```mermaid view=split
flowchart LR
  A[Client] --> B[DocRoom]
```

```ts
const ops = transformBatch(client, server);
```

````md
```js
nested fence
```
````

---

![Latency chart](https://example.com/latency.png "p99 latency")

[![Dashboard](https://example.com/dash.png)](https://example.com/dash)

<picture><source media="(prefers-color-scheme: dark)" srcset="https://example.com/logo-dark.png"><img src="https://example.com/logo.png" alt="Logo" width="240"></picture>

<details>
<summary>Why we dropped polling</summary>

Polling cost **3x** more requests than the socket.

- It also raced with checkpoints

</details>

<details>
<summary><h2>Reconnecting after a disconnect</h2></summary>

The client resumes from the last checkpoint.

</details>

<details data-style="peek">
<summary>Rollout log</summary>

Day one went fine.

</details>

[^lat]: Measured over 24 hours on the EU cluster.
