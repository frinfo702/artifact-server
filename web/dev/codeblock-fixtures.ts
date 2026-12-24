// break-ui fixtures for the code block. Dev only: web/dev is not a build input.
// Core blocks, the same shape DocPage gets from the API, so the data can feed BlockEditor directly.
import type { Block } from "@artifact/core";

let seq = 0;
const key = () => `c${String(++seq).padStart(4, "0")}`;
const p = (id: string, text: string): Block => ({
  id,
  parent_id: null,
  sort_key: key(),
  type: "paragraph",
  props: {},
  content: [{ type: "text", text }],
});
const code = (id: string, language: string | undefined, text: string): Block => ({
  id,
  parent_id: null,
  sort_key: key(),
  type: "codeBlock",
  props: language === undefined ? {} : { language },
  content: text ? [{ type: "text", text }] : [],
});

export const demo: Block[] = [
  p("d-p1", "依存を入れてから Worker を起動します。"),
  code(
    "d-sh",
    "bash",
    "bun install\nbun run db:migrate\nbunx wrangler dev --persist-to .wrangler/state --port 8787",
  ),
  p("d-p2", "設定はこれだけです。"),
  code(
    "d-json",
    "json",
    '{\n  "mcpServers": {\n    "artifacts": { "type": "http", "url": "https://mcp.example.com/mcp" }\n  }\n}',
  ),
];

const LONG_FIRST = `curl -sS -X POST "https://hooks.northwind-industries-holdings.example.com/services/T01ABCDEF/B02GHIJKL/xYz123AbC456dEf789GhI012?channel=release-notes&notify=bartholomew.fitzgerald%40northwind-industries-holdings.example.com" -d @payload.json
echo done`;

const MINIFIED = `{"artifact_id":"art_9f81ccfe0407a4c5","rev":358,"title":"Artifacts Frontend Design","blocks":[{"id":"blk_d5e000000001","type":"heading","props":{"level":1},"content":[{"type":"text","text":"設計: GFM を崩さず描画する"}]},{"id":"blk_d5e000000002","type":"table"}]}`;

const MIXED = `// 通知の文言。絵文字と右から左の文字列が混ざる 🚀👩🏽‍💻
const messages = {
\tja: "デプロイが完了しました ✅",
\tar: "اكتمل النشر بنجاح",
\the: "הפריסה הושלמה",
};   \n\t\t
export default messages;
`;

const HTML = `<!-- 埋め込みプレビュー -->
<div class="preview">&amp; &lt;b&gt; **not bold**</div>
<script>alert(document.cookie)</script>`;

const GIT_DIFF = `diff --git a/web/src/styles.css b/web/src/styles.css
--- a/web/src/styles.css
+++ b/web/src/styles.css
@@ -140,7 +140,7 @@
-  border-left: 2px solid rgba(0, 0, 0, 0.24) !important;
+  border-left: 1.5px solid rgba(0, 0, 0, 0.16) !important;`;

const CRLF = "all: build\r\n\r\nbuild:\r\n\tbun run build\r\n\tbunx wrangler deploy\r\n";

const LOG = Array.from(
  { length: 400 },
  (_, i) =>
    `[wrangler:info] ${String(i % 24).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}:07 GET /api/docs/art_9f81ccfe0407a4c5/ops?since=${268 + i} 200 OK (${((i * 7) % 90) + 3}ms)`,
).join("\n");

export const worst: Block[] = [
  // first block of the doc, and its first line is the longest in the set: it runs under the copy button
  code("w-long", "bash", LONG_FIRST),
  p("w-p1", "1 行の JSON（整形されていない API レスポンス）:"),
  code("w-min", "json", MINIFIED),
  p("w-p2", "info string ごと保存された言語、大文字、別名、未対応の言語:"),
  code("w-title", 'ts title="patch.ts"', 'await client.callTool({ name: "patch_doc" });'),
  code("w-upper", "TS", "const rev: number = 358;"),
  code("w-alias", "sh", "export ARTIFACT_URL=https://artifacts.example.com"),
  code("w-cpp", "C++", 'std::vector<std::string> ids{"blk_1", "blk_2"};'),
  code("w-mermaid", "mermaid", "graph LR\n  Browser --> DocRoom\n  MCP --> DocRoom"),
  p("w-p3", "空のコードブロック、1 文字、言語なし:"),
  code("w-empty", "bash", ""),
  code("w-one", undefined, "x"),
  p("w-p4", "タブ・全角・絵文字・RTL・末尾の空白行:"),
  code("w-mixed", "typescript", MIXED),
  p("w-p5", "エスケープ:"),
  code("w-html", "html", HTML),
  p("w-p6", "git の差分（ヘッダ行も + / - で始まる）:"),
  code("w-gitdiff", "diff", GIT_DIFF),
  p("w-p7", "Windows から貼った Makefile（CRLF）:"),
  code("w-crlf", "makefile", CRLF),
  p("w-p8", "400 行のログ:"),
  code("w-log", undefined, LOG),
  p("w-p9", "最後のブロックの後ろ。"),
];

export const empty: Block[] = [code("e-empty", undefined, "")];
export const one: Block[] = [code("o-one", "bash", "bun install")];
export const many: Block[] = Array.from({ length: 300 }, (_, i) =>
  code(
    `m-${i}`,
    ["typescript", "bash", "json"][i % 3],
    `const block${i} = await read("blk_${String(i).padStart(12, "0")}");`,
  ),
);

const WIDE_LR = `flowchart LR\n${Array.from({ length: 14 }, (_, i) => `  N${i}[Service number ${i}] --> N${i + 1}[Service number ${i + 1}]`).join("\n")}`;
const SEQ = `sequenceDiagram\n${Array.from({ length: 10 }, (_, i) => `  participant P${i} as Participant ${i}`).join("\n")}\n  P0->>P9: a long message across every participant`;
const TALL = `flowchart TD\n${Array.from({ length: 12 }, (_, i) => `  T${i} --> T${i + 1}`).join("\n")}`;
const view = (b: Block, v: string): Block => ({ ...b, props: { ...b.props, view: v } });

export const diagrams: Block[] = [
  code("g-wide", "mermaid", WIDE_LR),
  p("g-p1", "sequence:"),
  code("g-seq", "mermaid", SEQ),
  p("g-p2", "split:"),
  view(code("g-split", "mermaid", WIDE_LR), "split"),
  p("g-p3", "tall:"),
  code("g-tall", "mermaid", TALL),
  p("g-p4", "math:"),
  code("g-math", "math", "\\sum_{i=1}^{n} x_i = 1"),
  code("g-bad", "mermaid", "flowchart LR\n  A -->"),
  code("g-empty", "mermaid", ""),
  p("g-p5", "end"),
];

export const FIXTURES = { demo, worst, empty, one, many, diagrams } as const;
export type FixtureName = keyof typeof FIXTURES;
