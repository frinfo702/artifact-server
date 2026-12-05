import { describe, expect, it } from "vitest";
import {
  type DocState,
  type Op,
  applyBatch,
  blocksToCompact,
  editsToOps,
  markdownToBlocks,
  outlineOf,
  selectBlocks,
  transformBatch,
} from "../src/index.js";

function doc(md: string): DocState {
  const { blocks } = markdownToBlocks(md, { title: false });
  return { title: "T", blocks: Object.fromEntries(blocks.map((b) => [b.id, b])) };
}
const mds = (s: DocState) => blocksToCompact(Object.values(s.blocks)).map((b) => b.md);
const ids = (s: DocState) => blocksToCompact(Object.values(s.blocks)).map((b) => b.id);
const apply = (s: DocState, ops: Op[]) => applyBatch(s, ops).state;

describe("editsToOps", () => {
  it("str_replace becomes a text_op that merges with a concurrent human edit", () => {
    const s = doc("The quick brown fox.");
    const [id] = ids(s);
    const { ops, guardIds } = editsToOps(s, [
      { action: "str_replace", block_id: id, old: "quick", new: "**slow**" },
    ]);
    expect(ops[0].type).toBe("block.text_op");
    expect(guardIds).toEqual([]);

    // A human typed at the end while the agent worked; the agent's op lands second.
    const human: Op[] = [
      {
        type: "block.text_op",
        block_id: id,
        delta: [{ retain: 19 }, { insert: [{ type: "text", text: "!" }] }],
      },
    ];
    const merged = apply(apply(s, human), transformBatch(ops, human, "right"));
    expect(mds(merged)).toEqual(["The **slow** brown fox!."]);
  });

  it("str_replace refuses an old string that is missing or repeated", () => {
    const s = doc("a b a");
    const [id] = ids(s);
    expect(() =>
      editsToOps(s, [{ action: "str_replace", block_id: id, old: "a", new: "x" }]),
    ).toThrow(/found 2/);
    expect(() =>
      editsToOps(s, [{ action: "str_replace", block_id: id, old: "z", new: "x" }]),
    ).toThrow(/found 0/);
  });

  it("insert_markdown places nested blocks after a block", () => {
    const s = doc("A.\n\nB.");
    const [a] = ids(s);
    const { ops } = editsToOps(s, [
      {
        action: "insert_markdown",
        after_block_id: a,
        markdown: "## New\n\n- one\n  - nested\n- two",
      },
    ]);
    const next = apply(s, ops);
    expect(mds(next)).toEqual(["A.", "New", "one", "nested", "two", "B."]);
    const nested = blocksToCompact(Object.values(next.blocks)).find((b) => b.md === "nested");
    expect(nested?.parent_id).not.toBeNull();
  });

  it("replace_range swaps sibling blocks and guards them", () => {
    const s = doc("A.\n\nB.\n\nC.\n\nD.");
    const [, b, c] = ids(s);
    const { ops, guardIds } = editsToOps(s, [
      { action: "replace_range", from_block_id: b, to_block_id: c, markdown: "X.\n\nY.\n\nZ." },
    ]);
    expect(guardIds).toEqual([b, c]);
    expect(mds(apply(s, ops))).toEqual(["A.", "X.", "Y.", "Z.", "D."]);
  });

  it("treats codeBlock content as literal code, not inline Markdown", () => {
    const s = doc("```sh\necho $HOME\nx*y*z https://a.dev/[i](a)\n```");
    const [id] = ids(s);
    expect(mds(s)).toEqual(["echo $HOME\nx*y*z https://a.dev/[i](a)"]);
    const { ops } = editsToOps(s, [
      { action: "str_replace", block_id: id, old: "$HOME", new: "$HOME ... $USER *b*" },
    ]);
    const next = apply(s, ops);
    expect(next.blocks[id].content).toEqual([
      { type: "text", text: "echo $HOME ... $USER *b*\nx*y*z https://a.dev/[i](a)" },
    ]);
    const replaced = apply(
      next,
      editsToOps(next, [{ action: "replace", block_id: id, md: "fn[i](a) _x_" }]).ops,
    );
    expect(replaced.blocks[id].content).toEqual([{ type: "text", text: "fn[i](a) _x_" }]);
  });

  it("delete and replace_range guard the nested blocks they cascade over", () => {
    const s = doc("- parent\n  - child\n- next");
    const all = blocksToCompact(Object.values(s.blocks));
    const [parent, child] = [all[0].id, all[1].id];
    expect(editsToOps(s, [{ action: "delete", block_id: parent }]).guardIds.sort()).toEqual(
      [parent, child].sort(),
    );
    expect(
      editsToOps(s, [
        { action: "replace_range", from_block_id: parent, markdown: "x" },
      ]).guardIds.sort(),
    ).toEqual([parent, child].sort());
  });

  it("move refuses to put a block inside its own subtree", () => {
    const s = doc("- parent\n  - child");
    const [parent, child] = blocksToCompact(Object.values(s.blocks)).map((b) => b.id);
    expect(() =>
      editsToOps(s, [{ action: "move", block_id: parent, after_block_id: child }]),
    ).toThrow(/inside/);
  });

  it("delete removes an inclusive range; later edits see earlier ones", () => {
    const s = doc("A.\n\nB.\n\nC.");
    const [a, b, c] = ids(s);
    const { ops } = editsToOps(s, [
      { action: "delete", block_id: a, to_block_id: b },
      { action: "insert_after", after_block_id: c, md: "D." },
    ]);
    expect(mds(apply(s, ops))).toEqual(["C.", "D."]);
  });
});

describe("selectBlocks / outlineOf", () => {
  const s = doc("# One\n\na\n\n## Two\n\nb\n\n# Three\n\nc");
  const all = blocksToCompact(Object.values(s.blocks));
  const id = (md: string) => all.find((b) => b.md === md)?.id as string;

  it("outlines headings with the size of each section", () => {
    expect(outlineOf(all).map((h) => [h.md, h.level, h.block_count])).toEqual([
      ["One", 1, 3],
      ["Two", 2, 1],
      ["Three", 1, 1],
    ]);
  });

  it("selects a section, a range and a search", () => {
    expect(selectBlocks(all, { section: id("One") }).map((b) => b.md)).toEqual([
      "One",
      "a",
      "Two",
      "b",
    ]);
    expect(
      selectBlocks(all, { from_block_id: id("b"), to_block_id: id("Three") }).map((b) => b.md),
    ).toEqual(["b", "Three"]);
    expect(selectBlocks(all, { query: "THR" }).map((b) => b.md)).toEqual(["Three"]);
  });
});
