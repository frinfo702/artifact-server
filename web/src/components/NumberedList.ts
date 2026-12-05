import { createNumberedListItemBlockSpec } from "@blocknote/core";
import { type Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

// BlockNote numbers a numbered item after another one as its continuation, always. Markdown can
// put two lists back to back ("1." then "1)"); the parser marks the second with props.start.
// This numbering keeps BlockNote's rule but lets an explicit start begin a new list.
// Enter never copies start to the new item (BlockNote splits list items without their props).

function decorations(doc: PMNode) {
  const decos: Decoration[] = [];
  const walk = (group: PMNode, offset: number) => {
    let prev: number | null = null;
    group.forEach((container, childOffset) => {
      const pos = offset + childOffset;
      const content = container.firstChild;
      if (content?.type.name === "numberedListItem") {
        const start = content.attrs.start as number | undefined;
        const index = start != null || prev === null ? (start ?? 1) : prev + 1;
        decos.push(
          Decoration.node(pos + 1, pos + 1 + content.nodeSize, { "data-index": String(index) }),
        );
        prev = index;
      } else {
        prev = null;
      }
      // Nested lists: the container's child group, after its content node.
      container.forEach((child, o) => {
        if (child.type.name === "blockGroup") walk(child, pos + 1 + o + 1);
      });
    });
  };
  doc.forEach((node, o) => {
    if (node.type.name === "blockGroup") walk(node, o + 1);
  });
  return DecorationSet.create(doc, decos);
}

export function NumberedListBlock() {
  const spec = createNumberedListItemBlockSpec();
  for (const ext of spec.extensions ?? []) {
    // Extensions are factories returning one shared object; swap the indexing plugin on it.
    const e = (typeof ext === "function" ? (ext as () => unknown)() : ext) as {
      prosemirrorPlugins?: unknown[];
    };
    if (!e.prosemirrorPlugins?.length) continue;
    // ponytail: recomputes the whole doc on each change; fine for documents, cache per group if it ever shows in profiles.
    e.prosemirrorPlugins = [
      new Plugin<DecorationSet>({
        key: new PluginKey("artifact-numbered-list-index"),
        state: {
          init: (_c, state) => decorations(state.doc),
          apply: (tr, prev) => (tr.docChanged ? decorations(tr.doc) : prev),
        },
        props: {
          decorations(state) {
            return this.getState(state);
          },
        },
      }),
    ];
  }
  return spec;
}
