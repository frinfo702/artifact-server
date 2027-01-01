import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  type Block,
  type InlineNode,
  applyOp,
  blocksToMarkdown,
  blocksToTree,
  inlineMarkdownToNodes,
  inlineNodesToMarkdown,
  markdownToBlocks,
  normalizeBlockProps,
} from "../src/index.js";

type Shape = { type: string; props: Record<string, unknown>; content: unknown; children?: Shape[] };
const shape = (blocks: Block[]): Shape[] => {
  const walk = (ns: ReturnType<typeof blocksToTree>): Shape[] =>
    ns.map((n) => ({
      type: n.type,
      props: n.props,
      content: n.content,
      ...(n.children.length ? { children: walk(n.children) } : {}),
    }));
  return walk(blocksToTree(blocks));
};
const roundTrip = (md: string) => {
  const a = markdownToBlocks(md);
  const out = blocksToMarkdown(a.title ?? "", a.blocks);
  return { a: shape(a.blocks), b: shape(markdownToBlocks(out).blocks), out };
};
const inlineRoundTrip = (nodes: InlineNode[]) =>
  inlineMarkdownToNodes(inlineNodesToMarkdown(nodes));

describe("docs/gfm-sample.md", () => {
  const md = readFileSync(new URL("../../../docs/gfm-sample.md", import.meta.url), "utf8");

  it("parses every construct into the block schema", () => {
    const { title, blocks } = markdownToBlocks(md);
    expect(title).toBe("Release 2.4 Field Notes");
    const types = new Set(blocks.map((b) => b.type));
    for (const t of [
      "paragraph",
      "heading",
      "numberedListItem",
      "bulletListItem",
      "checkListItem",
      "callout",
      "quote",
      "table",
      "codeBlock",
      "divider",
      "image",
      "toggleListItem",
      "footnote",
    ]) {
      expect(types, t).toContain(t);
    }
    const inline = blocks.flatMap((b) => (Array.isArray(b.content) ? b.content : []));
    expect(inline).toContainEqual({ type: "math", latex: "t_{99} = 180\\,\\text{ms}" });
    expect(inline).toContainEqual({ type: "footnoteRef", label: "lat" });
    expect(inline).toContainEqual({
      type: "artifactMention",
      artifactId: "art_9f81ccfe0407a4c5",
      title: "Sync design",
    });
    for (const s of ["kbd", "sub", "sup", "underline", "strike"])
      expect(
        inline.some((n) => n.type === "text" && n.styles?.[s as "kbd"]),
        s,
      ).toBe(true);
  });

  it("round-trips through blocksToMarkdown", () => {
    const { a, b } = roundTrip(md);
    expect(b).toEqual(a);
  });
});

