import { expect, test } from "bun:test";
import { BlockNoteEditor, blockToNode } from "@blocknote/core";
import { history, undo } from "@tiptap/pm/history";
import type { Node } from "@tiptap/pm/model";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { applyRemoteBlocks } from "../src/components/remote";

// Random documents and random remote edits, with a fixed seed so failures reproduce.
const schema = BlockNoteEditor.create().pmSchema;
let seed = 1;
const rnd = (n: number) => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
type Spec = { id: string; type: string; content: unknown; children?: Spec[] };
let ids = 0;
const word = () => ["a", "b", "ab", ""][rnd(4)];
const TEXT_TYPES = ["paragraph", "heading", "bulletListItem"];

function block(depth = 0): Spec {
  const id = `i${ids++}`;
  const t = rnd(depth ? 3 : 4);
  if (t === 3) {
    const row = () => ({ cells: [word(), word()] });
    return { id, type: "table", content: { type: "tableContent", rows: [row(), row()] } };
  }
  const children = depth < 2 && !rnd(3) ? [block(depth + 1)] : [];
  return { id, type: TEXT_TYPES[t], content: word() + word(), children };
}

/** Insert, delete, retype, retext, indent, outdent and move. */
function mutate(blocks: Spec[]) {
  const out = structuredClone(blocks);
  for (let k = rnd(4); k >= 0; k--) {
    const i = rnd(out.length);
    const b = out[i];
    const op = rnd(7);
    if (op === 0) out.splice(i, 0, block());
    else if (op === 1 && out.length > 1) out.splice(i, 1);
    else if (op === 2 && b.type !== "table") b.content = word() + word() + word();
    else if (op === 3 && b.type !== "table") b.type = TEXT_TYPES[rnd(3)];
    else if (op === 4 && i > 0 && out[i - 1].type !== "table") {
      out.splice(i, 1);
      out[i - 1].children = [...(out[i - 1].children ?? []), b];
    } else if (op === 5 && b.children?.length) out.splice(i + 1, 0, b.children.pop() as Spec);
    else if (op === 6 && out.length > 1) {
      out.splice(i, 1);
      out.splice(rnd(out.length + 1), 0, b);
    }
  }
  return out;
}

const toDoc = (blocks: Spec[]) =>
  schema.node("doc", null, [
    schema.node(
      "blockGroup",
      null,
      blocks.map((b) => blockToNode(b as never, schema)),
    ),
  ]);

/** The block holding the cursor: its id, own content and the offset in its text. */
function cursor(state: EditorState) {
  const { $head } = state.selection;
  for (let d = $head.depth; d > 0; d--) {
    const node = $head.node(d);
    if (node.type.name !== "blockContainer") continue;
    return { id: node.attrs.id, offset: $head.parentOffset, own: String(node.firstChild) };
  }
}

function receive(state: EditorState, remote: Spec[]) {
  const view = {
    state,
    dispatch(tr: Transaction) {
      state = state.apply(tr);
    },
  };
  applyRemoteBlocks({ prosemirrorView: view } as never, remote as never);
  return state;
}

const paragraphs = (...texts: string[]) =>
  texts.map((content, i) => ({ id: `p${i}`, type: "paragraph", content }));

test("remote edits on both sides keep the selected text in either direction", () => {
  const doc = toDoc(paragraphs("abcde"));
  for (const [from, to] of [
    [5, 7],
    [7, 5],
  ]) {
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, from, to) });
    const next = receive(state, paragraphs("XXabcde!"));
    expect(next.tr.insertText("_").doc.textContent).toBe("XXab_e!");
    expect(next.selection.anchor).toBe(from + 2);
  }
});

test("undo still removes only local typing between two remote edits", () => {
  const doc = toDoc(paragraphs("A", "B", "C"));
  let state = EditorState.create({ doc, plugins: [history()] });
  state = state.apply(state.tr.insertText("x", 9));
  state = receive(state, paragraphs("A!", "Bx", "C!"));
  undo(state, (tr) => {
    state = state.apply(tr);
  });
  expect(state.doc.eq(toDoc(paragraphs("A!", "B", "C!")))).toBe(true);
});

test("matches the remote document and leaves the cursor in unchanged blocks", () => {
  for (let n = 0; n < 2000; n++) {
    seed = n * 7 + 1;
    const local = [block(), block(), block()];
    const remote = mutate(local);
    const doc = toDoc(local);
    const spots: number[] = [];
    doc.descendants((node, pos) => {
      if (node.isTextblock) spots.push(pos + 1 + rnd(node.content.size + 1));
    });
    const selection = TextSelection.create(doc, spots[rnd(spots.length)]);
    let state = EditorState.create({ doc, selection });
    const before = cursor(state);

    state = receive(state, remote);

    expect(state.doc.eq(toDoc(remote)), `seed ${n}`).toBe(true);
    let same: Node | undefined;
    state.doc.descendants((node) => {
      if (node.attrs.id === before?.id) same = node;
    });
    if (same && String(same.firstChild) === before?.own)
      expect(cursor(state), `seed ${n}`).toEqual(before);
  }
});
