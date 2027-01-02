import { blockToNode } from "@blocknote/core";
import { ChangeSet } from "@tiptap/pm/changeset";
import type { Node } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import { StepMap } from "@tiptap/pm/transform";
import type { BnPartialBlock, Editor } from "./schema";

/** The innermost block around `pos`, and where `pos` is inside it. */
function blockAt(doc: Node, pos: number) {
  const $pos = doc.resolve(pos);
  for (let d = $pos.depth; d > 0; d--) {
    if ($pos.node(d).type.name === "blockContainer")
      return { id: $pos.node(d).attrs.id as string, offset: pos - $pos.before(d) };
  }
}

// Replacing unchanged blocks between two edits discards their local undo steps.
function syncGroup(tr: Transaction, current: Node, next: Node, base: number) {
  const offsets = new Map<string, { old: Node; at: number }>();
  current.forEach((old, at) => {
    offsets.set(old.attrs.id, { old, at });
  });
  let a = current.content.size;
  let b = next.content.size;
  const gap = (from: number, start: number) => {
    if (from !== a || start !== b) tr.replace(base + from, base + a, next.slice(start, b));
  };
  // Work backwards so earlier positions stay valid as later blocks change size.
  let pos = b;
  for (let i = next.childCount - 1; i >= 0; i--) {
    const block = next.child(i);
    pos -= block.nodeSize;
    const match = offsets.get(block.attrs.id);
    if (!match || match.at >= a) continue;
    const { old, at } = match;
    gap(at + old.nodeSize, pos + block.nodeSize);
    if (!old.eq(block)) {
      const inside = base + at + 1;
      const first = old.child(0);
      const target = block.child(0);
      if (old.childCount === 2 && block.childCount === 2)
        syncGroup(tr, old.child(1), block.child(1), inside + first.nodeSize + 1);
      else if (old.childCount !== block.childCount)
        tr.replace(
          inside + first.nodeSize,
          inside + old.content.size,
          block.slice(target.nodeSize),
        );
      if (!first.eq(target)) syncContent(tr, first, target, inside);
    }
    a = at;
    b = pos;
  }
  gap(0, 0);
}

function syncContent(tr: Transaction, old: Node, next: Node, at: number) {
  if (old.isTextblock && next.isTextblock && next.type.validContent(old.content)) {
    if (!old.sameMarkup(next)) tr.setNodeMarkup(at, next.type, next.attrs, next.marks);
    const map = new StepMap([0, old.content.size, next.content.size]);
    const { changes } = ChangeSet.create(old).addSteps(next, [map], null);
    for (const c of [...changes].reverse())
      tr.replace(at + 1 + c.fromA, at + 1 + c.toA, next.slice(c.fromB, c.toB));
    // ChangeSet ignores marks and inline attributes. Apply any remaining formatting.
    old = tr.doc.nodeAt(at) as Node;
    if (old.eq(next)) return;
  }
  if (old.sameMarkup(next)) {
    const start = old.content.findDiffStart(next.content) as number;
    const end = old.content.findDiffEnd(next.content) as { a: number; b: number };
    const overlap = Math.max(0, start - Math.min(end.a, end.b));
    tr.replace(at + 1 + start, at + 1 + end.a + overlap, next.slice(start, end.b + overlap));
    return;
  }
  tr.replaceWith(at, at + old.nodeSize, next);
}

export function applyRemoteBlocks(editor: Editor, blocks: BnPartialBlock[]) {
  const view = editor.prosemirrorView;
  const { doc, schema, selection } = view.state;
  const current = doc.firstChild as Node; // the root blockGroup, its content starts at 1
  const next = current.type.create(
    null,
    blocks.map((b) => blockToNode(b, schema)),
  );
  if (current.eq(next)) return;
  const tr = view.state.tr.setMeta("addToHistory", false);
  syncGroup(tr, current, next, 1);

  // Follow text edits through the mapping. For moved blocks recover the position by ID.
  const restore = (pos: number) => {
    const before = blockAt(doc, pos);
    let found = tr.mapping.map(pos, !selection.empty && pos === selection.to ? -1 : 1);
    if (!before || blockAt(tr.doc, found)?.id === before.id) return found;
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