describe("block constructs", () => {
  it("keeps list start numbers and restarts", () => {
    const { blocks } = markdownToBlocks("3. a\n4. b\n\n1) c");
    expect(blocks.map((b) => b.props.start)).toEqual([3, undefined, 1]);
    expect(roundTrip("3. a\n4. b\n\n1) c").out).toContain("3. a\n4. b\n1) c");
  });

  it("nests lists, task lists and quotes", () => {
    const md = "- a\n  - b\n    1. c\n- [x] done\n  - [ ] sub\n\n> q\n>\n> > deeper";
    const { a, b } = roundTrip(md);
    expect(a[0].children?.[0].children?.[0]).toMatchObject({ type: "numberedListItem" });
    expect(a[1]).toMatchObject({
      type: "checkListItem",
      props: { checked: true },
      children: [{ type: "checkListItem" }],
    });
    expect(a[2]).toMatchObject({ type: "quote", children: [{ type: "quote" }] });
    expect(b).toEqual(a);
  });

  it("reads table column alignment", () => {
    const { blocks } = markdownToBlocks("| a | b | c | d |\n|:--|:-:|--:|---|\n| 1 | 2 | 3 | 4 |");
    expect(blocks[0].content).toMatchObject({ columnAlign: ["left", "center", "right", null] });
    expect(blocksToMarkdown("t", blocks)).toContain("| :--- | :---: | ---: | --- |");
  });

  it("turns math and mermaid into code blocks with their view props", () => {
    const { blocks } = markdownToBlocks(
      "$$\nx^2\n$$\n\n```math align=left\ny\n```\n\n```mermaid view=split\ngraph TD\n```",
    );
    expect(blocks.map((b) => b.props)).toEqual([
      { language: "math" },
      { language: "math" },
      { language: "mermaid", view: "split" },
    ]);
  });

  it("drops the retired math align prop on load and export", () => {
    const stored = { language: "math", align: "left" };
    expect(normalizeBlockProps("codeBlock", stored)).toEqual({ language: "math" });
    const block = {
      ...markdownToBlocks("$$\ny\n$$").blocks[0],
      props: stored,
    };
    expect(blocksToMarkdown("t", [block])).toContain("$$\ny\n$$");
  });

  it("reads <details> written on one line or across blocks", () => {
    const one = markdownToBlocks(
      "<details><summary>Why <b>this</b></summary>Body **here**</details>",
    );
    expect(shape(one.blocks)).toEqual([
      {
        type: "toggleListItem",
        props: {},
        content: [
          { type: "text", text: "Why " },
          { type: "text", text: "this", styles: { bold: true } },
        ],
        children: [
          {
            type: "paragraph",
            props: {},
            content: [
              { type: "text", text: "Body " },
              { type: "text", text: "here", styles: { bold: true } },
            ],
          },
        ],
      },
    ]);
    const nested = roundTrip(
      "<details>\n<summary>Outer</summary>\n\n<details>\n<summary>Inner</summary>\n\ntext\n\n</details>\n\n</details>\n\nafter",
    );
    expect(nested.a).toMatchObject([
      {
        type: "toggleListItem",
        children: [{ type: "toggleListItem", children: [{ type: "paragraph" }] }],
      },
      { type: "paragraph" },
    ]);
    expect(nested.b).toEqual(nested.a);
  });

  it("keeps a heading that is a toggle's title", () => {
    const { a, b, out } = roundTrip(
      "<details>\n<summary><h2>Plan</h2></summary>\n\nbody\n\n</details>",
    );
    expect(a).toMatchObject([
      {
        type: "heading",
        props: { level: 2, isToggleable: true },
        content: [{ type: "text", text: "Plan" }],
        children: [{ type: "paragraph" }],
      },
    ]);
    expect(b).toEqual(a);
    expect(out).toContain("<summary><h2>Plan</h2></summary>");
  });

  it("keeps empty list items: a task stays a task, and children stay nested", () => {
    const { a, b } = roundTrip("- [ ]\n- [x]\n  - [ ] sub\n-\n  ```js\n  code\n  ```");
    expect(a).toMatchObject([
      { type: "checkListItem", props: { checked: false }, content: [] },
      { type: "checkListItem", props: { checked: true }, children: [{ type: "checkListItem" }] },
      { type: "bulletListItem", content: [], children: [{ type: "codeBlock" }] },
    ]);
    expect(b).toEqual(a);
  });

  it("reads images: titled, linked, sized, dark variant", () => {
    const md = [
      '![Alt](a.png "Title")',
      "[![Alt](b.png)](https://x.test)",
      '<img src="c.png" alt="C" width="300">',
      '<a href="https://y.test"><picture><source media="(prefers-color-scheme: dark)" srcset="d-dark.png"><img src="d.png" alt="D" data-view="lightbox"></picture></a>',
    ].join("\n\n");
    const { blocks } = markdownToBlocks(md);
    expect(blocks.map((b) => b.props)).toEqual([
      { url: "a.png", caption: "Alt", name: "Title" },
      { url: "b.png", caption: "Alt", href: "https://x.test" },
      { url: "c.png", caption: "C", previewWidth: 300 },
      {
        url: "d.png",
        caption: "D",
        view: "lightbox",
        darkUrl: "d-dark.png",
        href: "https://y.test",
      },
    ]);
    expect(roundTrip(md).b).toEqual(shape(blocks));
  });

  it("keeps footnote definitions as footnote blocks", () => {
    const { a, b } = roundTrip("Text[^n].\n\n[^n]: The *note*.");
    expect(a[1]).toEqual({
      type: "footnote",
      props: { label: "n" },
      content: [
        { type: "text", text: "The " },
        { type: "text", text: "note", styles: { italic: true } },
        { type: "text", text: "." },
      ],
    });
    expect(b).toEqual(a);
    // A ref whose footnote block was deleted is still a ref.
    expect(markdownToBlocks("Orphan[^gone].").blocks[0].content).toContainEqual({
      type: "footnoteRef",
      label: "gone",
    });
  });

  it("escapes text that would otherwise start a block", () => {
    for (const text of [
      "# not a heading",
      "- not a list",
      "1. not a list",
      "> not a quote",
      "---",
      "[x]: not a definition",
      "[!NOTE] not an alert",
    ]) {
      const block: Block = {
        id: "p",
        parent_id: null,
        sort_key: "a0",
        type: "paragraph",
        props: {},
        content: [{ type: "text", text }],
      };
      const back = markdownToBlocks(blocksToMarkdown("t", [block])).blocks;
      expect(shape(back), text).toEqual([
        { type: "paragraph", props: {}, content: [{ type: "text", text }] },
      ]);
    }
  });
});

