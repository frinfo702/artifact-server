import { describe, expect, it } from "vitest";
import { applyOp, blocksToMarkdown, markdownToBlocks } from "../src/index.js";

describe("GFM alerts", () => {
  it("round-trips every kind through callout blocks", () => {
    const md = [
      "# Doc",
      "",
      "> [!WARNING]",
      "> Restoring drops **unsaved** edits.",
      "",
      "> [!tip]",
      "> Name your checkpoints.",
      "",
      "> plain quote",
      "",
    ].join("\n");
    const { blocks } = markdownToBlocks(md);
    expect(blocks.map((b) => [b.type, b.props.kind])).toEqual([
      ["callout", "warning"],
      ["callout", "tip"],
      ["quote", undefined],
    ]);
    expect(blocks[0].content).toEqual([
      { type: "text", text: "Restoring drops " },
      { type: "text", text: "unsaved", styles: { bold: true } },
      { type: "text", text: " edits." },
    ]);
    const out = blocksToMarkdown("Doc", blocks);
    expect(out).toContain("> [!WARNING]\n> Restoring drops **unsaved** edits.");
    expect(markdownToBlocks(out).blocks.map((b) => b.props.kind)).toEqual([
      "warning",
      "tip",
      undefined,
    ]);
  });
});

describe("callout kind", () => {
  it("folds unknown and aliased kinds on insert and set_props", () => {
    const block = {
      id: "c",
      parent_id: null,
      sort_key: "a0",
      type: "callout" as const,
      props: { kind: "danger" },
      content: [],
    };
    let state = applyOp({ title: "t", blocks: {} }, { type: "block.insert", block }).state;
    expect(state.blocks.c.props.kind).toBe("caution");
    state = applyOp(state, {
      type: "block.set_props",
      block_id: "c",
      patch: { kind: "WARNING" },
    }).state;
    expect(state.blocks.c.props.kind).toBe("warning");
    state = applyOp(state, {
      type: "block.set_props",
      block_id: "c",
      patch: { kind: "sparkles" },
    }).state;
    expect(state.blocks.c.props.kind).toBe("note");
    // a paragraph's props are left alone
    state = applyOp(state, {
      type: "block.insert",
      block: { ...block, id: "p", type: "paragraph", props: { kind: "danger" } },
    }).state;
    expect(state.blocks.p.props.kind).toBe("danger");
  });
});

describe("code block language", () => {
  it("keeps one lowercase id from a fence's info string", () => {
    const block = {
      id: "k",
      parent_id: null,
      sort_key: "a0",
      type: "codeBlock" as const,
      props: { language: 'TS title="patch.ts"' },
      content: [],
    };
    let state = applyOp({ title: "t", blocks: {} }, { type: "block.insert", block }).state;
    expect(state.blocks.k.props.language).toBe("ts");
    state = applyOp(state, {
      type: "block.set_props",
      block_id: "k",
      patch: { language: "C++" },
    }).state;
    expect(state.blocks.k.props.language).toBe("cpp");
    const bare = applyOp(
      { title: "t", blocks: {} },
      { type: "block.insert", block: { ...block, props: {} } },
    ).state;
    expect(bare.blocks.k.props).toEqual({});
  });
});

describe("markdown edge cases from review", () => {
  it("writes a stored alias kind as one of the five alerts", () => {
    const block = {
      id: "c",
      parent_id: null,
      sort_key: "a0",
      type: "callout" as const,
      props: { kind: "danger" },
      content: [{ type: "text" as const, text: "x" }],
    };
    expect(blocksToMarkdown("t", [block])).toContain("> [!CAUTION]");
  });
  it("stores a fence's language as a bare id", () => {
    const { blocks } = markdownToBlocks('```TS title="patch.ts"\nconst a = 1;\n```');
    expect(blocks[0].props).toEqual({ language: "ts" });
  });
  it("skips blank > lines inside an alert", () => {
    const { blocks } = markdownToBlocks("> [!NOTE]\n> one\n>\n> two");
    expect(blocks[0].content).toEqual([{ type: "text", text: "one two" }]);
  });
});

describe("drawings", () => {
  it("keeps the strokes URL through Markdown", () => {
    const md = '<img src="/api/blobs/a" alt="" data-drawing="/api/blobs/b">';
    const { blocks } = markdownToBlocks(`# t\n\n${md}\n`);
    expect(blocks[0].props.drawing).toBe("/api/blobs/b");
    expect(blocksToMarkdown("t", blocks)).toContain(md);
  });
});
