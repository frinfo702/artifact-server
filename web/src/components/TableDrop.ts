import { createExtension } from "@blocknote/core";
import { TableHandlesExtension } from "@blocknote/core/extensions";

/** Makes dropping a dragged table row or column on its handle's own strip, beside the cells, work. */
export const TableDrop = createExtension(({ editor }) => {
  const dragging = () => editor.getExtension(TableHandlesExtension)?.store.state?.draggingState;
  return {
    key: "tableDrop",
    mount: ({ dom, root, signal }) => {
      // The handle follows the pointer and slides under it. That is a new drop target, and a browser
      // cancels a release there unless its dragenter was accepted; BlockNote accepts only dragover.
      root.addEventListener("dragenter", (e) => dragging() && e.preventDefault(), { signal });
      // Outside the blocks, BlockNote's side menu re-sends the drop to the editor, so its table code,
      // listening on the document, moves the row twice: neighbours swap back. Keep the re-sent drop
      // from reaching it; the real one still does.
      // shortcut: works around BlockNote #2691, remove when upgrading to 0.50 or later.
      dom.addEventListener(
        "drop",
        (e) => {
          if ((e as Event & { synthetic?: boolean }).synthetic && dragging()) e.stopPropagation();
        },
        { signal },
      );
    },
  };
});
