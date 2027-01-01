import { expect, test } from "bun:test";
import { BlockNoteEditor, blockToNode } from "@blocknote/core";
import { type Node, Slice } from "@tiptap/pm/model";
import { keepEmptyBlockType } from "../src/components/MarkdownInput";

const schema = BlockNoteEditor.create().pmSchema;
const node = (type: string, content = "") => blockToNode({ type, content } as never, schema);
/** The pasted blocks' types after pasting them into an empty or filled block. */
function pasted(into: Node, ...blocks: Node[]) {
  const group = schema.nodes.blockGroup.create(null, blocks);
  const slice = new Slice(schema.nodes.doc.create(null, group).content, 3, 3);
  const types: string[] = [];
  keepEmptyBlockType(slice, into.firstChild as Node).content.descendants((n) => {
    if (n.type.isInGroup("blockContent")) types.push(n.type.name);
  });
  return types;
}

test("text pasted into an empty heading or list item keeps that block's type", () => {
  const two = [node("paragraph", "a"), node("paragraph", "b")];
  expect(pasted(node("heading"), ...two)).toEqual(["heading", "paragraph"]);
  expect(pasted(node("bulletListItem"), ...two)).toEqual(["bulletListItem", "paragraph"]);
});

test("other pastes are left alone", () => {
  expect(pasted(node("heading"), node("bulletListItem", "a"))).toEqual(["bulletListItem"]);
  expect(pasted(node("heading", "x"), node("paragraph", "a"))).toEqual(["paragraph"]);
  expect(pasted(node("paragraph"), node("paragraph", "a"))).toEqual(["paragraph"]);
});