describe("pasting markdown into the editor", () => {
  const content = (md: string) => markdownToBlocks(md).blocks[0].content;

  it("reads prices as text and real math as math", () => {
    expect(content("costs $5 and $10 total")).toEqual([
      { type: "text", text: "costs $5 and $10 total" },
    ]);
    expect(content("$5 or $6")).toEqual([{ type: "text", text: "$5 or $6" }]);
    expect(content("so $E = mc^2$ and $x$")).toEqual([
      { type: "text", text: "so " },
      { type: "math", latex: "E = mc^2" },
      { type: "text", text: " and " },
      { type: "math", latex: "x" },
    ]);
  });

  it("keeps price ranges as text, as the typing rule sees them", () => {
    // The editor's inline-math rule passes `$…$` plus the character typed after it.
    expect(content("range $5-$10 and ratio $20/$30")).toEqual([
      { type: "text", text: "range $5-$10 and ratio $20/$30" },
    ]);
    expect(inlineMarkdownToNodes("$5-$1")).toEqual([{ type: "text", text: "$5-$1" }]);
    expect(inlineMarkdownToNodes("$20/$3")).toEqual([{ type: "text", text: "$20/$3" }]);
    expect(inlineMarkdownToNodes("$x^2$.")).toEqual([
      { type: "math", latex: "x^2" },
      { type: "text", text: "." },
    ]);
  });

  it("keeps a leading H1 as a heading with title: false", () => {
    const md = "# Heading\n\n> [!TIP]\n> Advice.";
    expect(shape(markdownToBlocks(md, { title: false }).blocks)).toEqual([
      { type: "heading", props: { level: 1 }, content: [{ type: "text", text: "Heading" }] },
      { type: "callout", props: { kind: "tip" }, content: [{ type: "text", text: "Advice." }] },
    ]);
  });
});

describe("inline round trips", () => {
  const cases: [string, InlineNode[]][] = [
    [
      "markdown-significant characters",
      [{ type: "text", text: "2*3 _x_ `t` [a](b) ~s~ $5 <div> &amp; \\* C:\\path :tada: #1" }],
    ],
    [
      "bare URLs and emails stay text",
      [{ type: "text", text: "see https://example.com, www.example.com or ops@example.com" }],
    ],
    [
      "styles meeting punctuation",
      [
        { type: "text", text: "Note:", styles: { bold: true } },
        { type: "text", text: "text" },
      ],
    ],
    [
      "overlapping styles",
      [
        { type: "text", text: "a ", styles: { bold: true } },
        { type: "text", text: "b", styles: { bold: true, italic: true } },
        { type: "text", text: " c" },
      ],
    ],
    [
      "html-only styles",
      [
        { type: "text", text: "Ctrl", styles: { kbd: true } },
        { type: "text", text: "2", styles: { sub: true } },
        { type: "text", text: "u", styles: { underline: true } },
      ],
    ],
    ["code with backticks", [{ type: "text", text: "a `b` c", styles: { code: true } }]],
    ["line breaks", [{ type: "text", text: "one\ntwo" }]],
    [
      "atoms",
      [
        { type: "math", latex: "a^2" },
        { type: "text", text: " and " },
        { type: "footnoteRef", label: "1" },
        { type: "text", text: " @" },
        { type: "link", href: "x", content: [{ type: "text", text: "not a mention" }] },
      ],
    ],
    [
      "styled link label",
      [
        {
          type: "link",
          href: "https://x.test/a b",
          content: [{ type: "text", text: "bold", styles: { bold: true } }],
        },
      ],
    ],
  ];
  for (const [name, nodes] of cases) it(name, () => expect(inlineRoundTrip(nodes)).toEqual(nodes));

  it("treats agent-written lines as inline text", () => {
    expect(inlineMarkdownToNodes("- not a list\n# nor a heading")).toEqual([
      { type: "text", text: "- not a list\n# nor a heading" },
    ]);
    expect(inlineMarkdownToNodes("Ship it :rocket: \\:tada: :unknown:")).toEqual([
      { type: "text", text: "Ship it 🚀 :tada: :unknown:" },
    ]);
  });
});

describe("inline atoms in text ops", () => {
  it("keep math and footnote refs as one unit through inserts and deletes", () => {
    const block: Block = {
      id: "b",
      parent_id: null,
      sort_key: "a0",
      type: "paragraph",
      props: {},
      content: [
        { type: "text", text: "ab" },
        { type: "math", latex: "x^2" },
        { type: "footnoteRef", label: "1" },
        { type: "text", text: "cd" },
      ],
    };
    let state = applyOp({ title: "t", blocks: {} }, { type: "block.insert", block }).state;
    // "ab" + math + ref = 4 units; insert after them, then delete "b".
    state = applyOp(state, {
      type: "block.text_op",
      block_id: "b",
      delta: [{ retain: 4 }, { insert: [{ type: "text", text: "!" }] }],
    }).state;
    state = applyOp(state, {
      type: "block.text_op",
      block_id: "b",
      delta: [{ retain: 1 }, { delete: 1 }],
    }).state;
    expect(state.blocks.b.content).toEqual([
      { type: "text", text: "a" },
      { type: "math", latex: "x^2" },
      { type: "footnoteRef", label: "1" },
      { type: "text", text: "!cd" },
    ]);
    // Deleting the math atom removes it whole.
    state = applyOp(state, {
      type: "block.text_op",
      block_id: "b",
      delta: [{ retain: 1 }, { delete: 1 }],
    }).state;
    expect(state.blocks.b.content).toEqual([
      { type: "text", text: "a" },
      { type: "footnoteRef", label: "1" },
      { type: "text", text: "!cd" },
    ]);
  });
});
