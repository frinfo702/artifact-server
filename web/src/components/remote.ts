import { blockToNode } from "@blocknote/core";
import type { Node } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { BnPartialBlock, Editor } from "./schema";

/** The innermost block around `pos`, and where `pos` is inside it. */
function blockAt(doc: Node, pos: number) {
  const $pos = doc.resolve(pos);
  for (let d = $pos.depth; d > 0; d--) {
    if ($pos.node(d).type.name === "blockContainer")
      return { id: $pos.node(d).attrs.id as string, offset: pos - $pos.before(d) };
  }
}

/** Brings the editor up to a remote version by replacing only the range that differs, so the
 *  local cursor stays where it is and undo never reverts someone else's edit. */
export function applyRemoteBlocks(editor: Editor, blocks: BnPartialBlock[]) {
  const view = editor.prosemirrorView;
  const { doc, schema, selection } = view.state;
  const current = doc.firstChild as Node; // the root blockGroup, its content starts at 1
  const next = current.type.create(
    null,
    blocks.map((b) => blockToNode(b, schema)),
  );
  const start = current.content.findDiffStart(next.content);
  if (start === null) return;
  let { a, b } = current.content.findDiffEnd(next.content) as { a: number; b: number };
  const overlap = start - Math.min(a, b);
  if (overlap > 0) {
    a += overlap;
    b += overlap;
  }
  const tr = view.state.tr
    .replace(1 + start, 1 + a, next.slice(start, b))
    .setMeta("addToHistory", false);

  // Mapping carries positions outside the replaced range. Inside it they would land anywhere
  // in the new content, so find their block again, at the same offset.
  const restore = (pos: number) => {
    const before = pos >= 1 + start && pos <= 1 + a ? blockAt(doc, pos) : undefined;
    let found = tr.mapping.map(pos);
    if (!before) return found;
    tr.doc.descendants((node, at) => {
      if (node.attrs.id !== before.id || !node.firstChild) return true;
      found = at + Math.min(before.offset, node.firstChild.nodeSize);
      return false;
    });
    return found;
  };
  if (selection instanceof TextSelection) {
    const anchor = tr.doc.resolve(restore(selection.anchor));
    const head = tr.doc.resolve(restore(selection.head));
    tr.setSelection(TextSelection.between(anchor, head));
  }
  view.dispatch(tr);
}
