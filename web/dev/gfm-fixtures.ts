// break-ui fixtures for the GFM components (math, mermaid, footnotes, details, inline marks, images).
// Dev only. Each fixture is Markdown run through the real parser, the same path MCP and the CLI use.
import { type Block, markdownToBlocks } from "@artifact/core";
import sample from "../../docs/gfm-sample.md?raw";

// Local placeholder images, so the demo doesn't depend on the network.
const img = (w: number, h: number, label: string, fill = "#e8eefa") =>
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="${fill}"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" font-family="system-ui" font-size="${Math.max(12, Math.min(w, h) / 10)}" fill="#3165c4">${label}</text></svg>`,
  );

const demoMd = sample
  .replace("https://example.com/latency.png", img(640, 280, "p99 latency"))
  .replace("https://example.com/dash.png", img(640, 220, "Dashboard", "#f0f0ed"))
  .replace("https://example.com/logo.png", img(240, 80, "Logo"))
  .replace(
    "<details>\n<summary>Why we dropped polling</summary>",
    `<img src="${img(560, 240, "Zoom me")}" alt="Fan-out under load, one socket per client" data-view="lightbox">\n\n<img src="${img(560, 200, "Captioned")}" alt="Checkpoint timeline for the EU cluster" data-view="captioned">\n\n<details>\n<summary>Why we dropped polling</summary>`,
  );

const LONG_TEX = String.raw`\mathcal{L}(\theta) = -\frac{1}{N}\sum_{i=1}^{N}\sum_{t=1}^{T_i}\log p_\theta\left(y_{i,t}\mid y_{i,<t}, x_i\right) + \lambda\lVert\theta\rVert_2^2 + \beta\,\mathrm{KL}\left(q_\phi(z\mid x)\,\Vert\,p(z)\right) + \gamma\sum_{k=1}^{K}\left\lVert W_k^\top W_k - I\right\rVert_F^2`;

const worstMd = `# 同時編集とチェックポイントの設計メモ（2026年度第3四半期レビュー用・改訂第14版）

Press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>Fn</kbd>+<kbd>PrintScreen</kbd>, or <kbd>⌘ Command + ⌥ Option + ⇧ Shift + Esc</kbd> on a Mac. CO<sub>2</sub>e<sup>[citation needed]</sup> and x<sup>2<sup>n</sup></sup> and H<sub>2</sub>SO<sub>4</sub>.

Inline math everywhere: $${LONG_TEX}$ and a broken one $\\frac{a}{$ and an empty-looking $\\,$ one.

Aleksandra Wiśniewska-Kowalczyk wrote this[^bartholomew-fitzgerald-northwind-industries-holdings-review-2026] and cited it twice[^bartholomew-fitzgerald-northwind-industries-holdings-review-2026], then a missing note[^ghost], then ten more[^a][^b][^c][^d][^e][^f][^g][^h][^i][^j].

$$
${LONG_TEX}
$$

$$
\\frac{a}{
$$

\`\`\`math align=left
\\begin{aligned} f(x) &= \\sum_{n=0}^{\\infty} \\frac{f^{(n)}(a)}{n!}(x-a)^n \\\\ &= f(a) + f'(a)(x-a) + \\frac{f''(a)}{2!}(x-a)^2 + \\cdots \\end{aligned}
\`\`\`

\`\`\`mermaid
flowchart LR
  A[Aleksandra Wiśniewska-Kowalczyk のブラウザ（オフライン中、未送信 312 件）] -->|op batch rev 358→402| B[DocRoom Durable Object（art_9f81ccfe0407a4c5）]
  B --> C{rev が一致する？}
  C -->|いいえ: transformBatch で再適用| D[bartholomew.fitzgerald@northwind-industries-holdings.example.com]
  C -->|はい| E[(SQLite: blocks / op_log / checkpoints / comments / meta)]
  E --> F[R2 スナップショット] --> G[D1 カタログ] --> H[検索インデックス] --> I[通知] --> J[Webhook]
\`\`\`

\`\`\`mermaid view=split
sequenceDiagram
  participant A as Aleksandra Wiśniewska-Kowalczyk
  participant D as DocRoom
  A->>D: ops (rev 358)
  D-->>A: ack + transformed_ops
\`\`\`

\`\`\`mermaid
flowchart LR
  A -->
  this is not mermaid
\`\`\`

<details data-style="peek">
<summary>Why the checkpoint compaction job keeps the last 30 days of operations but drops the per-keystroke rename checkpoints older than one hour, and what happens to comments anchored to them</summary>

One line only.

</details>

<details data-style="peek">
<summary>Rollout log (Peek, long body)</summary>

Day 1: EU cluster migrated. 1,284 documents, 0 errors, p99 180 ms. Day 2: US cluster migrated, 1,032 documents. Day 3: the APAC cluster hit the per-account Durable Object limit and was rolled back; bartholomew.fitzgerald@northwind-industries-holdings.example.com was paged at 03:12 JST. Day 4: retried with batching, done.

- Follow-up: raise the limit
- Follow-up: alert on queue depth

</details>

<details>
<summary></summary>

Empty summary above.

</details>

<details>
<summary>Nested toggles</summary>

<details>
<summary>Level two</summary>

Inner body.

</details>

</details>

![Fan-out under load, measured on 2026-11-03 between 02:00 and 04:00 JST across all three regions, one socket per connected client, including idle tabs that never closed](https://example.invalid/missing-chart.png)

<img src="https://example.invalid/missing-lightbox.png" alt="A broken lightbox image whose intended width is 480 pixels" width="480" data-view="lightbox">

<img src="https://example.invalid/missing-captioned.png" alt="Captioned, but the image is gone" data-view="captioned">

[![](${img(2400, 300, "2400 × 300 panorama")})](https://grafana.northwind-industries-holdings.example.com/d/abcdef123/sync-rewrite-rollout-overview?orgId=1&from=now-24h)

<img src="${img(300, 1400, "Tall")}" alt="" data-view="captioned">

<img src="${img(1600, 900, "Wider than the column")}" alt="Wider than the column, width 2000" width="2000" data-view="lightbox">

| Left | Center | Right |
| :--- | :---: | ---: |
| bartholomew.fitzgerald@northwind-industries-holdings.example.com | $x^2$ | 1,284,000,000 |

- [x] Done task, should not be struck through
-

1.

[^bartholomew-fitzgerald-northwind-industries-holdings-review-2026]: https://northwind-industries-holdings.example.com/reviews/2026/q3/sync-rewrite/checkpoint-compaction?utm_source=artifacts&utm_medium=footnote&utm_campaign=bartholomew-fitzgerald
[^a]: A.
[^b]: Measured over 24 hours on the EU cluster, excluding the 03:12 JST incident window, which skewed p99 by roughly 4x.
[^c]: C.
[^d]: D.
[^e]: E.
[^f]: F.
[^g]: G.
[^h]: H.
[^i]: I.
[^j]: J.
[^orphan]: A note nobody references.
`;

const emptyMd = `$$
$$

\`\`\`mermaid
\`\`\`

<details>
<summary>Empty toggle</summary>
</details>
`;

const oneMd = `One reference[^1].

[^1]: The only note.
`;

const blocks = (md: string): Block[] => markdownToBlocks(md).blocks;

export const FIXTURES = {
  demo: blocks(demoMd),
  worst: blocks(worstMd),
  empty: blocks(emptyMd),
  one: blocks(oneMd),
};
export type FixtureName = keyof typeof FIXTURES;
