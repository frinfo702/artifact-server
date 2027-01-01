import { expect, test } from "bun:test";
import { BlockNoteEditor, blockToNode } from "@blocknote/core";
import { type Node, Slice } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { keepEmptyBlockType, pasteMarkdown } from "../src/components/MarkdownInput";

const schema = BlockNoteEditor.create().pmSchema;
const node = (type: string, content = "") => blockToNode({ type, content } as never, schema);
function pastedNodes(into: Node, ...blocks: Node[]) {
  const group = schema.nodes.blockGroup.create(null, blocks);
  const slice = new Slice(schema.nodes.doc.create(null, group).content, 3, 3);
  const nodes: Node[] = [];
  keepEmptyBlockType(slice, into.firstChild as Node).content.descendants((n) => {
    if (n.type.isInGroup("blockContent")) nodes.push(n);
  });
  return nodes;
}

function pasted(into: Node, ...blocks: Node[]) {
  return pastedNodes(into, ...blocks).map((n) => n.type.name);
}

test("text pasted into an empty heading or list item keeps that block's type", () => {
  const two = [node("paragraph", "a"), node("paragraph", "b")];
  expect(pasted(node("heading"), ...two)).toEqual(["heading", "paragraph"]);
  expect(pasted(node("bulletListItem"), ...two)).toEqual(["bulletListItem", "paragraph"]);
});

test("pasting text preserves toggle heading and checked task attributes", () => {
  const heading = { level: 2, isToggleable: true };
  const task = { checked: true };
  const text = node("paragraph", "a");
  const intoHeading = blockToNode({ type: "heading", props: heading }, schema);
  const intoTask = blockToNode({ type: "checkListItem", props: task }, schema);
  expect(pastedNodes(intoHeading, text)[0].attrs).toMatchObject(heading);
  expect(pastedNodes(intoTask, text)[0].attrs).toMatchObject(task);
});

test("plain clipboard text retains spaces and line breaks inside a heading", () => {
  const editor = BlockNoteEditor.create({ initialContent: [{ type: "heading" }] });
  const state = editor.prosemirrorState;
  let result = state.doc;
  const view = {
    state,
    dispatch(tr: Transaction) {
      result = tr.doc;
    },
  };
  pasteMarkdown({ prosemirrorView: view } as never, " 山田\r\n東京都\n\n101号室 ", () => [], true);
  expect(result.child(0).child(0).child(0).toJSON()).toEqual(
    node("heading", " 山田\n東京都\n\n101号室 ").child(0).toJSON(),
  );
});

test("other pastes are left alone", () => {
  expect(pasted(node("heading"), node("bulletListItem", "a"))).toEqual(["bulletListItem"]);
  expect(pasted(node("heading", "x"), node("paragraph", "a"))).toEqual(["paragraph"]);
  expect(pasted(node("paragraph"), node("paragraph", "a"))).toEqual(["paragraph"]);
});
